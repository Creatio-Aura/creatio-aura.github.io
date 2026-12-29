// Test builds and personal links (Andrew, 2026-12-29): the creator's "Test builds" page keeps each version's links,
// and makes a link for anyone he picks; /try/<code> shows them how to get the build on their device. Runs the
// service locally (wrangler dev, a throwaway database), as test/signup.test.mjs does; emails stay in the outbox.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import {
  CODE_ALPHABET,
  compareVersions,
  deviceOf,
  isChromeOnAndroid,
  isPreviewBot,
  maskEmail,
  newInviteCode,
  normalizeCode,
} from "../src/build-parts.ts";

const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}`;
const SITE = "https://creatio-aura.com";
const PLAY = "https://ignis-aura-play.creatio-aura.workers.dev";
const cwd = new URL("..", import.meta.url);
const state = mkdtempSync(join(tmpdir(), "beta-builds-"));
let server;

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  chrome: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  samsung: "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
  preview: "facebookexternalhit/1.1 Facebot Twitterbot/1.0",
};

const vars = {
  MAIL_MODE: "test",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
  PASS_SECRET: "test-pass-secret",
  IP_SALT: "test-salt",
  SMTP_PASSWORD: "unused",
  SERVICE_URL: BASE,
  ADMIN_TOKEN: "test-admin-key",
  INTERNAL_TOKEN: "test-internal-key",
  OWNER_EMAIL: "studio@example.com",
  MAIL_PER_HOUR: "1000",
  LINKS_VIA_SITE: "0",
};

before(async () => {
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "creatio-aura-beta", "--local", "--persist-to", state], {
    cwd,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    stdio: "ignore",
  });
  const args = ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", state];
  for (const [key, value] of Object.entries(vars)) args.push("--var", `${key}:${value}`);
  server = spawn("npx", args, {
    cwd,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      await fetch(`${BASE}/__outbox`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error("The service didn't start");
});

after(() => {
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {
    server?.kill();
  }
  rmSync(state, { recursive: true, force: true });
});

/** Andrew's side, as the creator calls it (here with the admin key instead of his GitHub token). */
const asAndrew = (path, body, key = "test-admin-key") =>
  fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: SITE, ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
  }).then(async (response) => ({ status: response.status, body: await response.json() }));
const admin = (path, body) =>
  fetch(`${BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer test-admin-key", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json());
const internal = (path, body) =>
  fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-key" },
    body: JSON.stringify(body),
  });
/** Opening a link on a device. */
const open = (path, ua = UA.iphone, init = {}) =>
  fetch(`${BASE}${path}`, { redirect: "manual", ...init, headers: { "User-Agent": ua, ...(init.headers ?? {}) } });
const outbox = async () => (await fetch(`${BASE}/__outbox`)).json();
const invites = async () => (await asAndrew("/builds/admin/list", { project: "ignis" })).body.invites;
const inviteOf = async (code) => (await invites()).find((i) => i.code === code);

const TESTFLIGHT = "https://testflight.apple.com/join/AbC123xy";
const APK_105 = "https://expo.dev/artifacts/eas/one-zero-five.apk";
const APK_104 = "https://expo.dev/artifacts/eas/one-zero-four.apk";

test("invite codes: six letters and digits that can't be mistaken, read back however they're typed", () => {
  for (let i = 0; i < 200; i++) {
    const code = newInviteCode();
    assert.match(code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
    assert.ok([...code.replace("-", "")].every((c) => CODE_ALPHABET.includes(c)), code);
  }
  assert.equal(normalizeCode("k7q4md"), "K7Q-4MD");
  assert.equal(normalizeCode(" K7Q-4MD "), "K7Q-4MD");
  // 0, O, 1, I and L aren't used: a code with one isn't ours.
  assert.equal(normalizeCode("K7Q-4M0"), null);
  assert.equal(normalizeCode("K7Q-4M"), null);
});

test("versions sort by their numbers, devices and link previews are told apart, and addresses are masked", () => {
  assert.ok(compareVersions("1.0.10", "1.0.9") > 0);
  assert.ok(compareVersions("1.0.5", "1.0.5 (42)") < 0);
  assert.equal(compareVersions("2.0", "2.0.0") < 0, true);
  assert.equal(deviceOf(UA.iphone), "ios");
  assert.equal(deviceOf(UA.samsung), "android");
  assert.equal(deviceOf(UA.mac), "computer");
  assert.equal(isChromeOnAndroid(UA.chrome), true);
  assert.equal(isChromeOnAndroid(UA.samsung), false);
  assert.equal(isPreviewBot(UA.preview), true);
  assert.equal(isPreviewBot("Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)"), true);
  assert.equal(isPreviewBot(UA.iphone), false);
  assert.equal(isPreviewBot(""), true);
  assert.equal(maskEmail("sam@example.com"), "s•••@example.com");
});

test("only Andrew can see or change test builds", async () => {
  assert.equal((await asAndrew("/builds/admin/list", { project: "ignis" }, null)).status, 401);
  assert.equal((await asAndrew("/builds/admin/list", { project: "ignis", github: "not-a-real-token-at-all" }, null)).status, 401);
  assert.equal((await asAndrew("/builds/admin/list", { project: "ignis" }, "wrong-key")).status, 401);
});

test("a version's links: checked, kept as history, and the newest one's become the welcome emails' links", async () => {
  const save = (version, links) => asAndrew("/builds/admin/version", { project: "ignis", version, links });
  assert.equal((await save("one", { ios: { status: "ready", url: TESTFLIGHT } })).body.error, "version");
  assert.equal((await save("1.0.5", { ios: { status: "ready" } })).body.error, "link-needed");
  assert.equal((await save("1.0.5", { ios: { status: "ready", url: "http://testflight.apple.com/x" } })).body.error, "link");
  assert.equal((await save("1.0.5", { ios: { status: "shipped", url: TESTFLIGHT } })).body.error, "status");

  const saved = await save("1.0.5", {
    ios: { status: "ready", url: TESTFLIGHT },
    "android-play": { status: "waiting-review", url: "" },
    "android-file": { status: "ready", url: APK_105 },
    web: { status: "live", url: "" },
  });
  assert.equal(saved.status, 200);
  // An older one, added later, doesn't take the newest's place.
  await save("1.0.4", { "android-file": { status: "ready", url: APK_104 }, ios: { status: "ready", url: "https://testflight.apple.com/join/older" } });
  const list = (await asAndrew("/builds/admin/list", { project: "ignis" })).body;
  assert.equal(list.newest, "1.0.5");
  assert.deepEqual(list.versions.map((v) => v.version), ["1.0.5", "1.0.4"]);
  assert.equal(list.versions[0].platforms["android-play"].status, "waiting-review");
  assert.equal(list.versions[0].platforms.ios.url, TESTFLIGHT);
  const builds = await admin("/admin/builds", { project: "ignis" });
  assert.equal(builds.builds.iPhone, TESTFLIGHT);

  // "Not in this version" takes a way in out of it.
  await save("1.0.4", { ios: { status: "none" } });
  const after = (await asAndrew("/builds/admin/list", { project: "ignis" })).body.versions[1];
  assert.equal(after.platforms.ios, undefined);
  assert.equal(after.platforms["android-file"].url, APK_104);
});

test("making a link: a name, what they get, an email for iPhone, Google Play and the web", async () => {
  const make = (body) => asAndrew("/builds/admin/invite", { project: "ignis", ...body });
  assert.equal((await make({ name: "", platforms: ["ios"], email: "sam@example.com" })).body.error, "name");
  assert.equal((await make({ name: "Sam", platforms: [] })).body.error, "platforms");
  assert.equal((await make({ name: "Sam", platforms: ["ios"] })).body.error, "email-needed");
  assert.equal((await make({ name: "Sam", platforms: ["ios"], email: "sam@gmail.con" })).body.error, "email-typo");
  assert.equal((await make({ name: "Sam", platforms: ["ios"], email: "sam@example.com", version: "9.9.9" })).body.error, "version");
  assert.equal((await make({ name: "Sam", platforms: ["ios"], email: "sam@example.com", days: 0 })).body.error, "days");
  // The app file alone needs no email.
  assert.equal((await make({ name: "Kit", platforms: ["android-file"] })).status, 200);

  const made = await make({ name: "Sam", email: "Sam@Example.com", platforms: ["ios", "android-play", "android-file", "web"], days: 7 });
  assert.equal(made.status, 200);
  const { invite } = made.body;
  assert.match(invite.code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  assert.equal(invite.link, `${BASE}/try/${invite.code}`);
  assert.equal(invite.email, "sam@example.com");
  assert.deepEqual(invite.platforms, ["ios", "android-play", "android-file", "web"]);
  const days = (Date.parse(invite.expires_at) - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days <= 7, String(days));
  assert.equal(invite.opened_at, null);
});

test("their page on an iPhone: TestFlight first, the rest below; opening it is noted, link previews aren't", async () => {
  const { invite } = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Robin", email: "robin@example.com", platforms: ["ios", "android-file", "web"] })).body;
  // A link preview (Messages, Slack) opens it first: not counted.
  assert.equal((await open(`/try/${invite.code}`, UA.preview)).status, 200);
  assert.equal((await inviteOf(invite.code)).opened_at, null);

  const response = await open(`/try/${invite.code.toLowerCase().replace("-", "")}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("x-robots-tag"), /noindex/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const html = await response.text();
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(html, /<h1>Ignis Aura 1\.0\.5<\/h1>/);
  assert.match(html, /Private test · for Robin/);
  assert.match(html, /This link is just for you\. Please don't pass it on\./);
  assert.match(html, /It doesn(&#39;|')t run out\./);
  assert.match(html, /Beta Tester Terms/);
  assert.ok(html.indexOf("On iPhone or iPad") < html.indexOf("Other ways to play"));
  assert.ok(html.indexOf("Other ways to play") < html.indexOf("On Android, with the app file"));
  // Only what the link allows: no Google Play here.
  assert.doesNotMatch(html, /from Google Play/);
  assert.match(html, /Get TestFlight/);
  assert.match(html, new RegExp(`href="/try/${invite.code}/testflight"`));
  const seen = await inviteOf(invite.code);
  assert.ok(seen.opened_at);
  assert.equal(seen.opens, 1);

  const testflight = await open(`/try/${invite.code}/testflight`);
  assert.equal(testflight.status, 302);
  assert.equal(testflight.headers.get("location"), TESTFLIGHT);
  assert.ok((await inviteOf(invite.code)).testflight_at);
});

test("their page on Android: Google Play's steps and the app file first, with a way into Chrome when it's another browser", async () => {
  const { invite } = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Ari", email: "ari@example.com", platforms: ["ios", "android-play", "android-file"] })).body;
  const samsung = await (await open(`/try/${invite.code}`, UA.samsung)).text();
  assert.ok(samsung.indexOf("On Android, from Google Play") < samsung.indexOf("Other ways to play"));
  assert.ok(samsung.indexOf("On Android, with the app file") < samsung.indexOf("Other ways to play"));
  assert.ok(samsung.indexOf("Other ways to play") < samsung.indexOf("On iPhone or iPad"));
  assert.match(samsung, /Open this page in Chrome/);
  assert.match(samsung, new RegExp(`intent://127\\.0\\.0\\.1:${PORT}/try/${invite.code}#Intent;scheme=https;package=com\\.android\\.chrome;end`));
  assert.match(samsung, /groups\.google\.com\/g\/ignis-aura-testers/);
  assert.match(samsung, /Join the testers group/);
  // Google Play's build is still waiting for Google: the steps still work, for the version that's on the test now.
  const chrome = await (await open(`/try/${invite.code}`, UA.chrome)).text();
  assert.doesNotMatch(chrome, /Open this page in Chrome/);
  assert.match(chrome, /You're in Chrome/);

  const play = await open(`/try/${invite.code}/play`, UA.chrome);
  assert.equal(play.status, 302);
  assert.equal(play.headers.get("location"), "https://play.google.com/apps/testing/com.creatioaura.ignisaura");
  const file = await open(`/try/${invite.code}/file`, UA.samsung);
  assert.equal(file.status, 302);
  assert.equal(file.headers.get("location"), APK_105);
  const after = await inviteOf(invite.code);
  assert.ok(after.play_at);
  assert.ok(after.downloaded_at);
  assert.equal(after.downloads, 1);
});

test("a link for one version gives that version's build", async () => {
  const { invite } = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Old", platforms: ["android-file", "ios"], email: "old@example.com", version: "1.0.4" })).body;
  assert.equal(invite.version, "1.0.4");
  const html = await (await open(`/try/${invite.code}`, UA.chrome)).text();
  assert.match(html, /<h1>Ignis Aura 1\.0\.4<\/h1>/);
  // 1.0.4 has no iPhone build (it was taken out): not ready there.
  assert.match(html, /Not ready yet/);
  assert.equal((await open(`/try/${invite.code}/file`, UA.chrome)).headers.get("location"), APK_104);
  assert.equal((await open(`/try/${invite.code}/testflight`)).status, 404);
});

test("the web: they become a web tester, the web game emails their sign-in link, and their play is counted", async () => {
  const { invite } = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Wren", email: "wren@example.com", platforms: ["web"] })).body;
  const page = await (await open(`/try/${invite.code}`, UA.mac)).text();
  assert.match(page, /In your browser/);
  assert.match(page, /w•••@example\.com/);
  assert.doesNotMatch(page, /wren@example\.com/);
  // Not a tester yet: the web game wouldn't send them a link.
  await internal("/internal/play-link", { email: "wren@example.com", link: `${PLAY}/ignis-aura-web/__login/link?t=before` });
  assert.equal((await outbox()).filter((m) => m.to_addr === "wren@example.com").length, 0);

  const handOff = await open(`/try/${invite.code}/web`, UA.mac, { method: "POST" });
  assert.equal(handOff.status, 200);
  const html = await handOff.text();
  assert.match(html, new RegExp(`action="${PLAY}/ignis-aura-web/__login/email"`));
  assert.match(html, /name="email" value="wren@example\.com"/);
  const testers = await admin("/admin/testers");
  const wren = testers.testers.find((t) => t.email === "wren@example.com");
  assert.deepEqual(wren.platforms, ["Web"]);
  assert.equal(wren.source, "test_link");
  // Now the web game's sign-in email goes, as for any tester.
  await internal("/internal/play-link", { email: "wren@example.com", link: `${PLAY}/ignis-aura-web/__login/link?t=after` });
  assert.equal((await outbox()).filter((m) => m.to_addr === "wren@example.com").length, 1);
  // The web game says they signed in, then came back the next day.
  await internal("/internal/web-seen", { email: "Wren@example.com" });
  await internal("/internal/web-seen", { email: "wren@example.com" });
  const seen = await inviteOf(invite.code);
  assert.ok(seen.web_link_at);
  assert.ok(seen.signed_in_at);
  assert.equal(seen.plays, 2);

  // Turned off: the page has ended, and the tester row it made goes with it.
  const revoked = await asAndrew("/builds/admin/revoke", { project: "ignis", code: invite.code });
  assert.equal(revoked.body.invite.ended, true);
  const gone = await open(`/try/${invite.code}`, UA.mac);
  assert.equal(gone.status, 410);
  assert.match(await gone.text(), /This link has ended\. Ask the person who sent it for a new one\./);
  assert.equal((await open(`/try/${invite.code}/web`, UA.mac, { method: "POST" })).status, 410);
  assert.equal((await admin("/admin/testers")).testers.some((t) => t.email === "wren@example.com"), false);
});

test("someone already in the beta keeps their place when their link is turned off", async () => {
  const { invite } = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Lee", email: "lee@example.com", platforms: ["web"] })).body;
  await admin("/admin/add", { project: "ignis", emails: ["lee@example.com"], platforms: ["iPhone"], send: true });
  await open(`/try/${invite.code}/web`, UA.mac, { method: "POST" });
  assert.deepEqual((await admin("/admin/testers")).testers.find((t) => t.email === "lee@example.com").platforms, ["iPhone", "Web"]);
  await asAndrew("/builds/admin/revoke", { project: "ignis", code: invite.code });
  assert.ok((await admin("/admin/testers")).testers.some((t) => t.email === "lee@example.com"));
});

test("turning off a phone link: the page and its buttons end", async () => {
  const { invite } = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Max", email: "max@example.com", platforms: ["ios", "android-file"] })).body;
  assert.equal((await open(`/try/${invite.code}`, UA.iphone)).status, 200);
  assert.equal((await open(`/try/${invite.code}`, UA.samsung)).status, 200);
  await asAndrew("/builds/admin/revoke", { project: "ignis", code: invite.code });
  for (const path of ["", "/testflight", "/file"]) {
    const response = await open(`/try/${invite.code}${path}`, UA.samsung);
    assert.equal(response.status, 410, path);
    assert.equal(response.headers.get("location"), null);
  }
  assert.ok((await inviteOf(invite.code)).revoked_at);
});

test("emailing someone their link: from the studio, with the link, how long it lasts, and the terms", async () => {
  const { invite } = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Jo", email: "jo@example.com", platforms: ["ios"], days: 30 })).body;
  const sent = await asAndrew("/builds/admin/email", { project: "ignis", code: invite.code });
  assert.equal(sent.status, 200);
  assert.ok(sent.body.invite.emailed_at);
  const mail = (await outbox()).find((m) => m.to_addr === "jo@example.com");
  assert.equal(mail.subject, "Your link to the Ignis Aura 1.0.5 test");
  assert.match(mail.body, /^Hi Jo,/);
  assert.ok(mail.body.includes(invite.link));
  assert.match(mail.body, /This link is just for you\. Please don't pass it on\. It works until \d{1,2} [A-Z][a-z]+ \d{4}\./);
  assert.match(mail.body, /Beta Tester Terms/);
  // No email to send to, or a link that's off: no.
  const fileOnly = (await asAndrew("/builds/admin/invite", { project: "ignis", name: "Kit", platforms: ["android-file"] })).body.invite;
  assert.equal((await asAndrew("/builds/admin/email", { project: "ignis", code: fileOnly.code })).body.error, "no-email");
  await asAndrew("/builds/admin/revoke", { project: "ignis", code: invite.code });
  assert.equal((await asAndrew("/builds/admin/email", { project: "ignis", code: invite.code })).body.error, "ended");
});

test("a link that isn't one: not found", async () => {
  for (const path of ["/try/ABC-DEF", "/try/nonsense", "/try/", "/try/ABC-DEF/file"]) {
    const response = await open(path);
    assert.equal(response.status, 404, path);
  }
  assert.match(await (await open("/try/ABC-DEF")).text(), /We can't find this link/);
});
