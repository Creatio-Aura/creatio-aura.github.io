// A personal test link's own page (test builds, 2026-12-29): /try/<code> shows the person Andrew picked how to get
// the build on the device they're holding, first, with the other ways their link allows below. Only while the link
// is on: turned off, or past its end, it says so and nothing more.
//
//   GET  /try/<code>              → their page (opening it is noted; link previews don't count)
//   GET  /try/<code>/testflight   → the TestFlight invite
//   GET  /try/<code>/play         → Google Play's test
//   GET  /try/<code>/file         → the Android app file
//   POST /try/<code>/web          → makes them a web tester, then the web game emails them its sign-in link
//
// Nothing here is about the game itself: only its name, the version, and how to install it.

import { BETAS } from "./betas";
import { addWebTester, hasEnded, inviteFor, newestOf, offered, platformsOf, versionRows, type Invite } from "./builds";
import { deviceOf, isChromeOnAndroid, isPreviewBot, maskEmail, normalizeCode, type Platform } from "./build-parts";
import { allow, visitorKey } from "./guard";
import type { Env } from "./index";
import { groupSteps, lastsText } from "./mail";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const TESTFLIGHT_APP = "https://apps.apple.com/app/testflight/id899247664";

type Offer = { version: string | null; url: string } | null;

function page(env: Env, title: string, body: string, status = 200, script = ""): Response {
  const play = (env.PLAY_URL ?? "").replace(/\/$/, "");
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer"><title>${escape(title)}</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: #140e0a; color: #f1e3c6; padding: 28px 18px 48px;
  font: 18px/1.55 "Crimson Pro", Georgia, "Times New Roman", serif; }
main { max-width: 460px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
h1 { margin: 0; font: 700 40px/1.1 "Grenze Gotisch", Georgia, serif; color: #f4dfa8; letter-spacing: 0.3px; }
h2 { margin: 0 0 4px; font: 700 25px/1.2 "Grenze Gotisch", Georgia, serif; color: #f4dfa8; }
p { margin: 0; }
.eyebrow { font: 600 13px/1.4 system-ui, sans-serif; letter-spacing: 1.5px; text-transform: uppercase; color: #bfa982; }
.muted, .how, .note { color: #bfa982; }
.note { font-size: 16px; }
.way { background: #1e1611; border: 1px solid #3a2b1f; border-radius: 16px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
ol { margin: 0; padding: 0; list-style: none; counter-reset: step; display: flex; flex-direction: column; gap: 16px; }
ol > li { counter-increment: step; display: grid; grid-template-columns: 34px 1fr; gap: 4px 10px; }
ol > li::before { content: counter(step); grid-row: span 3; width: 30px; height: 30px; border-radius: 50%; background: #e8792b; color: #1a0e06;
  font: 700 16px/30px system-ui, sans-serif; text-align: center; }
li b { color: #f1e3c6; }
.button, button { display: flex; align-items: center; justify-content: center; min-height: 48px; padding: 10px 20px; border-radius: 12px;
  border: 1px solid #e8792b; background: #e8792b; color: #1a0e06; font: 700 17px/1.2 system-ui, sans-serif; text-decoration: none;
  cursor: pointer; width: 100%; margin-top: 6px; text-align: center; }
.button.quiet { background: transparent; color: #f4dfa8; border-color: #574230; }
form { margin: 0; }
a { color: #f4dfa8; }
.chrome { background: #ffd166; color: #1d0f05; border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 6px; }
.chrome b, .chrome p { color: #1d0f05; }
.chrome .button { background: #1d0f05; color: #ffd166; border-color: #1d0f05; }
.wait { color: #e8a03c; font-weight: 600; }
details { display: flex; flex-direction: column; gap: 14px; }
summary { cursor: pointer; min-height: 48px; display: flex; align-items: center; gap: 10px; padding: 0 16px; border: 1px solid #574230;
  border-radius: 12px; color: #f4dfa8; font: 600 17px system-ui, sans-serif; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary::before { content: "+"; font-size: 22px; line-height: 1; color: #e8792b; }
details[open] > summary::before { content: "−"; }
details[open] > summary { margin-bottom: 14px; }
details .way + .way { margin-top: 14px; }
.terms { border-top: 1px solid #3a2b1f; padding-top: 16px; font-size: 15px; color: #bfa982; display: flex; flex-direction: column; gap: 8px; }
.terms ul { margin: 0; padding-left: 20px; }
</style></head><body><main>${body}</main>${script}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'self'${play ? ` ${play}` : ""}; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  );
}

const ended = (env: Env) =>
  page(env, "This link has ended", `<h1>This link has ended</h1><p>This link has ended. Ask the person who sent it for a new one.</p>`, 410);

const unknown = (env: Env) =>
  page(
    env,
    "Link not found",
    `<h1>Link not found</h1><p>We can't find this link. Check you have all of it, or ask the person who sent it for a new one.</p>`,
    404,
  );

const notReady = (env: Env) =>
  page(env, "Not ready yet", `<h1>Not ready yet</h1><p>This build isn't ready here yet. Check back soon, or ask the person who sent the link.</p>`, 404);

const redirect = (to: string) => new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

const button = (href: string, label: string, quiet = false) => `<a class="button${quiet ? " quiet" : ""}" href="${escape(href)}">${escape(label)}</a>`;

/** "This is version 1.0.4", under a way in whose build isn't the page's own. */
const versionNote = (offer: Offer, shown: string | null) =>
  offer?.version && offer.version !== shown ? `<p class="note">This is version ${escape(offer.version)}.</p>` : "";

function iosWay(code: string, offer: Offer, shown: string | null) {
  return `<section class="way"><h2>On iPhone or iPad</h2>
<p class="how">Through TestFlight, Apple's app for test builds.</p>${versionNote(offer, shown)}
${
  offer
    ? `<ol><li><b>Get TestFlight</b><span>Free, from the App Store. Skip this if you have it.</span>${button(TESTFLIGHT_APP, "Get TestFlight", true)}</li>
<li><b>Open your invite</b><span>TestFlight opens. Press Accept, then Install.</span>${button(`/try/${code}/testflight`, "Open my invite")}</li></ol>`
    : `<p class="wait">Not ready yet. Check back soon.</p>`
}</section>`;
}

function playWay(invite: Invite, offer: Offer, shown: string | null, ua: string, host: string) {
  const beta = BETAS[invite.project];
  const group = beta?.playGroup;
  if (!offer || !group) return `<section class="way"><h2>On Android, from Google Play</h2><p class="wait">Not ready yet. Check back soon.</p></section>`;
  const steps = groupSteps(beta.name, { join: group.join, optIn: offer.url });
  const onAndroid = deviceOf(ua) === "android";
  const chrome = !onAndroid
    ? `<p class="note">Open this page on your Android phone, in Chrome.</p>`
    : isChromeOnAndroid(ua)
      ? `<p class="note">You're in Chrome: good. Open each link here.</p>`
      : `<div class="chrome"><b>Open this page in Chrome</b><p>Google Play's test pages can stop partway in other browsers, like Samsung Internet or the one inside your email app.</p>${button(
          `intent://${host}/try/${invite.code}#Intent;scheme=https;package=com.android.chrome;end`,
          "Open in Chrome",
        )}</div>`;
  const hrefs = [steps[0]!.url, `/try/${invite.code}/play`, steps[2]!.url];
  return `<section class="way"><h2>On Android, from Google Play</h2>
<p class="how">Updates come through Google Play. Use the same Google account for every step: the one your Play Store uses.</p>${versionNote(offer, shown)}
${chrome}
<ol>${steps.map((step, i) => `<li><b>${escape(step.title)}</b><span>${escape(step.note)}</span>${button(hrefs[i]!, step.button, i !== 1)}</li>`).join("")}</ol></section>`;
}

function fileWay(code: string, app: string, offer: Offer, shown: string | null, newest: boolean) {
  return `<section class="way"><h2>On Android, with the app file</h2>
<p class="how">No Google account needed.${newest ? " For a newer build later, open this link again." : ""}</p>${versionNote(offer, shown)}
${
  offer
    ? `<ol><li><b>Download the app</b><span>If your browser asks whether to keep the file, press Download.</span>${button(`/try/${code}/file`, `Download ${app}`)}</li>
<li><b>Open it and press Install</b><span>If your phone asks, allow installing apps from your browser. A newer build installs over the old one.</span></li></ol>`
    : `<p class="wait">Not ready yet. Check back soon.</p>`
}</section>`;
}

function webWay(invite: Invite, offer: Offer, shown: string | null) {
  return `<section class="way"><h2>In your browser</h2>
<p class="how">Nothing to install. Works on a phone, tablet or computer.</p>${versionNote(offer, shown)}
${
  offer && invite.email
    ? `<form method="post" action="/try/${invite.code}/web"><button type="submit">Email me my sign-in link</button></form>
<p class="note">We'll send it to ${escape(maskEmail(invite.email))}. Open it in this browser within 7 days. After that, this browser stays signed in.</p>
<p class="note">Already signed in here? <a href="${escape(offer.url)}">Open the game</a>.</p>`
    : `<p class="wait">Not ready yet. Check back soon.</p>`
}</section>`;
}

/** Which ways in to show first on this device: its own, else the web; the rest go under "Other ways". */
function lead(device: ReturnType<typeof deviceOf>, allowed: Platform[]): Platform[] {
  const own: Platform[] = device === "ios" ? ["ios"] : device === "android" ? ["android-play", "android-file"] : ["web"];
  const first = allowed.filter((p) => own.includes(p));
  return first.length ? first : allowed.filter((p) => p === "web");
}

async function invitePage(env: Env, request: Request, invite: Invite) {
  const ua = request.headers.get("User-Agent") ?? "";
  const host = new URL(request.url).host;
  const rows = await versionRows(env, invite.project);
  const app = BETAS[invite.project]?.name ?? invite.project;
  const shown = invite.version ?? newestOf(rows);
  const allowed = platformsOf(invite);
  const offers = new Map<Platform, Offer>();
  for (const p of allowed) offers.set(p, await offered(env, invite.project, invite.version, p, rows));
  const way = (p: Platform) =>
    p === "ios"
      ? iosWay(invite.code, offers.get(p)!, shown)
      : p === "android-play"
        ? playWay(invite, offers.get(p)!, shown, ua, host)
        : p === "android-file"
          ? fileWay(invite.code, app, offers.get(p)!, shown, invite.version === null)
          : webWay(invite, offers.get(p)!, shown);
  const device = deviceOf(ua);
  const first = lead(device, allowed);
  const rest = allowed.filter((p) => !first.includes(p));
  const elsewhere =
    first.length === 0
      ? `<p class="note">${device === "computer" ? "Open this link on your phone to install it." : "This link is for another kind of device: open it there."} The steps are below.</p>`
      : "";
  const terms = BETAS[invite.project]?.terms
    ? `<section class="terms"><p><b>Before you play.</b> By downloading, installing or using this test build, you agree to the <a href="${escape(env.SITE_URL.replace(/\/$/, ""))}/beta/terms/">Beta Tester Terms</a>. In short:</p>
<ul><li>It's unfinished test software that you use at your own risk; Creatio Aura Ltd. isn't responsible for problems it causes on your devices.</li>
<li>The game is confidential: please don't post or talk about it publicly, social media included, without written permission from its creator and Creatio Aura Ltd.</li></ul></section>`
    : "";
  const title = shown ? `${app} ${shown}` : app;
  return page(
    env,
    title,
    `<p class="eyebrow">Private test · for ${escape(invite.name)}</p>
<h1>${escape(title)}</h1>
<p>This link is just for you. Please don't pass it on.</p>
${elsewhere}
${first.map(way).join("\n")}
${rest.length ? (first.length ? `<details><summary>Other ways to play</summary>${rest.map(way).join("\n")}</details>` : rest.map(way).join("\n")) : ""}
${terms}
<p class="note">${escape(lastsText(invite.expires_at))} Questions? Ask the person who sent you this link.</p>`,
  );
}

/** Pressing "Email me my sign-in link": the web game sends it, as it does for every tester who asks. */
function webHandOff(env: Env, email: string) {
  const play = (env.PLAY_URL ?? "").replace(/\/$/, "");
  return page(
    env,
    "Sending your link",
    `<h1>Sending your link</h1>
<form id="go" method="post" action="${escape(play)}/ignis-aura-web/__login/email">
<input type="hidden" name="email" value="${escape(email)}"><input type="hidden" name="next" value="/ignis-aura-web/">
<p class="muted">One moment. If nothing happens, press the button.</p>
<button type="submit">Email me my sign-in link</button></form>`,
    200,
    `<script>document.getElementById("go").submit();</script>`,
  );
}

/** Handles /try/…: the page, and each of its buttons. */
export async function tryRoute(env: Env, request: Request, url: URL): Promise<Response> {
  const [, , raw = "", action = "", ...extra] = url.pathname.split("/");
  const key = await visitorKey(env, request);
  // Plenty for anyone opening their link; slow for anyone guessing codes.
  if (!(await allow(env, "try", key, 600))) return page(env, "Slow down", "<h1>Slow down</h1><p>Too many tries. Wait an hour, then open your link again.</p>", 429);
  const code = extra.length ? null : normalizeCode(decodeURIComponent(raw));
  const invite = code ? await inviteFor(env, code) : null;
  if (!invite) {
    if (!(await allow(env, "try-miss", key, 30))) return page(env, "Slow down", "<h1>Slow down</h1><p>Too many tries. Wait an hour, then try again.</p>", 429);
    return unknown(env);
  }
  if (hasEnded(invite)) return ended(env);
  const ua = request.headers.get("User-Agent") ?? "";
  const person = !isPreviewBot(ua);
  const now = new Date().toISOString();
  const get = request.method === "GET" || request.method === "HEAD";
  const allowed = platformsOf(invite);

  if (action === "" && get) {
    if (person && request.method === "GET") {
      await env.DB.prepare("UPDATE invites SET opened_at = COALESCE(opened_at, ?), last_seen_at = ?, opens = opens + 1 WHERE code = ?")
        .bind(now, now, invite.code)
        .run();
    }
    return invitePage(env, request, invite);
  }
  const steps: Record<string, [Platform, string]> = {
    testflight: ["ios", "testflight_at = COALESCE(testflight_at, ?)"],
    play: ["android-play", "play_at = COALESCE(play_at, ?)"],
    file: ["android-file", "downloaded_at = COALESCE(downloaded_at, ?), downloads = downloads + 1"],
  };
  const step = Object.hasOwn(steps, action) ? steps[action] : undefined;
  if (step && get) {
    const [platform, noted] = step;
    if (!allowed.includes(platform)) return unknown(env);
    const offer = await offered(env, invite.project, invite.version, platform);
    if (!offer) return notReady(env);
    if (person && request.method === "GET") {
      await env.DB.prepare(`UPDATE invites SET ${noted}, last_seen_at = ? WHERE code = ?`).bind(now, now, invite.code).run();
    }
    return redirect(offer.url);
  }
  if (action === "web" && request.method === "POST") {
    if (!allowed.includes("web") || !invite.email) return unknown(env);
    if (!(await offered(env, invite.project, invite.version, "web"))) return notReady(env);
    await addWebTester(env, invite);
    return webHandOff(env, invite.email);
  }
  return unknown(env);
}
