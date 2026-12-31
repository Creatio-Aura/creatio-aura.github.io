// Store badge taps (src/badges.ts; Andrew, 2026-12-31: "yes we need to start tracking badge clicks"): a page on our
// site sends which page, which store and badge or link; the service adds 1 to that day's count and keeps nothing else.
// Runs the service locally (wrangler dev, a throwaway database), as test/signup.test.mjs does.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { isCrawler, tapOf } from "../src/badges.ts";

const PORT = 8789;
const BASE = `http://127.0.0.1:${PORT}`;
const SITE = "https://creatio-aura.com";
const cwd = new URL("..", import.meta.url);
const state = mkdtempSync(join(tmpdir(), "badge-taps-"));
const ENV = { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" };
let server;

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  linkedinApp: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.30",
  facebookApp: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0]",
  googlebot: "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  headless: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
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
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "creatio-aura-beta", "--local", "--persist-to", state], { cwd, env: ENV, stdio: "ignore" });
  const args = ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", state];
  for (const [key, value] of Object.entries(vars)) args.push("--var", `${key}:${value}`);
  server = spawn("npx", args, { cwd, env: ENV, stdio: ["ignore", "pipe", "pipe"], detached: true });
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

/** A tap as the site's script sends it: navigator.sendBeacon with a text body (no preflight), from our origin. */
const tap = (body, { origin = SITE, ua = UA.iphone } = {}) =>
  fetch(`${BASE}/badge`, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8", ...(origin ? { Origin: origin } : {}), "User-Agent": ua },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const rows = () =>
  JSON.parse(
    execFileSync(
      "npx",
      ["wrangler", "d1", "execute", "creatio-aura-beta", "--local", "--persist-to", state, "--json", "--command", "SELECT * FROM badge_taps ORDER BY page, store, spot"],
      { cwd, env: ENV, stdio: ["ignore", "pipe", "ignore"] },
    ).toString(),
  )[0].results;

test("tapOf: only our pages, our two stores, and badge or link", () => {
  const now = new Date("2026-12-31T06:30:00Z"); // 11:30 pm on 30 Dec in Colorado
  assert.deepEqual(tapOf({ c: "web_effugium", s: "appstore", p: "badge" }, now), { day: "2026-12-30", page: "web_effugium", store: "appstore", spot: "badge" });
  assert.equal(tapOf({ c: "web_j_seamless_audio_loop", s: "play" }, now).spot, "link", "no spot: a link");
  assert.equal(tapOf({ c: "web_home", s: "play", p: "banner" }, now).spot, "link", "an unknown spot: a link");
  assert.equal(tapOf({ c: "effugium", s: "play" }, now), null, "not one of our campaign names");
  assert.equal(tapOf({ c: "web_<script>", s: "play" }, now), null);
  assert.equal(tapOf({ c: "web_home", s: "steam" }, now), null, "not one of our stores");
  assert.equal(tapOf({ s: "play" }, now), null);
});

test("isCrawler: crawlers out, in-app browsers in", () => {
  assert.equal(isCrawler(UA.iphone), false);
  assert.equal(isCrawler(UA.linkedinApp), false, "LinkedIn's in-app browser is a person");
  assert.equal(isCrawler(UA.facebookApp), false, "Facebook's in-app browser is a person");
  assert.equal(isCrawler(UA.googlebot), true);
  assert.equal(isCrawler(UA.headless), true);
  assert.equal(isCrawler(null), true);
});

test("a tap from our site adds 1 to that day's count, and nothing about who tapped is kept", async () => {
  for (let i = 0; i < 3; i++) assert.equal((await tap({ c: "web_effugium", s: "appstore", p: "badge" })).status, 204);
  assert.equal((await tap({ c: "web_effugium", s: "play", p: "badge" })).status, 204);
  assert.equal((await tap({ c: "web_j_offline_sleep_sounds", s: "appstore", p: "link" }, { ua: UA.linkedinApp })).status, 204);
  const got = rows();
  const of = (page, store, spot) => got.find((r) => r.page === page && r.store === store && r.spot === spot);
  assert.equal(of("web_effugium", "appstore", "badge").taps, 3);
  assert.equal(of("web_effugium", "play", "badge").taps, 1);
  assert.equal(of("web_j_offline_sleep_sounds", "appstore", "link").taps, 1);
  assert.deepEqual(Object.keys(got[0]).sort(), ["day", "page", "spot", "store", "taps"], "only the count's own columns");
  assert.match(got[0].day, /^\d{4}-\d\d-\d\d$/);
});

test("not counted: other sites, crawlers, and anything that isn't a tap", async () => {
  const before = rows().reduce((a, r) => a + r.taps, 0);
  assert.equal((await tap({ c: "web_home", s: "play" }, { origin: "https://example.com" })).status, 403);
  assert.equal((await tap({ c: "web_home", s: "play" }, { origin: null })).status, 403);
  assert.equal((await tap({ c: "web_home", s: "play" }, { ua: UA.googlebot })).status, 204, "a crawler is answered but not counted");
  assert.equal((await tap({ c: "web_home", s: "play" }, { ua: UA.headless })).status, 204);
  assert.equal((await tap({ c: "home", s: "play" })).status, 400);
  assert.equal((await tap({ c: "web_home", s: "itch" })).status, 400);
  assert.equal((await tap("not json")).status, 400);
  assert.equal(rows().reduce((a, r) => a + r.taps, 0), before);
});
