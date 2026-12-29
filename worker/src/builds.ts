// Test builds (Andrew, 2026-12-29): in the creator's "Test builds" page, Andrew keeps each version's links for
// every way in (iPhone, Android from Google Play, Android's app file, the web), and makes a personal link for
// anyone he picks. That link opens their own page here (try.ts), which shows them how to get the build on the
// device they're holding. Nobody needs to sign up first.
//
//   POST /builds/admin/list      { project }                                  → versions, invites, the newest
//   POST /builds/admin/version   { project, version, links: { ios: { url, status, note }, … } } → saves them
//   POST /builds/admin/invite    { project, name, email, platforms, version, days }  → the code and its link
//   POST /builds/admin/revoke    { code }                                     → turns a link off
//   POST /builds/admin/email     { code }                                     → emails them their link
//
// Andrew's side only: his GitHub token (the creator's sign-in), as for guest creators, or the admin key.

import { saveBuilds } from "./approve";
import { BETAS, betaOf } from "./betas";
import { OFFERED, PLATFORMS, compareVersions, isStatus, isVersion, newInviteCode, normalizeCode, type Platform, type Status } from "./build-parts";
import { emailProblem } from "../../site/email-check.js";
import { allowEmail, isAdmin, newToken } from "./guard";
import { canPublish } from "./guests";
import type { Env } from "./index";
import { inviteEmail, sendEmail } from "./mail";

type Json = Record<string, unknown>;
const nowIso = () => new Date().toISOString();

/** The old builds table's name for each way in, which the "You're in" emails read. The app file has none there:
 *  that email sends Android testers through Google Play. */
const OLD_NAMES: Partial<Record<Platform, string>> = { ios: "iPhone", "android-play": "Android", web: "Web" };
/** The ways in that need a link of their own to be offered: Google Play's test and the web game have their usual ones. */
const NEEDS_LINK: Platform[] = ["ios", "android-file"];
/** The ways in that need the person's email: TestFlight and Google Play want it for the record, the web to sign in. */
export const NEEDS_EMAIL: Platform[] = ["ios", "android-play", "web"];
const EMAILS_PER_DAY = 400;

export interface VersionRow {
  project: string;
  version: string;
  platform: Platform;
  url: string;
  status: string;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface Invite {
  code: string;
  project: string;
  name: string;
  email: string | null;
  platforms: string;
  version: string | null;
  expires_at: string | null;
  created_at: string;
  opened_at: string | null;
  last_seen_at: string | null;
  opens: number;
  downloaded_at: string | null;
  downloads: number;
  testflight_at: string | null;
  play_at: string | null;
  web_link_at: string | null;
  signed_in_at: string | null;
  plays: number;
  emailed_at: string | null;
  signup_id: number | null;
  revoked_at: string | null;
}

/** An invite's ways in, from its stored list. */
export const platformsOf = (invite: Pick<Invite, "platforms">): Platform[] => {
  try {
    const list = JSON.parse(invite.platforms) as unknown[];
    return PLATFORMS.filter((p) => list.includes(p));
  } catch {
    return [];
  }
};

/** Turned off, or past its end. */
export const hasEnded = (invite: Pick<Invite, "revoked_at" | "expires_at">, now = nowIso()) =>
  !!invite.revoked_at || (!!invite.expires_at && invite.expires_at <= now);

/** An invite's own page. */
export const inviteLink = (env: Env, code: string) => `${env.SERVICE_URL.replace(/\/$/, "")}/try/${code}`;

export async function versionRows(env: Env, project: string): Promise<VersionRow[]> {
  return (await env.DB.prepare("SELECT * FROM build_versions WHERE project = ?").bind(project).all<VersionRow>()).results;
}

/** The versions, newest first, each with its ways in. */
export function versionsOf(rows: VersionRow[]) {
  const by = new Map<string, { version: string; created_at: string; updated_at: string; platforms: Partial<Record<Platform, Omit<VersionRow, "project" | "version" | "platform">>> }>();
  for (const row of rows) {
    const entry = by.get(row.version) ?? { version: row.version, created_at: row.created_at, updated_at: row.updated_at, platforms: {} };
    entry.created_at = entry.created_at < row.created_at ? entry.created_at : row.created_at;
    entry.updated_at = entry.updated_at > row.updated_at ? entry.updated_at : row.updated_at;
    entry.platforms[row.platform] = { url: row.url, status: row.status, note: row.note, created_at: row.created_at, updated_at: row.updated_at };
    by.set(row.version, entry);
  }
  return [...by.values()].sort((a, b) => compareVersions(b.version, a.version));
}

/** The newest version there is, on any way in; null before the first. */
export const newestOf = (rows: VersionRow[]) => versionsOf(rows)[0]?.version ?? null;

/** A way in's usual link, for a version that gives none: Google Play's test, the web game. */
function usualLink(env: Env, project: string, platform: Platform): string | null {
  if (platform === "android-play") return BETAS[project]?.playGroup?.optIn ?? null;
  if (platform === "web" && project === "ignis" && env.PLAY_URL) return `${env.PLAY_URL.replace(/\/$/, "")}/ignis-aura-web/`;
  return null;
}

/**
 * What an invite offers on one way in: the version it names, or for "the newest" the newest version that's ready
 * there, with its link. For "the newest" before any version there is ready, the link that's there anyway: Google
 * Play's test, the web game, or the TestFlight link the "You're in" emails use (with no version to name).
 * Null: not ready there yet.
 */
export async function offered(env: Env, project: string, version: string | null, platform: Platform, rows?: VersionRow[]) {
  const all = rows ?? (await versionRows(env, project));
  const ready = all
    .filter((r) => r.platform === platform && OFFERED.includes(r.status as Status) && (r.url || !NEEDS_LINK.includes(platform)))
    .sort((a, b) => compareVersions(b.version, a.version));
  const row = version === null ? ready[0] : ready.find((r) => r.version === version);
  const usual = usualLink(env, project, platform);
  if (row) return { version: row.version, url: row.url || usual! };
  if (version !== null) return null;
  if (usual) return { version: null, url: usual };
  if (platform === "ios") {
    const old = await env.DB.prepare("SELECT url FROM builds WHERE project = ? AND platform = 'iPhone'").bind(project).first<{ url: string }>();
    return old?.url && /^https:\/\/testflight\.apple\.com\//.test(old.url) ? { version: null, url: old.url } : null;
  }
  return null;
}

/**
 * Saves a version's ways in: each with its status, link and note. A way in set to "none" is taken out of that
 * version. When it's the newest version, its ready links become the "You're in" emails' links too.
 */
async function saveVersion(env: Env, project: string, body: Json) {
  const version = String(body.version ?? "").trim();
  if (!isVersion(version)) return { error: "version" };
  const given = (body.links ?? {}) as Record<string, unknown>;
  const now = nowIso();
  const changes: D1PreparedStatement[] = [];
  for (const platform of PLATFORMS) {
    const entry = given[platform] as Json | null | undefined;
    if (entry === undefined) continue;
    const status = entry === null ? "none" : String(entry.status ?? "");
    if (status === "none") {
      changes.push(env.DB.prepare("DELETE FROM build_versions WHERE project = ? AND version = ? AND platform = ?").bind(project, version, platform));
      continue;
    }
    if (!isStatus(status)) return { error: "status", platform };
    const url = String(entry!.url ?? "").trim();
    if (url && !/^https:\/\/\S+$/.test(url)) return { error: "link", platform };
    if (!url && OFFERED.includes(status) && NEEDS_LINK.includes(platform)) return { error: "link-needed", platform };
    const note = String(entry!.note ?? "").trim().slice(0, 300);
    changes.push(
      env.DB.prepare(
        `INSERT INTO build_versions (project, version, platform, url, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project, version, platform) DO UPDATE SET url = excluded.url, status = excluded.status, note = excluded.note, updated_at = excluded.updated_at`,
      ).bind(project, version, platform, url, status, note, now, now),
    );
  }
  if (changes.length) await env.DB.batch(changes);
  // The newest version's ready links are the ones everyone let in from now on gets in their "You're in" email.
  const rows = await versionRows(env, project);
  if (newestOf(rows) === version) {
    const links: Record<string, string> = {};
    for (const row of rows.filter((r) => r.version === version && OFFERED.includes(r.status as Status) && r.url)) {
      const old = OLD_NAMES[row.platform];
      if (old && BETAS[project]?.platforms.includes(old)) links[old] = row.url;
    }
    if (Object.keys(links).length) await saveBuilds(env, project, links);
  }
  return { version };
}

async function createInvite(env: Env, project: string, body: Json) {
  const name = String(body.name ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  if (!name) return { error: "name" };
  const platforms = PLATFORMS.filter((p) => Array.isArray(body.platforms) && body.platforms.includes(p));
  if (!platforms.length) return { error: "platforms" };
  const email = String(body.email ?? "").trim().toLowerCase();
  if (email) {
    const problem = emailProblem(email);
    if (problem) return problem;
  } else if (platforms.some((p) => NEEDS_EMAIL.includes(p))) return { error: "email-needed" };
  const version = body.version === null || body.version === undefined || body.version === "" ? null : String(body.version);
  if (version !== null && !(await versionRows(env, project)).some((r) => r.version === version)) return { error: "version" };
  const days = body.days === null || body.days === undefined ? null : Number(body.days);
  if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 365)) return { error: "days" };
  const now = new Date();
  const expires = days === null ? null : new Date(now.getTime() + days * 86_400_000).toISOString();
  // Six from 31: about 900 million codes, so a clash is rare; try again if one happens.
  for (let tries = 0; tries < 5; tries++) {
    const code = newInviteCode();
    const made = await env.DB.prepare(
      `INSERT INTO invites (code, project, name, email, platforms, version, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (code) DO NOTHING`,
    )
      .bind(code, project, name, email || null, JSON.stringify(platforms), version, expires, now.toISOString())
      .run();
    if (made.meta.changes) return { invite: await inviteFor(env, code) };
  }
  return { error: "server" };
}

export const inviteFor = (env: Env, code: string) => env.DB.prepare("SELECT * FROM invites WHERE code = ?").bind(code).first<Invite>();

/** An invite as the creator shows it: its link, its ways in as a list, and whether it's ended. */
export const shown = (env: Env, invite: Invite) => {
  const { signup_id: _made, ...rest } = invite;
  return { ...rest, platforms: platformsOf(invite), link: inviteLink(env, invite.code), ended: hasEnded(invite) };
};

/**
 * Turns a link off: its page says it has ended. If it made them a tester for the web game, that goes too (unless
 * another of their links that's still on uses it), so they can't ask for a sign-in link again.
 */
async function revokeInvite(env: Env, code: string) {
  const invite = await inviteFor(env, code);
  if (!invite) return { error: "not-found" };
  await env.DB.prepare("UPDATE invites SET revoked_at = ? WHERE code = ? AND revoked_at IS NULL").bind(nowIso(), code).run();
  if (invite.signup_id !== null) {
    const other = await env.DB.prepare(
      "SELECT code FROM invites WHERE project = ? AND email = ? AND code != ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND web_link_at IS NOT NULL ORDER BY created_at DESC LIMIT 1",
    )
      .bind(invite.project, invite.email, code, nowIso())
      .first<{ code: string }>();
    await env.DB.batch(
      other
        ? [env.DB.prepare("UPDATE invites SET signup_id = ? WHERE code = ?").bind(invite.signup_id, other.code)]
        : [env.DB.prepare("DELETE FROM signups WHERE id = ? AND source = 'test_link'").bind(invite.signup_id)],
    );
  }
  return { invite: await inviteFor(env, code) };
}

/** Emails them their link (from the studio's address, as every email from the service is). */
async function emailInvite(env: Env, code: string) {
  const invite = await inviteFor(env, code);
  if (!invite) return { error: "not-found" };
  if (!invite.email) return { error: "no-email" };
  if (hasEnded(invite)) return { error: "ended" };
  if (!(await allowEmail(env, EMAILS_PER_DAY))) return { error: "busy" };
  const rows = await versionRows(env, invite.project);
  const app = BETAS[invite.project]?.name ?? invite.project;
  const terms = BETAS[invite.project]?.terms ? `${env.SITE_URL.replace(/\/$/, "")}/beta/terms/` : "";
  const content = inviteEmail(app, invite.name, invite.version ?? newestOf(rows), inviteLink(env, code), invite.expires_at, terms);
  const result = await sendEmail(env, { to: invite.email, ...content });
  await env.DB.prepare("UPDATE invites SET emailed_at = ? WHERE code = ?").bind(nowIso(), code).run();
  return { sent: result === true, queued: result === "queued", invite: await inviteFor(env, code) };
}

/** Handles /builds/admin/…: every call a POST with a JSON body, from the creator. */
export async function buildsAdmin(env: Env, request: Request, path: string, body: Json, headers: Record<string, string>): Promise<Response> {
  const reply = (data: Json, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
  const answer = (result: Json & { error?: unknown }) =>
    result.error ? reply({ ok: false, ...result }, result.error === "not-found" ? 404 : 400) : reply({ ok: true, ...result });
  if (!isAdmin(env, request) && !(await canPublish(body.github))) return reply({ ok: false, error: "not-allowed" }, 401);
  const project = betaOf(body.project);
  if (!project) return reply({ ok: false, error: "project" }, 400);
  const code = typeof body.code === "string" ? normalizeCode(body.code) : null;

  if (path === "/builds/admin/list") {
    const rows = await versionRows(env, project);
    const invites = (
      await env.DB.prepare("SELECT * FROM invites WHERE project = ? ORDER BY created_at DESC LIMIT 500").bind(project).all<Invite>()
    ).results;
    return reply({
      ok: true,
      project,
      newest: newestOf(rows),
      versions: versionsOf(rows),
      invites: invites.map((invite) => shown(env, invite)),
      service: env.SERVICE_URL.replace(/\/$/, ""),
      playGroup: BETAS[project]?.playGroup ?? null,
    });
  }
  if (path === "/builds/admin/version") return answer(await saveVersion(env, project, body));
  if (path === "/builds/admin/invite") {
    const made = await createInvite(env, project, body);
    return answer("invite" in made && made.invite ? { invite: shown(env, made.invite) } : made);
  }
  if (path === "/builds/admin/revoke" || path === "/builds/admin/email") {
    if (!code) return reply({ ok: false, error: "code" }, 400);
    const done = path === "/builds/admin/revoke" ? await revokeInvite(env, code) : await emailInvite(env, code);
    return answer("invite" in done && done.invite ? { ...done, invite: shown(env, done.invite) } : done);
  }
  return reply({ ok: false, error: "not-found" }, 404);
}

/**
 * Pressing "Play in your browser": they become an Ignis Aura tester for the web (as Andrew's own invitations do,
 * npm run add-testers), so the web game's sign-in emails them a link. Already a tester, or signed up themselves:
 * their own row gets the web too, and stays theirs when the link is turned off.
 */
export async function addWebTester(env: Env, invite: Invite) {
  const email = invite.email!;
  const now = nowIso();
  const existing = await env.DB.prepare("SELECT id, platforms FROM signups WHERE project = ? AND email = ?")
    .bind(invite.project, email)
    .first<{ id: number; platforms: string }>();
  if (existing) {
    const platforms = existing.platforms.split(",").filter(Boolean);
    if (!platforms.includes("Web")) platforms.push("Web");
    await env.DB.prepare("UPDATE signups SET platforms = ?, confirmed_at = COALESCE(confirmed_at, ?), approved_at = COALESCE(approved_at, ?) WHERE id = ?")
      .bind(platforms.join(","), now, now, existing.id)
      .run();
  } else {
    const consent = `Added by Andrew through a personal test link (${invite.code}), not through the form (${now.slice(0, 10)}).`;
    const row = await env.DB.prepare(
      `INSERT INTO signups (project, email, platforms, notes, consent_text, consent_at, created_at, confirmed_at, leave_hash, approved_at, source)
       VALUES (?, ?, 'Web', '', ?, ?, ?, ?, ?, ?, 'test_link') RETURNING id`,
    )
      .bind(invite.project, email, consent, now, now, now, (await newToken()).hash, now)
      .first<{ id: number }>();
    await env.DB.prepare("UPDATE invites SET signup_id = ? WHERE code = ?").bind(row!.id, invite.code).run();
  }
  await env.DB.prepare("UPDATE invites SET web_link_at = ? WHERE code = ?").bind(now, invite.code).run();
}

/**
 * The web game says someone with this email signed in, or opened it again (at most once a day): their links that
 * sent them there count it, for the creator's "Signed in · played on N days".
 */
export async function webSeen(env: Env, email: string) {
  const now = nowIso();
  await env.DB.prepare(
    "UPDATE invites SET signed_in_at = COALESCE(signed_in_at, ?), last_seen_at = ?, plays = plays + 1 WHERE project = 'ignis' AND email = ? AND web_link_at IS NOT NULL AND revoked_at IS NULL",
  )
    .bind(now, now, email)
    .run();
}
