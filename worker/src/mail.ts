// Sending email through the studio's own mail server (IONOS): the Worker signs in as the support
// mailbox, so emails come from support@creatio-aura.com, signed for the domain, and land in inboxes.
// In test mode (MAIL_MODE=test) nothing is sent: emails are kept in the outbox table instead.
//
// At IONOS's pace (2026-11-09): a mailbox only sends so many an hour, and turns the rest away with
// "450 Mail send limit exceeded". So every hand-off counts toward an hourly budget (MAIL_PER_HOUR);
// batches always wait in a queue (mail_queue) that a job drains, up to five a minute, within it; one-off
// emails go at once while there's room, else join the queue; and a "not now" (4xx) goes back in the
// queue to try again later instead of being lost.

import { connect } from "cloudflare:sockets";

import type { Env } from "./index";

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** The remove-me link, for mail apps' own "unsubscribe" button (not on emails to us). */
  leaveUrl?: string;
  /** Where a reply goes instead of support@ (a tester's feedback: to them). */
  replyTo?: string;
  /** Marked urgent (high priority) for the inbox: feedback from the apps. */
  urgent?: boolean;
}

/** Why the mail server turned an email away: the step, its full answer, and whether to try again later. */
export class MailError extends Error {
  constructor(
    readonly step: string,
    readonly code: number,
    readonly reply: string,
  ) {
    super(`The mail server turned it away at ${step}: "${reply}"`);
  }
  /** 4xx means "not now"; 5xx means "no". */
  get temporary() {
    return this.code >= 400 && this.code < 500;
  }
}

/** Sent, or waiting in the queue (it goes out later on its own), or an error that won't go away. */
export type Sent = true | "queued" | Error;

/** Sends one email: true once the mail server took it, "queued" if it goes later. Throws if it never will. */
export async function sendEmail(env: Env, email: Email, options: { batch?: boolean } = {}): Promise<true | "queued"> {
  const [result] = await sendEmails(env, [email], options);
  if (result instanceof Error) throw result;
  return result!;
}

/** The most hand-offs to the mail server in any hour (MAIL_PER_HOUR; IONOS's own limit is higher). */
const perHour = (env: Env) => Math.max(1, Number(env.MAIL_PER_HOUR) || 10);
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

async function handedOffLastHour(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE at > ?").bind(minutesFromNow(-60)).first<{ n: number }>();
  return row?.n ?? 0;
}

async function logHandOff(env: Env, ok: 1 | 0 | -1) {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_log (at, ok) VALUES (?, ?)").bind(new Date().toISOString(), ok),
    env.DB.prepare("DELETE FROM mail_log WHERE at < ?").bind(minutesFromNow(-48 * 60)),
  ]);
}

/** Puts an email in the queue, to go after `minutes`. Returns its row's id. */
async function enqueue(env: Env, email: Email, minutes = 0, tries = 0, lastError: string | null = null): Promise<number> {
  const done = await env.DB.prepare(
    "INSERT INTO mail_queue (email, to_addr, subject, created_at, next_try_at, tries, last_error) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(JSON.stringify(email), email.to, email.subject, new Date().toISOString(), minutesFromNow(minutes), tries, lastError)
    .run();
  return Number(done.meta.last_row_id);
}

/**
 * How long a one-off waits in the queue while it's being sent now. If the send never finishes (the mail server
 * stalls, or the request dies partway: 2026-12-03, a new tester's "You're in" email vanished with no trace),
 * the queue sends it once this has passed, so no email is ever lost.
 */
const HOLD_MINUTES = 5;

/** "Not now" from the mail server, or a connection that failed on the way: worth trying again later. */
const tryLater = (result: true | Error) => result instanceof Error && (!(result instanceof MailError) || result.temporary);

/** After a "not now": 15 minutes, then 30, 60… up to 6 hours. */
const backoff = (tries: number) => Math.min(15 * 2 ** Math.max(0, tries - 1), 360);

/**
 * The links in an email's body, pointed at creatio-aura.com instead of this service's workers.dev
 * address: a shared domain spam filters distrust (2026-11-09). Each site page (site/beta/pass.js) passes
 * the visitor straight on. On with LINKS_VIA_SITE=1; the List-Unsubscribe header keeps this service's
 * address, since mail apps post to it directly.
 */
const SITE_PATHS: [string, string][] = [
  ["/waitlist/confirm", "/waitlist/confirm/"],
  ["/waitlist/leave", "/waitlist/leave/"],
  ["/confirm", "/beta/confirm/"],
  ["/leave", "/beta/leave/"],
  ["/approve", "/beta/approve/"],
  ["/play-added", "/beta/play-added/"],
];
export function viaSite(env: Env, body: string): string {
  if (env.LINKS_VIA_SITE !== "1") return body;
  const service = env.SERVICE_URL.replace(/\/$/, "");
  const site = env.SITE_URL.replace(/\/$/, "");
  const ours = SITE_PATHS.reduce((out, [from, to]) => out.split(`${service}${from}?t=`).join(`${site}${to}?t=`), body);
  // The Ignis Aura web game's sign-in link (the game makes it; this service emails it).
  const game = (env.PLAY_URL ?? "").replace(/\/$/, "");
  return game ? ours.split(`${game}/ignis-aura-web/__login/link?t=`).join(`${site}/ignis-aura-web/sign-in/?t=`) : ours;
}

/** Hands emails to the mail server (or, in tests, the outbox) and logs each hand-off. */
async function deliver(env: Env, given: Email[]): Promise<(true | Error)[]> {
  const emails = given.map((e) => ({ ...e, text: viaSite(env, e.text), html: viaSite(env, e.html) }));
  const results =
    env.MAIL_MODE === "test" ? await deliverToOutbox(env, emails) : await sendSmtp(env.SMTP_HOST, env.SMTP_USER, env.SMTP_PASSWORD, emails);
  for (const result of results) {
    await logHandOff(env, result === true ? 1 : tryLater(result) ? 0 : -1);
  }
  return results;
}

/**
 * Sends several emails in one go (one sign-in to the mail server), and says how each went: true, or the
 * error. A failure partway doesn't stop the rest from being tried.
 */
export async function sendEmails(env: Env, emails: Email[], options: { batch?: boolean } = {}): Promise<Sent[]> {
  // A batch always waits its turn in the queue.
  if (options.batch) {
    for (const email of emails) await enqueue(env, email);
    return emails.map(() => "queued" as const);
  }
  // One-offs go now while the hour's budget has room; the rest wait in the queue.
  const room = Math.max(0, perHour(env) - (await handedOffLastHour(env)));
  const now = emails.slice(0, room);
  const results: Sent[] = [];
  // Each one goes in the queue first, held for a few minutes, and leaves it once the mail server has answered.
  const held: number[] = [];
  for (const email of now) held.push(await enqueue(env, email, HOLD_MINUTES));
  let delivered: (true | Error)[] = [];
  try {
    if (now.length) delivered = await deliver(env, now);
  } catch (error) {
    // Something broke before the mail server answered: worth trying again, like a dropped connection.
    const failure = error instanceof Error ? error : new Error(String(error));
    delivered = now.map(() => failure);
  }
  for (const [i, result] of delivered.entries()) {
    if (tryLater(result)) {
      await env.DB.prepare("UPDATE mail_queue SET tries = 1, next_try_at = ?, last_error = ? WHERE id = ?")
        .bind(minutesFromNow(backoff(1)), result instanceof MailError ? result.reply : String(result), held[i]!)
        .run();
      results.push("queued");
    } else {
      await env.DB.prepare("DELETE FROM mail_queue WHERE id = ?").bind(held[i]!).run();
      results.push(result);
    }
  }
  for (const email of emails.slice(room)) {
    await enqueue(env, email);
    results.push("queued");
  }
  return results;
}

/**
 * Sends what's due in the queue, at most `max` and within the hour's budget (the job every minute
 * sends one). Stops at the first "not now": the mail server wants a rest.
 */
export async function drainQueue(env: Env, max = 1) {
  const take = Math.min(max, Math.max(0, perHour(env) - (await handedOffLastHour(env))));
  let sent = 0;
  let later = 0;
  let failed = 0;
  if (take === 0) return { sent, later, failed };
  const due = (
    await env.DB.prepare(
      "SELECT id, email, tries FROM mail_queue WHERE failed_at IS NULL AND next_try_at <= ? ORDER BY next_try_at, id LIMIT ?",
    )
      .bind(new Date().toISOString(), take)
      .all<{ id: number; email: string; tries: number }>()
  ).results;
  for (const row of due) {
    let result: true | Error;
    try {
      [result] = (await deliver(env, [JSON.parse(row.email) as Email])) as [true | Error];
    } catch (error) {
      result = error instanceof Error ? error : new Error(String(error));
    }
    if (result === true) {
      await env.DB.prepare("DELETE FROM mail_queue WHERE id = ?").bind(row.id).run();
      sent++;
    } else if (tryLater(result)) {
      await env.DB.prepare("UPDATE mail_queue SET tries = ?, next_try_at = ?, last_error = ? WHERE id = ?")
        .bind(row.tries + 1, minutesFromNow(backoff(row.tries + 1)), result instanceof MailError ? result.reply : String(result), row.id)
        .run();
      later++;
      break;
    } else {
      await env.DB.prepare("UPDATE mail_queue SET failed_at = ?, last_error = ? WHERE id = ?")
        .bind(new Date().toISOString(), String(result instanceof MailError ? result.reply : result), row.id)
        .run();
      console.error("An email will never go:", result);
      failed++;
    }
  }
  return { sent, later, failed };
}

/** What's waiting in the queue, and what the mail server turned away for good (for the report and npm run queue). */
export async function queueStatus(env: Env) {
  const rows = (
    await env.DB.prepare(
      "SELECT to_addr, subject, created_at, next_try_at, tries, last_error, failed_at FROM mail_queue ORDER BY failed_at IS NOT NULL, next_try_at, id",
    ).all<{ to_addr: string; subject: string; created_at: string; next_try_at: string; tries: number; last_error: string | null; failed_at: string | null }>()
  ).results;
  return {
    perHour: perHour(env),
    lastHour: await handedOffLastHour(env),
    waiting: rows.filter((r) => !r.failed_at),
    failed: rows.filter((r) => r.failed_at),
  };
}

/** Test mode: kept in the outbox table, never sent. An address with "+busy" is turned away for now, "+bad" for good, and "+crash" breaks the send. */
async function deliverToOutbox(env: Env, emails: Email[]): Promise<(true | Error)[]> {
  const results: (true | Error)[] = [];
  for (const email of emails) {
    // "+crash": the send breaks before the mail server answers, as a stalled server or a dying request would.
    if (email.to.includes("+crash")) throw new Error("test: the send broke partway");
    if (email.to.includes("+busy")) {
      results.push(new MailError("RCPT TO", 450, "450-Mail send limit exceeded. / 450 test"));
      continue;
    }
    if (email.to.includes("+bad")) {
      results.push(new MailError("RCPT TO", 550, "550 Requested action not taken: mailbox unavailable"));
      continue;
    }
    await env.DB.prepare("INSERT INTO outbox (to_addr, subject, body, created_at, reply_to) VALUES (?, ?, ?, ?, ?)")
      .bind(email.to, email.subject, email.text, new Date().toISOString(), email.replyTo ?? null)
      .run();
    results.push(true);
  }
  return results;
}

/** Base64 of UTF-8 text, wrapped at 76 characters as MIME expects. */
function base64Lines(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return (btoa(binary).match(/.{1,76}/g) ?? []).join("\r\n");
}

function message(from: string, email: Email): string {
  const boundary = `ca-${crypto.randomUUID()}`;
  return [
    `From: Creatio Aura <${from}>`,
    `To: <${email.to}>`,
    // Only ever an address the email check has passed (no line breaks, no brackets).
    ...(email.replyTo ? [`Reply-To: <${email.replyTo}>`] : []),
    `Subject: =?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(email.subject)))}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@creatio-aura.com>`,
    // Urgent, in each of the ways mail apps look for it.
    ...(email.urgent ? ["X-Priority: 1 (Highest)", "X-MSMail-Priority: High", "Importance: High", "Priority: urgent"] : []),
    ...(email.leaveUrl
      ? [`List-Unsubscribe: <${email.leaveUrl}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click"]
      : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(email.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(email.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

/** The longest wait for any one reply from the mail server; past it, the send counts as "try again later". */
const REPLY_WAIT_MS = 20_000;

/** Emails over SMTP (implicit TLS on port 465), signing in once with AUTH LOGIN. */
async function sendSmtp(
  hostname: string,
  user: string,
  password: string,
  emails: Email[],
): Promise<(true | Error)[]> {
  const socket = connect(
    { hostname, port: 465 },
    { secureTransport: "on", allowHalfOpen: false },
  );
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";

  let lastReply = "";
  /** The server's next reply: its code, once the last line of it has arrived. The whole reply is kept. */
  const reply = async (): Promise<number> => {
    for (;;) {
      const lines = buffer.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        const match = /^(\d{3}) /.exec(lines[i]!);
        if (match) {
          // Every line of it: "450-Requested mail action not taken / 450-Mail send limit exceeded. / 450 <id>".
          lastReply = lines.slice(0, i + 1).join(" / ");
          buffer = lines.slice(i + 1).join("\r\n");
          return Number(match[1]);
        }
      }
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise<never>((_, fail) => setTimeout(() => fail(new Error("The mail server stopped answering")), REPLY_WAIT_MS)),
      ]);
      if (done) throw new Error("The mail server hung up");
      buffer += decoder.decode(value, { stream: true });
    }
  };
  /** Sends one line; `step` names it in any error (never the line itself: it could be the password). */
  const say = async (step: string, line: string, expect: number) => {
    await writer.write(encoder.encode(`${line}\r\n`));
    const code = await reply();
    if (code !== expect) throw new MailError(step, code, lastReply);
  };

  const results: (true | Error)[] = [];
  try {
    const greeting = await reply();
    if (greeting !== 220) throw new MailError("the greeting", greeting, lastReply);
    await say("EHLO", "EHLO creatio-aura.com", 250);
    await say("AUTH LOGIN", "AUTH LOGIN", 334);
    await say("the user name", btoa(user), 334);
    await say("the password", btoa(password), 235);
    for (const email of emails) {
      try {
        await say("MAIL FROM", `MAIL FROM:<${user}>`, 250);
        await say("RCPT TO", `RCPT TO:<${email.to}>`, 250);
        await say("DATA", "DATA", 354);
        // Every body line is base64, so none starts with a dot: no dot-stuffing needed.
        await say("the message", `${message(user, email)}\r\n.`, 250);
        results.push(true);
      } catch (error) {
        results.push(error instanceof Error ? error : new Error(String(error)));
        // Start the next one afresh.
        await say("RSET", "RSET", 250).catch(() => {});
      }
    }
    await writer.write(encoder.encode("QUIT\r\n"));
  } catch (error) {
    // Couldn't sign in (or the connection failed): every email not yet sent failed with it.
    const failure = error instanceof Error ? error : new Error(String(error));
    while (results.length < emails.length) results.push(failure);
  } finally {
    await socket.close().catch(() => {});
  }
  return results;
}

/** "Hi Kodi," or, for someone who gave no name (sign-ups since 7 November 2026 don't), "Hi,". */
const hi = (name: string) => (name ? `Hi ${name},` : "Hi,");

/** The confirmation email: one link to confirm, one to remove them. */
export function confirmationEmail(app: string, name: string, confirmUrl: string, leaveUrl: string) {
  const text = [
    hi(name),
    "",
    `Thanks for signing up for the ${app} beta. To confirm it was you, open this link:`,
    "",
    confirmUrl,
    "",
    "It works for 48 hours. When you're in, your invite comes from this same address. If this",
    "email was in your spam or junk folder, marking it \"not spam\" helps the invite reach your inbox.",
    "",
    "If you didn't sign up, ignore this email: without confirming, your",
    "details are deleted within 7 days.",
    "",
    "— Creatio Aura",
    "",
    `Don't want these emails? Remove yourself: ${leaveUrl}`,
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#120f1f;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f4eadb">
<div style="max-width:520px;margin:0 auto;background:#1d1830;border-radius:20px;padding:32px">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#b9a8d6">Creatio Aura</p>
<h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:600;font-size:26px;color:#ffb35c">Confirm your place in the ${escape(app)} beta</h1>
<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${escape(hi(name))}</p>
<p style="margin:0 0 24px;font-size:16px;line-height:1.6">Thanks for signing up. Press the button to confirm it was you.</p>
<p style="margin:0 0 24px"><a href="${confirmUrl}" style="display:inline-block;background:#ff8a3d;color:#1d0f05;font-weight:bold;text-decoration:none;padding:14px 26px;border-radius:99px">Confirm my place</a></p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:#d8cbb6">The link works for 48 hours. When you're in, your invite comes from this same address. If this email was in your spam or junk folder, marking it "not spam" helps the invite reach your inbox.</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:#d8cbb6">If you didn't sign up, ignore this email: without confirming, your details are deleted within 7 days.</p>
</div>
<p style="max-width:520px;margin:16px auto 0;font-size:12px;color:#b9a8d6;text-align:center">Don't want these emails? <a href="${leaveUrl}" style="color:#ffb35c">Remove yourself</a>.</p>
</body></html>`;
  return { subject: `Confirm your place in the ${app} beta`, text, html };
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** One numbered step of a way in: what to do, its link (a button in the HTML email), and a note under it. */
export interface Step {
  title: string;
  url: string;
  button: string;
  note: string;
}

/**
 * Android, for a beta whose testers let themselves in on Google Play: three steps, in order, each with its own
 * link (Andrew, 2026-11-13: "make sure the steps are very bold, clear, and highlighted"). The group's page shows
 * "You don't have permission" to members (its messages are private): said, so nobody stops there.
 */
export function groupSteps(app: string, group: { join: string; optIn: string }): Step[] {
  const pkg = group.optIn.split("/").pop() ?? "";
  return [
    {
      title: "Join our testers group",
      url: group.join,
      button: "Join the testers group",
      note: "Tap Join group. Afterwards the page says you don't have permission to see its content: that's fine, it's private, and you're in.",
    },
    {
      title: "Become a tester",
      url: group.optIn,
      button: "Become a tester",
      note: "Open it in Chrome and tap Become a tester. If it says you're not a tester yet, wait 10 to 15 minutes and try again.",
    },
    {
      title: `Install ${app} from Google Play`,
      url: `https://play.google.com/store/apps/details?id=${pkg}`,
      button: `Install ${app}`,
      note: "Updates come through Google Play.",
    },
  ];
}

/**
 * Google Play's test links work only in Chrome on Android (Andrew, 2026-12-02: many testers got stuck opening them
 * somewhere else; "make that part of the emails very apparent and bold"). Shown above every Google Play link.
 */
export const CHROME_TEXT =
  "OPEN EVERY LINK BELOW IN CHROME on your Android phone. Other browsers, like Samsung Internet, Firefox or the one inside your email app, can stop partway through. If a link opens anywhere else, copy it, open Chrome, and paste it into the address bar.";

/** The same as a bright box in the HTML email: "every link below" over the steps, "this link" over a single button. */
export function chromeHtml(which: "every" | "this" = "every"): string {
  const these = which === "every" ? "every link below" : "this link";
  return `<div style="margin:0 0 16px;padding:14px 16px;border-radius:12px;background:#ffd166;color:#1d0f05">
<p style="margin:0 0 6px;font-size:18px;font-weight:bold;line-height:1.3;color:#1d0f05">Open ${these} in Chrome</p>
<p style="margin:0;font-size:14px;line-height:1.5;color:#1d0f05">Other browsers, like <b>Samsung Internet</b>, <b>Firefox</b> or <b>the one inside your email app</b>, can stop partway through. If a link opens anywhere else, <b>copy it, open Chrome, and paste it into the address bar</b>.</p></div>`;
}

/** A store's own page for an app (App Store or Google Play), not a test: no TestFlight, no joining, no Chrome. */
export const isStoreListing = (url: string) =>
  /^https:\/\/apps\.apple\.com\//.test(url) || /^https:\/\/play\.google\.com\/store\/apps\/details\?/.test(url);

/** A Google Play test link for Android, which needs Chrome. (A store listing opens anywhere.) */
const onPlay = (link: { platform: string; url: string }) =>
  link.platform === "Android" && /^https:\/\/play\.google\.com\//.test(link.url) && !isStoreListing(link.url);

/** A button's words: the store's name for a store listing, "Get it for …" for a test build. */
const buttonLabel = (link: { platform: string; url: string }) =>
  isStoreListing(link.url) ? (/apps\.apple\.com/.test(link.url) ? "Get it on the App Store" : "Get it on Google Play") : `Get it for ${link.platform}`;

/** The steps in a plain-text email: a heading in capitals, then each step numbered with its link and note. */
export function stepsText(steps: Step[]): string[] {
  return [
    `ANDROID: ${steps.length} STEPS, IN ORDER. Use the same Gmail for all of them (the one your Play Store uses).`,
    "",
    CHROME_TEXT,
    "",
    ...steps.flatMap((step, i) => [`STEP ${i + 1}. ${step.title}: ${step.url}`, `   ${step.note}`, ""]),
  ];
}

/** The same in the HTML email: a highlighted box, each step bold and numbered, with its own button. */
export function stepsHtml(steps: Step[]): string {
  return `<div style="margin:0 0 22px;padding:18px 18px 6px;border:2px solid #ff8a3d;border-radius:14px;background:#2a1d1a">
<p style="margin:0 0 4px;font-size:14px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#ffb35c">Android: ${steps.length} steps, in order</p>
<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#f4eadb">Use <b>the same Gmail for all of them</b>: the one your Play Store uses.</p>
${chromeHtml("every")}
${steps
  .map(
    (step, i) => `<div style="margin:0 0 16px">
<p style="margin:0 0 8px;font-size:18px;font-weight:bold;color:#f4eadb"><span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:99px;background:#ff8a3d;color:#1d0f05;margin-right:8px">${i + 1}</span>${escape(step.title)}</p>
<a href="${step.url}" style="display:inline-block;background:#ff8a3d;color:#1d0f05;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:99px">${escape(step.button)}</a>
<p style="margin:8px 0 0;font-size:14px;line-height:1.5;color:#d8cbb6">${escape(step.note)}</p></div>`,
  )
  .join("")}
</div>`;
}

/** The same steps as one paragraph, for anything that has only a line under a link. */
export function groupHowTo(app: string, join: string): string {
  return `Open these links in Chrome. Two steps on your Android phone, signed in to the Google account you use for Google Play. First, join our testers group: ${join} (tap Join group; it sends no emails). After joining, the group's page says you don't have permission to see its content: that's fine, it's private, and you're in. Then open the link above in Chrome, tap Become a tester, and install ${app} from Google Play. If it says you're not a tester yet, wait 10 to 15 minutes and try again. Updates come through Google Play.`;
}

/** How to get a build on each platform, under its link. Android's depends on the link: Google Play's test, or the app file itself. */
export function howTo(platform: string, url: string, app = "Ignis Aura"): string {
  // The released app on its store page (Effugium Aura's launch, 2026-12-07): nothing about tests.
  if (isStoreListing(url)) return /apps\.apple\.com/.test(url) ? `Opens ${app} on the App Store.` : `Opens ${app} on Google Play.`;
  if (platform === "Android") {
    return /^https:\/\/play\.google\.com\//.test(url)
      ? `OPEN THIS LINK IN CHROME on your Android phone (other browsers can stop partway through; if it opens anywhere else, copy it into Chrome), signed in to the Google account you signed up with, and accept; then install ${app} from Google Play. Updates come through Google Play.${/\/internaltest\//.test(url) ? " If Google Play says you can't join yet, try again a little later: we add each tester by hand." : ""}`
      : "Open the link on your Android phone and download the app. If your phone asks, allow installing apps from your browser, then press Install. A newer build installs over the old one.";
  }
  if (platform === "iPhone") {
    return "Opens TestFlight, Apple's app for beta testing, on iPhone or iPad: install it from the App Store first if you haven't already.";
  }
  return "Opens in any browser, on a phone, tablet or computer. Nothing to install: sign in with the email you signed up with.";
}

/**
 * Once Andrew has let them in: they're in, with the latest links for where they play if there are
 * any yet (and the terms, for a beta they cover, as every download email has), and how to leave.
 */
export function welcomeEmail(
  app: string,
  name: string,
  leaveUrl: string,
  links: { platform: string; url: string; how: string; steps?: Step[] }[] = [],
  /** The Beta Tester Terms, for a beta they cover; "" for one they don't. */
  termsUrl = "",
  /** The beta's guides on the website, if it has any. */
  guides: { label: string; url: string; about: string }[] = [],
  /** A short note at the top, for a one-off send (say, why they're getting it again). */
  note = "",
) {
  // A game is played; an app is tried.
  const play = app === "Ignis Aura" ? "play" : "try";
  const getIt = app === "Ignis Aura" ? "Here's how to play:" : "Here's how to get it:";
  const text = [
    hi(name),
    "",
    ...(note ? [note, ""] : []),
    `You're in: you're an ${app} beta tester now.`,
    "",
    ...(links.length
      ? [
          getIt,
          "",
          ...links.flatMap((link) => (link.steps ? stepsText(link.steps) : [`${link.platform}: ${link.url}`, `  ${link.how}`, ""])),
          ...(termsUrl ? [...TERMS_IN_SHORT, `The full terms: ${termsUrl}`] : []),
        ]
      : [`We'll email you when there's a build for you to ${play}.`]),
    "",
    ...(guides.length ? ["Guides:", "", ...guides.flatMap((g) => [`${g.label}: ${g.url}`, `  ${g.about}`, ""])] : []),
    "Questions? Just reply to this email.",
    "",
    "Changed your mind? Remove yourself from the beta (this deletes your details straight away):",
    "",
    leaveUrl,
    "",
    "— Creatio Aura",
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
  const buttons = links
    .map((link) =>
      link.steps
        ? stepsHtml(link.steps)
        : `<div style="margin:0 0 18px">
${onPlay(link) ? chromeHtml("this") : ""}<a href="${link.url}" style="display:inline-block;background:#ff8a3d;color:#1d0f05;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:99px">Get it for ${escape(link.platform)}</a>
<p style="margin:8px 0 0;font-size:13px;line-height:1.5;color:#d8cbb6">${escape(link.how)}</p></div>`,
    )
    .join("");
  const html = `<!doctype html><html><body style="margin:0;background:#120f1f;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f4eadb">
<div style="max-width:520px;margin:0 auto;background:#1d1830;border-radius:20px;padding:32px">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#b9a8d6">Creatio Aura</p>
<h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:600;font-size:26px;color:#ffb35c">You're in the ${escape(app)} beta</h1>
<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${escape(hi(name))}</p>
${note ? `<p style="margin:0 0 16px;padding:12px 14px;border-radius:12px;background:#171327;border:1px solid #4a3f66;font-size:15px;line-height:1.55;color:#d8cbb6">${escape(note)}</p>` : ""}
<p style="margin:0 0 14px;font-size:16px;line-height:1.6">You're in: you're an ${escape(app)} beta tester now.</p>
${
  links.length
    ? `${termsUrl ? `<div style="margin:6px 0 22px;padding:14px 16px;border:1px solid #4a3f66;border-radius:12px;background:#171327">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:1px;text-transform:uppercase;color:#b9a8d6">Before you download</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.55;color:#d8cbb6">By downloading, installing or using this beta build, you agree to the <a href="${termsUrl}" style="color:#ffb35c">Beta Tester Terms</a>. In short:</p>
<ul style="margin:0;padding-left:20px;font-size:14px;line-height:1.55;color:#d8cbb6">
<li>It's unfinished test software that you use at your own risk; Creatio Aura Ltd. isn't responsible for problems it causes on your devices.</li>
<li>The game is confidential: please don't post or talk about it publicly, social media included, without written permission from its creator and Creatio Aura Ltd.</li>
</ul></div>` : ""}
${buttons}`
    : `<p style="margin:0 0 14px;font-size:16px;line-height:1.6">We'll email you when there's a build for you to ${play}.</p>`
}
${
  guides.length
    ? `<p style="margin:8px 0 8px;font-size:13px;letter-spacing:1px;text-transform:uppercase;color:#b9a8d6">Guides</p>
${guides
  .map(
    (g) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5"><a href="${g.url}" style="color:#ffb35c;font-weight:bold">${escape(g.label)}</a><br><span style="font-size:13px;color:#d8cbb6">${escape(g.about)}</span></p>`,
  )
  .join("")}`
    : ""
}
<p style="margin:0 0 28px;font-size:16px;line-height:1.6">Questions? Just reply to this email.</p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#d8cbb6">Changed your mind? Leaving deletes your details straight away.</p>
<p style="margin:0"><a href="${leaveUrl}" style="display:inline-block;border:2px solid #5b4d78;color:#f4eadb;font-weight:bold;text-decoration:none;padding:12px 24px;border-radius:99px">Remove me from the beta</a></p>
</div>
</body></html>`;
  return { subject: `You're in the ${app} beta`, text, html };
}

/** To the studio: someone joined a beta that lets testers in by itself (no OK needed), and whether their links went. */
export function joinedEmail(app: string, email: string, platforms: string[], welcome: string) {
  const text = [`${email} joined the ${app} beta, on ${platforms.join(", ")}. They were let in automatically.`, "", welcome].join("\n");
  const html = `<!doctype html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#1d1a16">
<h2 style="margin:0 0 12px">Someone joined the ${escape(app)} beta</h2>
<table cellpadding="4" style="font-size:15px">
<tr><td><b>Email</b></td><td>${escape(email)}</td></tr>
<tr><td><b>Plays on</b></td><td>${escape(platforms.join(", "))}</td></tr>
</table>
<p style="font-size:15px">They were let in automatically. ${escape(welcome)}</p>
</body></html>`;
  return { subject: `${app} beta: ${email} joined (${platforms.join(", ")})`, text, html };
}

/** To the studio: someone has signed up and confirmed their email, and waits to be let in. */
export function waitingEmail(app: string, email: string, platforms: string[], approveUrl: string, waiting: number, androidSelfServe = false) {
  const when = new Date().toUTCString();
  const android = platforms.includes("Android") && !androidSelfServe
    ? "On Android, add their Google account to the Play test's testers in Play Console first (this address, if it's their Google one)."
    : "";
  const text = [
    `Someone wants to join the ${app} beta, and has confirmed their email.`,
    "",
    `Email: ${email}`,
    `Plays on: ${platforms.join(", ")}`,
    `Confirmed: ${when}`,
    "",
    `Let them in, or turn them away: ${approveUrl}`,
    ...(android ? ["", android] : []),
    "",
    `Waiting for your OK now: ${waiting}.`,
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#1d1a16">
<h2 style="margin:0 0 12px">Someone wants to join the ${escape(app)} beta</h2>
<table cellpadding="4" style="font-size:15px">
<tr><td><b>Email</b></td><td>${escape(email)}</td></tr>
<tr><td><b>Plays on</b></td><td>${escape(platforms.join(", "))}</td></tr>
<tr><td><b>Confirmed</b></td><td>${escape(when)}</td></tr>
</table>
<p style="margin:18px 0"><a href="${approveUrl}" style="display:inline-block;background:#e8792b;color:#1a0f08;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:99px">Let them in, or turn them away</a></p>
${android ? `<p style="font-size:14px;color:#4a433b">${escape(android)}</p>` : ""}
<p style="font-size:15px">Waiting for your OK now: <b>${waiting}</b>.</p>
</body></html>`;
  return { subject: `${app} beta: ${email} wants in (${platforms.join(", ")})`, text, html };
}

/** What the app sends with a note, as the feedback email names it. */
/** The apps that send feedback, by the name each note gives. */
export const APP_NAMES: Record<string, string> = { ignis: "Ignis Aura", effugium: "Effugium Aura" };

const DETAIL_LABELS: Record<string, string> = {
  name: "Name they gave",
  version: "App version",
  build: "Build",
  commit: "Commit",
  platform: "Plays on",
  device: "Device",
  screen: "Screen",
  game: "Game",
};

/** To the studio: a tester's note from the app, with what the app sent along. */
export function feedbackEmail(
  message: string,
  email: string | null,
  /** Their name on the beta list ("" if they gave none), or null when they aren't on it. */
  tester: string | null,
  details: Record<string, string>,
  sentAt: string,
) {
  const when = new Date(sentAt).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Denver",
  });
  const from = email
    ? `${email} (${tester === null ? "not on the beta list" : tester ? `${tester}, on the beta list` : "on the beta list"}). Reply to this email to answer them.`
    : "No address left, so there's no one to reply to.";
  const rows = Object.entries(DETAIL_LABELS).flatMap(([key, label]) =>
    details[key] ? [[label, details[key]] as const] : [],
  );
  const app = APP_NAMES[details.app ?? "ignis"] ?? "Ignis Aura";
  const text = [
    `Feedback from the ${app} app.`,
    "",
    message,
    "",
    `From: ${from}`,
    ...rows.map(([label, value]) => `${label}: ${value}`),
    `Sent: ${when}`,
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#1d1a16">
<h2 style="margin:0 0 12px">${escape(app)} feedback</h2>
<p style="font-size:16px;line-height:1.5;white-space:pre-wrap;border-left:3px solid #e8792b;padding-left:12px">${escape(message)}</p>
<table cellpadding="4" style="font-size:14px;color:#4a433b">
<tr><td valign="top"><b>From</b></td><td>${escape(from)}</td></tr>
${rows.map(([label, value]) => `<tr><td><b>${escape(label)}</b></td><td>${escape(value)}</td></tr>`).join("\n")}
<tr><td><b>Sent</b></td><td>${escape(when)}</td></tr>
</table>
</body></html>`;
  // Its first line, short, so the inbox shows what it's about.
  const gist = message.split("\n")[0]!.trim();
  const who = details.name ? ` from ${details.name}` : "";
  const subject = `${app} FEEDBACK${who}: ${gist.length > 60 ? `${gist.slice(0, 57).trimEnd()}…` : gist}`;
  return { subject, text, html };
}

/** A waiting list's confirmation email: one link to confirm, one to remove them. */
export function waitlistConfirmationEmail(project: string, confirmUrl: string, leaveUrl: string) {
  const text = [
    "Hi,",
    "",
    `Thanks for asking to hear when ${project} is out. To confirm it was you, open this link:`,
    "",
    confirmUrl,
    "",
    "It works for 48 hours. If you didn't ask, ignore this email: without confirming, your email is",
    "deleted within 7 days.",
    "",
    "— Creatio Aura",
    "",
    `Don't want these emails? Remove yourself: ${leaveUrl}`,
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#120f1f;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f4eadb">
<div style="max-width:520px;margin:0 auto;background:#1d1830;border-radius:20px;padding:32px">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#b9a8d6">Creatio Aura</p>
<h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:600;font-size:26px;color:#ffb35c">Confirm: tell me when ${escape(project)} is out</h1>
<p style="margin:0 0 24px;font-size:16px;line-height:1.6">Thanks for asking to hear when ${escape(project)} is out. Press the button to confirm it was you.</p>
<p style="margin:0 0 24px"><a href="${confirmUrl}" style="display:inline-block;background:#ff8a3d;color:#1d0f05;font-weight:bold;text-decoration:none;padding:14px 26px;border-radius:99px">Confirm</a></p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:#d8cbb6">The link works for 48 hours. If you didn't ask, ignore this email: without confirming, your email is deleted within 7 days.</p>
</div>
<p style="max-width:520px;margin:16px auto 0;font-size:12px;color:#b9a8d6;text-align:center">Don't want these emails? <a href="${leaveUrl}" style="color:#ffb35c">Remove yourself</a>.</p>
</body></html>`;
  return { subject: `Confirm: tell me when ${project} is out`, text, html };
}

/** Once they've confirmed a waiting list: they're on it, and here's how to leave it. */
export function waitlistWelcomeEmail(project: string, leaveUrl: string) {
  const text = [
    "Hi,",
    "",
    `You're confirmed: we'll email you when ${project} is out. Questions? Just reply to this email.`,
    "",
    "Changed your mind? Remove yourself from the list (this deletes your email straight away):",
    "",
    leaveUrl,
    "",
    "— Creatio Aura",
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#120f1f;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f4eadb">
<div style="max-width:520px;margin:0 auto;background:#1d1830;border-radius:20px;padding:32px">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#b9a8d6">Creatio Aura</p>
<h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:600;font-size:26px;color:#ffb35c">You're on the ${escape(project)} list</h1>
<p style="margin:0 0 14px;font-size:16px;line-height:1.6">You're confirmed. We'll email you when ${escape(project)} is out.</p>
<p style="margin:0 0 28px;font-size:16px;line-height:1.6">Questions? Just reply to this email.</p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#d8cbb6">Changed your mind? Leaving the list deletes your email straight away.</p>
<p style="margin:0"><a href="${leaveUrl}" style="display:inline-block;border:2px solid #5b4d78;color:#f4eadb;font-weight:bold;text-decoration:none;padding:12px 24px;border-radius:99px">Remove me from the list</a></p>
</div>
</body></html>`;
  return { subject: `You're on the ${project} list`, text, html };
}

/** What every download email says about the Beta Tester Terms, above the links. */
export const TERMS_IN_SHORT = [
  "By downloading, installing or using this beta build, you agree to the Beta Tester Terms. In short:",
  "it's unfinished test software that you use at your own risk, and Creatio Aura Ltd. isn't responsible",
  "for problems it causes on your devices; and the game is confidential: please don't post or talk about",
  "it publicly, social media included, without written permission from its creator and Creatio Aura Ltd.",
];

/** An announcement to a tester: a message, the Beta Tester Terms, and the links for the platforms they play on. */
export function announcementEmail(
  app: string,
  name: string,
  title: string,
  body: string,
  links: { platform: string; url: string; how: string }[],
  leaveUrl: string,
  /** The Beta Tester Terms, for a beta they cover; "" for one they don't. */
  termsUrl: string,
  /**
   * The studio's postal address, at the very bottom by the remove-me link (CAN-SPAM wants one in promotional
   * email; Andrew 2026-11-27: the home address). Given with each send, never kept in this public repo. "" for none.
   */
  postal = "",
) {
  const text = [
    hi(name),
    "",
    body,
    "",
    ...(termsUrl ? [...TERMS_IN_SHORT, `The full terms: ${termsUrl}`, ""] : []),
    ...links.flatMap((link) => [`${link.platform}: ${link.url}`, `  ${link.how}`, ""]),
    `Thanks for testing ${app}.`,
    "— Creatio Aura",
    "",
    `Don't want these emails? Remove yourself: ${leaveUrl}`,
    ...(postal ? [postal] : []),
  ].join("\n");
  const paragraphs = body
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${escape(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
  const buttons = links
    .map(
      (link) => `<div style="margin:0 0 18px">
${onPlay(link) ? chromeHtml("this") : ""}<a href="${link.url}" style="display:inline-block;background:#ff8a3d;color:#1d0f05;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:99px">${escape(buttonLabel(link))}</a>
<p style="margin:8px 0 0;font-size:13px;line-height:1.5;color:#d8cbb6">${escape(link.how)}</p></div>`,
    )
    .join("");
  const html = `<!doctype html><html><body style="margin:0;background:#120f1f;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f4eadb">
<div style="max-width:520px;margin:0 auto;background:#1d1830;border-radius:20px;padding:32px">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#b9a8d6">Creatio Aura · ${escape(app)} beta</p>
<h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:600;font-size:26px;color:#ffb35c">${escape(title)}</h1>
<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${escape(hi(name))}</p>
${paragraphs}
${termsUrl ? `<div style="margin:6px 0 22px;padding:14px 16px;border:1px solid #4a3f66;border-radius:12px;background:#171327">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:1px;text-transform:uppercase;color:#b9a8d6">Before you download</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.55;color:#d8cbb6">By downloading, installing or using this beta build, you agree to the <a href="${termsUrl}" style="color:#ffb35c">Beta Tester Terms</a>. In short:</p>
<ul style="margin:0;padding-left:20px;font-size:14px;line-height:1.55;color:#d8cbb6">
<li>It's unfinished test software that you use at your own risk; Creatio Aura Ltd. isn't responsible for problems it causes on your devices.</li>
<li>The game is confidential: please don't post or talk about it publicly, social media included, without written permission from its creator and Creatio Aura Ltd.</li>
</ul></div>` : ""}
${buttons}
<p style="margin:8px 0 0;font-size:15px;color:#d8cbb6">Thanks for testing ${escape(app)}.</p>
</div>
<p style="max-width:520px;margin:16px auto 0;font-size:12px;color:#b9a8d6;text-align:center">Don't want these emails? <a href="${leaveUrl}" style="color:#ffb35c">Remove yourself</a>.</p>
${postal ? `<p style="max-width:520px;margin:6px auto 0;font-size:12px;color:#b9a8d6;text-align:center">${escape(postal)}</p>` : ""}
</body></html>`;
  return { subject: title, text, html };
}

/** One tester, as the daily report lists them. */
export interface ReportTester {
  name: string;
  email: string;
  platforms: string[];
  notes: string;
  /** When they were let in. */
  inSince: string;
  isNew: boolean;
}

/**
 * The studio's daily report: for each beta, who's been let in since the last report, everyone in it
 * and how many are still to confirm; everyone waiting to be let in, each with the link to decide;
 * the waiting lists and the feedback count.
 */
export function dailyReportEmail(
  betas: { name: string; platforms: string[]; testers: ReportTester[]; waitingToConfirm: number }[],
  /** Confirmed, and waiting to be let in: each with the link to let them in or turn them away. */
  waitingForYou: { app: string; email: string; platforms: string[]; confirmedAt: string; approveUrl: string }[],
  /** When the last report was sent; null before the first, when "new" means the last day. */
  lastReport: string | null,
  /** The waiting lists for the projects in the works: how many are on each, and how many are new. */
  lists: { name: string; total: number; fresh: number }[] = [],
  /** Notes sent from the app in the same time (each one is emailed on its own as it comes). */
  feedback = 0,
  /** Android testers still to add to their app's Google Play test list, each with the link to tick them off. */
  playToAdd: { app: string; email: string; inSince: string; url: string }[] = [],
  /** The email queue: what's waiting to go, and anything the mail server turned away for good. */
  queue: { perHour: number; waiting: { to_addr: string; subject: string; tries: number; next_try_at: string; last_error: string | null }[]; failed: { to_addr: string; subject: string; last_error: string | null }[] } = {
    perHour: 0,
    waiting: [],
    failed: [],
  },
) {
  const day = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Denver",
  });
  const sinceWhen = lastReport
    ? `since the last report (${new Date(lastReport).toLocaleString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/Denver",
      })})`
    : "in the last day";
  const row = (t: ReportTester) =>
    `${t.name ? `${t.name} ` : ""}<${t.email}>: ${t.platforms.join(", ")} (in since ${t.inSince.slice(0, 10)})` +
    (t.notes ? `\n      Notes: ${t.notes.replace(/\n/g, " / ")}` : "");
  const totals = (beta: (typeof betas)[number]) =>
    beta.platforms.map((p) => `${p} ${beta.testers.filter((t) => t.platforms.includes(p)).length}`).join(" · ");
  const fresh = betas.flatMap((beta) => beta.testers.filter((t) => t.isNew));
  const text = [
    `Creatio Aura betas: ${day}`,
    "",
    `Waiting for your OK: ${waitingForYou.length}`,
    ...waitingForYou.map(
      (w) => `  ? ${w.app}: ${w.email}, ${w.platforms.join(", ")} (confirmed ${w.confirmedAt.slice(0, 10)}). Let in or turn away: ${w.approveUrl}`,
    ),
    "",
    `Emails waiting to send: ${queue.waiting.length} (at most ${queue.perHour} an hour)`,
    ...queue.waiting
      .filter((q) => q.tries > 0)
      .map((q) => `  … ${q.to_addr}: "${q.subject}", tried ${q.tries}×, next ${q.next_try_at.slice(11, 16)} UTC. The mail server said: ${q.last_error ?? "?"}`),
    ...(queue.failed.length
      ? [`Emails that will never go (the mail server said no for good): ${queue.failed.length}`, ...queue.failed.map((q) => `  ✗ ${q.to_addr}: "${q.subject}". ${q.last_error ?? ""}`)]
      : []),
    "",
    `To add on Google Play: ${playToAdd.length}`,
    ...playToAdd.map(
      (p) => `  [ ] ${p.app}: ${p.email} (in since ${p.inSince.slice(0, 10)}). Add to Play Console › ${p.app} › Testing › Internal testing › Testers, then tick it off: ${p.url}`,
    ),
    ...betas.flatMap((beta) => {
      const isNew = beta.testers.filter((t) => t.isNew);
      return [
        "",
        `${beta.name} beta`,
        `  Let in ${sinceWhen}: ${isNew.length}`,
        ...isNew.map((t) => `    + ${row(t)}`),
        `  Testers: ${beta.testers.length} (${totals(beta)})`,
        `  Signed up, waiting to confirm: ${beta.waitingToConfirm}`,
        "  Everyone in, newest first:",
        ...beta.testers.map((t) => `    ${row(t)}`),
      ];
    }),
    "",
    `Feedback from the apps ${sinceWhen}: ${feedback}`,
    ...(lists.length
      ? ["", "Waiting lists (\"tell me when it's out\"):", ...lists.map((l) => `  ${l.name}: ${l.total} (${l.fresh} new)`)]
      : []),
  ].join("\n");
  const cells = (t: ReportTester) =>
    `<tr${t.isNew ? ' style="background:#fff3e2"' : ""}><td>${escape(t.name)}${t.isNew ? " <b>(new)</b>" : ""}</td><td>${escape(t.email)}</td><td>${escape(t.platforms.join(", "))}</td><td>${escape(t.inSince.slice(0, 10))}</td><td>${escape(t.notes).replace(/\n/g, "<br>")}</td></tr>`;
  const section = (beta: (typeof betas)[number]) => `<h3 style="margin:24px 0 8px">${escape(beta.name)} beta</h3>
<table cellpadding="6" style="font-size:15px;border-collapse:collapse;margin-bottom:12px">
<tr><td><b>Let in ${escape(sinceWhen)}</b></td><td style="font-size:20px"><b>${beta.testers.filter((t) => t.isNew).length}</b></td></tr>
<tr><td><b>Testers</b></td><td>${beta.testers.length} &nbsp;(${escape(totals(beta))})</td></tr>
<tr><td><b>Waiting to confirm</b></td><td>${beta.waitingToConfirm}</td></tr>
</table>
${
  beta.testers.length
    ? `<table cellpadding="6" style="font-size:14px;border-collapse:collapse" border="1" bordercolor="#e4ddd2">
<tr style="background:#f4efe6"><th align="left">Name</th><th align="left">Email</th><th align="left">Plays on</th><th align="left">In since</th><th align="left">Notes</th></tr>
${beta.testers.map(cells).join("\n")}
</table>`
    : "<p>No testers yet.</p>"
}`;
  const html = `<!doctype html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#1d1a16">
<h2 style="margin:0 0 4px">Creatio Aura betas</h2>
<p style="margin:0 0 16px;color:#6b6157">${escape(day)}</p>
<h3 style="margin:0 0 8px">Waiting for your OK: ${waitingForYou.length}</h3>
${
  waitingForYou.length
    ? `<table cellpadding="6" style="font-size:14px;border-collapse:collapse;margin-bottom:16px">
${waitingForYou.map((w) => `<tr><td>${escape(w.app)}</td><td>${escape(w.email)}</td><td>${escape(w.platforms.join(", "))}</td><td><a href="${w.approveUrl}">Let in or turn away</a></td></tr>`).join("\n")}
</table>`
    : "<p>Nobody right now.</p>"
}
<h3 style="margin:0 0 8px">Emails waiting to send: ${queue.waiting.length}</h3>
<p style="margin:0 0 16px;font-size:14px;color:#6b6157">At most ${queue.perHour} an hour.${queue.waiting.filter((q) => q.tries > 0).length ? ` ${queue.waiting.filter((q) => q.tries > 0).length} were turned away for now and will be tried again.` : ""}${queue.failed.length ? ` <b>${queue.failed.length} will never go:</b> ${escape(queue.failed.map((q) => `${q.to_addr} (${q.last_error ?? ""})`).join("; "))}` : ""}</p>
<h3 style="margin:0 0 8px">To add on Google Play: ${playToAdd.length}</h3>
${
  playToAdd.length
    ? `<p style="margin:0 0 8px;font-size:14px;color:#6b6157">In Play Console: the app › Testing › Internal testing › Testers, add the address to the email list, then tick it off.</p>
<table cellpadding="6" style="font-size:14px;border-collapse:collapse;margin-bottom:16px">
${playToAdd.map((p) => `<tr><td>☐ ${escape(p.app)}</td><td>${escape(p.email)}</td><td>in since ${escape(p.inSince.slice(0, 10))}</td><td><a href="${p.url}">Tick it off</a></td></tr>`).join("\n")}
</table>`
    : "<p>Nobody right now.</p>"
}
${betas.map(section).join("\n")}
<p style="margin:24px 0 0;font-size:15px"><b>Feedback from the apps ${escape(sinceWhen)}:</b> ${feedback}</p>
${
  lists.length
    ? `<h3 style="margin:24px 0 8px">Waiting lists</h3>
<table cellpadding="6" style="font-size:15px;border-collapse:collapse">
${lists.map((l) => `<tr><td><b>${escape(l.name)}</b></td><td>${l.total}${l.fresh ? ` &nbsp;(${l.fresh} new)` : ""}</td></tr>`).join("\n")}
</table>`
    : ""
}
</body></html>`;
  const subject = `Creatio Aura betas: ${fresh.length} new, ${waitingForYou.length} waiting for your OK${playToAdd.length ? `, ${playToAdd.length} to add on Google Play` : ""}`;
  return { subject, text, html };
}

/** A day as the emails and pages say it, in Colorado: "5 January 2027". */
export const dayText = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Denver" });

/** How long a personal test link lasts, in a sentence. */
export const lastsText = (expiresAt: string | null) => (expiresAt ? `It works until ${dayText(expiresAt)}.` : "It doesn't run out.");

/**
 * A personal test link, from Andrew (test builds, 2026-12-29): one link that shows them how to get the build on the
 * device they open it on. For someone who may never have signed up, so no remove-me link: it's a one-off.
 */
export function inviteEmail(app: string, name: string, version: string | null, link: string, expiresAt: string | null, termsUrl = "") {
  const build = version ? `${app} ${version}` : app;
  const text = [
    hi(name),
    "",
    `Here's your own link to the ${build} test build:`,
    "",
    link,
    "",
    "Open it on the phone, tablet or computer you'd like to play on. It shows you what to do there.",
    "",
    `This link is just for you. Please don't pass it on. ${lastsText(expiresAt)}`,
    "",
    ...(termsUrl ? [...TERMS_IN_SHORT, `The full terms: ${termsUrl}`, ""] : []),
    "Questions? Just reply to this email.",
    "",
    "— Creatio Aura",
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#120f1f;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f4eadb">
<div style="max-width:520px;margin:0 auto;background:#1d1830;border-radius:20px;padding:32px">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#b9a8d6">Creatio Aura · Private test</p>
<h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:600;font-size:26px;color:#ffb35c">Your link to ${escape(build)}</h1>
<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${escape(hi(name))}</p>
<p style="margin:0 0 20px;font-size:16px;line-height:1.6">Here's your own link to the ${escape(build)} test build. Open it on the phone, tablet or computer you'd like to play on: it shows you what to do there.</p>
<p style="margin:0 0 20px"><a href="${link}" style="display:inline-block;background:#ff8a3d;color:#1d0f05;font-weight:bold;text-decoration:none;padding:14px 26px;border-radius:99px">Open my link</a></p>
<p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#d8cbb6">This link is just for you. Please don't pass it on. ${escape(lastsText(expiresAt))}</p>
${termsUrl ? `<div style="margin:6px 0 22px;padding:14px 16px;border:1px solid #4a3f66;border-radius:12px;background:#171327">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:1px;text-transform:uppercase;color:#b9a8d6">Before you download</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.55;color:#d8cbb6">By downloading, installing or using this beta build, you agree to the <a href="${termsUrl}" style="color:#ffb35c">Beta Tester Terms</a>. In short:</p>
<ul style="margin:0;padding-left:20px;font-size:14px;line-height:1.55;color:#d8cbb6">
<li>It's unfinished test software that you use at your own risk; Creatio Aura Ltd. isn't responsible for problems it causes on your devices.</li>
<li>The game is confidential: please don't post or talk about it publicly, social media included, without written permission from its creator and Creatio Aura Ltd.</li>
</ul></div>` : ""}
<p style="margin:0;font-size:15px;color:#d8cbb6">Questions? Just reply to this email.</p>
</div>
</body></html>`;
  return { subject: `Your link to the ${build} test`, text, html };
}
