// A beta that lets testers in by itself (AUTO_APPROVE, Andrew 2026-12-03): confirming the email is enough.
// The "You're in" email goes straight out, the studio hears they joined, and nobody waits for an OK.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

const PORT = 8795;
const BASE = `http://127.0.0.1:${PORT}`;
const SITE = "https://creatio-aura.com";
const cwd = new URL("..", import.meta.url);
const state = mkdtempSync(join(tmpdir(), "beta-auto-"));
let server;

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
  FEEDBACK_EMAIL: "feedback@example.com",
  SIGNUP_LIMIT: "40",
  MAIL_PER_HOUR: "1000",
  LINKS_VIA_SITE: "0",
  AUTO_APPROVE: "effugium",
};

before(async () => {
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "creatio-aura-beta", "--local", "--persist-to", state], {
    cwd,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    stdio: "ignore",
  });
  const args = ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", state];
  for (const [key, value] of Object.entries(vars)) args.push("--var", `${key}:${value}`);
  server = spawn("npx", args, { cwd, env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "pipe"], detached: true });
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

const post = (path, body) =>
  fetch(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: SITE }, body: JSON.stringify(body) });
const outbox = async () => (await fetch(`${BASE}/__outbox`)).json();
const signUp = (email, platforms, project) =>
  post("/signup", { email, platforms, consent: true, turnstile: "XXXX.DUMMY.TOKEN.XXXX", website: "", ...(project ? { project } : {}) });
async function confirm(email) {
  const mail = (await outbox()).find((e) => e.to_addr === email);
  return fetch(mail.body.match(/(http\S+\/confirm\?t=\S+)/)[1], { redirect: "manual" });
}

test("an Effugium Aura tester is let in as soon as they confirm, on iPhone or Android", async () => {
  for (const [email, platforms] of [["ios@example.com", ["iPhone"]], ["droid@example.com", ["Android"]]]) {
    assert.equal((await signUp(email, platforms, "effugium")).status, 200);
    const confirmed = await confirm(email);
    assert.match(confirmed.headers.get("location") ?? "", /\/beta\/joined\/$/);
    const mails = await outbox();
    assert.ok(mails.some((e) => e.to_addr === email && e.subject === "You're in the Effugium Aura beta"), `welcome for ${email}`);
    // Effugium Aura's beta is over, so its sign-ups no longer email the studio (OWNER_EMAILS_FOR, 2026-12-14).
    assert.ok(!mails.some((e) => e.to_addr === "studio@example.com" && e.subject.includes(`: ${email} joined`)), `no studio note for ${email}`);
    assert.ok(!mails.some((e) => e.to_addr === "studio@example.com" && e.subject.includes(`: ${email} wants in`)));
  }
  // Android's welcome carries the Google Play steps.
  const droid = (await outbox()).find((e) => e.to_addr === "droid@example.com" && e.subject === "You're in the Effugium Aura beta");
  assert.match(droid.body, /OPEN EVERY LINK BELOW IN CHROME/);
});

test("the morning report doesn't go when only Effugium Aura has news", async () => {
  const morning = await (await fetch(`${BASE}/admin/report`, { method: "POST", headers: { Authorization: "Bearer test-admin-key", "Content-Type": "application/json" }, body: JSON.stringify({ send: true, morning: true }) })).json();
  assert.equal(morning.sent, false);
  assert.ok(morning.skipped);
  assert.ok(!(await outbox()).some((e) => e.to_addr === "studio@example.com" && e.subject.startsWith("Creatio Aura betas")));
});

test("a beta not on the list still waits for Andrew's OK", async () => {
  await signUp("waiting@example.com", ["Android"]);
  const confirmed = await confirm("waiting@example.com");
  assert.match(confirmed.headers.get("location") ?? "", /\/beta\/confirmed\/$/);
  const mails = await outbox();
  assert.ok(mails.some((e) => e.to_addr === "studio@example.com" && e.subject.includes(": waiting@example.com wants in")));
  assert.ok(!mails.some((e) => e.to_addr === "waiting@example.com" && e.subject.startsWith("You're in")));
});

test("the morning report goes when an Ignis Aura sign-up waits for Andrew's OK", async () => {
  const morning = await (await fetch(`${BASE}/admin/report`, { method: "POST", headers: { Authorization: "Bearer test-admin-key", "Content-Type": "application/json" }, body: JSON.stringify({ send: true, morning: true }) })).json();
  assert.equal(morning.sent, true);
  assert.ok((await outbox()).some((e) => e.to_addr === "studio@example.com" && e.subject.startsWith("Creatio Aura betas")));
});
