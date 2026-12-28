// Android's Lifetime upgrade stops the monthly plan (src/endPlan.ts, roadmap #83). Runs the service locally like
// signup.test.mjs, twice: once with a made-up service-account key and a fake Google on this machine (GOOGLE_TEST_BASE,
// honoured only in test mode), once with no key, as the service is today. The fake Google checks the signed JWT it's
// given, answers the Play API from the purchases below, and keeps every request, so a test can see which calls were
// made and what the cancel asked for. Everything both services print is kept too, to prove no token is ever logged.

import { spawn, execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

const GOOGLE_PORT = 8790;
const GOOGLE = `http://127.0.0.1:${GOOGLE_PORT}`;
const ON = { port: 8791, state: mkdtempSync(join(tmpdir(), "end-plan-on-")) };
const OFF = { port: 8792, state: mkdtempSync(join(tmpdir(), "end-plan-off-")) };
const cwd = new URL("..", import.meta.url);
const APP = "com.creatioaura.effugiumaura";
const IDS = {
  monthly: `${APP}.pro.monthly`,
  lifetime: `${APP}.pro.lifetime`,
  upgrade: `${APP}.pro.lifetime.upgrade`,
};
const ACCESS = "test-access-token-from-google";
const EMAIL = "end-plan@effugium-test.iam.gserviceaccount.com";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = JSON.stringify({
  type: "service_account",
  client_email: EMAIL,
  private_key_id: "test-key-1",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
});

const hex = (text) => createHash("sha256").update(text).digest("hex");

// ---- the purchases the fake Google knows (only under our package), by token ----

/** Every token any test sends: none may ever appear in what the services print. */
const tokens = new Set();
const token = (name) => {
  const made = `${name}-${"x".repeat(40)}-${Math.random().toString(36).slice(2)}`;
  tokens.add(made);
  return made;
};
const lifetimes = new Map();
const plans = new Map();
/** A Lifetime purchase, tied to a plan token as the app does it (its obfuscated account ID). */
function boughtLifetime({ plan, product = IDS.upgrade, state = "PURCHASED", tag = plan === undefined ? undefined : hex(plan) }) {
  const made = token("lifetime");
  lifetimes.set(made, {
    kind: "androidpublisher#productPurchaseV2",
    productLineItem: [{ productId: product, productOfferDetails: { quantity: 1 } }],
    purchaseStateContext: { purchaseState: state },
    orderId: "GPA.0000-0000-0000-00000",
    ...(tag === undefined ? {} : { obfuscatedExternalAccountId: tag }),
    regionCode: "US",
  });
  return made;
}
function monthlyPlan({ state = "SUBSCRIPTION_STATE_ACTIVE", renews = true, product = IDS.monthly } = {}) {
  const made = token("plan");
  plans.set(made, {
    kind: "androidpublisher#subscriptionPurchaseV2",
    regionCode: "US",
    subscriptionState: state,
    lineItems: [{ productId: product, expiryTime: "2027-01-20T00:00:00Z", autoRenewingPlan: { autoRenewEnabled: renews } }],
  });
  return made;
}

/** Every request the fake Google got: { method, path, auth, body }. */
const calls = [];
const cancels = () => calls.filter((c) => c.path.endsWith(":cancel"));
let googleServer;

function fakeGoogle(request, response) {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    try {
      answerAsGoogle(request, response, body);
    } catch (error) {
      // A mistake in the fake must fail the test, not leave the service waiting.
      response.writeHead(500);
      response.end(String(error));
    }
  });
}

function answerAsGoogle(request, response, body) {
  {
    const path = decodeURIComponent(new URL(request.url, GOOGLE).pathname);
    calls.push({ method: request.method, path, auth: request.headers.authorization, body });
    const send = (status, answer) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(answer));
    };
    if (path === "/token" && request.method === "POST") {
      // A real check of the JWT, as Google would: signed by the key, from the account, for the Play API, for here.
      const form = new URLSearchParams(body);
      const [head, claims, signature] = String(form.get("assertion")).split(".");
      const good =
        form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" &&
        verify("sha256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature ?? "", "base64url"));
      const said = good ? JSON.parse(Buffer.from(claims, "base64url").toString()) : {};
      const header = good ? JSON.parse(Buffer.from(head, "base64url").toString()) : {};
      const now = Date.now() / 1000;
      if (
        !good ||
        header.alg !== "RS256" ||
        said.iss !== EMAIL ||
        said.scope !== "https://www.googleapis.com/auth/androidpublisher" ||
        said.aud !== `${GOOGLE}/token` ||
        !(said.exp > now && said.exp - said.iat <= 3600)
      ) {
        return send(400, { error: "invalid_grant" });
      }
      return send(200, { access_token: ACCESS, expires_in: 3599, token_type: "Bearer" });
    }
    if (request.headers.authorization !== `Bearer ${ACCESS}`) return send(401, { error: { code: 401 } });
    const ours = `/androidpublisher/v3/applications/${APP}/purchases/`;
    if (!path.startsWith(ours)) return send(404, { error: { code: 404 } });
    const rest = path.slice(ours.length);
    let match;
    if (request.method === "GET" && (match = rest.match(/^productsv2\/tokens\/([^/]+)$/))) {
      const found = lifetimes.get(match[1]);
      return found ? send(200, found) : send(404, { error: { code: 404, message: `No purchase for ${match[1]}` } });
    }
    if (request.method === "GET" && (match = rest.match(/^subscriptionsv2\/tokens\/([^/:]+)$/))) {
      const found = plans.get(match[1]);
      return found ? send(200, found) : send(404, { error: { code: 404 } });
    }
    if (request.method === "POST" && (match = rest.match(/^subscriptionsv2\/tokens\/([^/:]+):cancel$/))) {
      return plans.has(match[1]) ? send(200, {}) : send(404, { error: { code: 404 } });
    }
    return send(404, { error: { code: 404 } });
  }
}

// ---- the two services ----

/** Everything both services print (their console output comes through wrangler's). */
let printed = "";

const baseVars = {
  MAIL_MODE: "test",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
  PASS_SECRET: "test-pass-secret",
  IP_SALT: "test-salt",
  SMTP_PASSWORD: "unused",
  ADMIN_TOKEN: "test-admin-key",
  OWNER_EMAIL: "studio@example.com",
  LINKS_VIA_SITE: "0",
  GOOGLE_TEST_BASE: GOOGLE,
};

async function start(service, vars) {
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "creatio-aura-beta", "--local", "--persist-to", service.state], {
    cwd,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    stdio: "ignore",
  });
  const base = `http://127.0.0.1:${service.port}`;
  const args = ["wrangler", "dev", "--port", String(service.port), "--ip", "127.0.0.1", "--persist-to", service.state];
  for (const [key, value] of Object.entries({ ...baseVars, SERVICE_URL: base, ...vars })) args.push("--var", `${key}:${value}`);
  service.base = base;
  service.process = spawn("npx", args, {
    cwd,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  service.process.stdout.on("data", (chunk) => (printed += chunk));
  service.process.stderr.on("data", (chunk) => (printed += chunk));
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      await fetch(`${base}/__outbox`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error("The service didn't start");
}

before(async () => {
  googleServer = createServer(fakeGoogle);
  await new Promise((resolve) => googleServer.listen(GOOGLE_PORT, "127.0.0.1", resolve));
  // With the key: room for every test's tries. Without it: the real limit, 10 an hour.
  await Promise.all([start(ON, { PLAY_ORDERS_KEY: KEY, END_PLAN_LIMIT: "100" }), start(OFF, {})]);
});

after(() => {
  for (const service of [ON, OFF]) {
    try {
      process.kill(-service.process.pid, "SIGTERM");
    } catch {
      service.process?.kill();
    }
    rmSync(service.state, { recursive: true, force: true });
  }
  googleServer?.close();
});

/** As the app sends it: no Origin. */
const ask = (service, body, headers = {}) =>
  fetch(`${service.base}/effugium/end-plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
const answer = async (response) => ({ status: response.status, ...(await response.json()) });

// ---- the tests ----

test("with its key, it says on; without it, off", async () => {
  assert.deepEqual(await (await fetch(`${ON.base}/effugium/end-plan`)).json(), { on: true });
  assert.deepEqual(await (await fetch(`${OFF.base}/effugium/end-plan`)).json(), { on: false });
});

test("without the key, a real pair is refused and Google is never asked", async () => {
  const plan = monthlyPlan();
  const lifetime = boughtLifetime({ plan });
  const before = calls.length;
  const said = await answer(await ask(OFF, { plan, lifetime, product: IDS.upgrade }));
  assert.equal(said.status, 503);
  assert.equal(said.ok, false);
  assert.equal(said.error, "off");
  assert.equal(calls.length, before);
});

test("a Lifetime bought for this plan stops the plan's renewals, and only them", async () => {
  const plan = monthlyPlan();
  const lifetime = boughtLifetime({ plan });
  const said = await answer(await ask(ON, { plan, lifetime, product: IDS.upgrade }));
  assert.deepEqual(said, { status: 200, ok: true });
  const stopped = cancels();
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].path, `/androidpublisher/v3/applications/${APP}/purchases/subscriptionsv2/tokens/${plan}:cancel`);
  assert.equal(stopped[0].auth, `Bearer ${ACCESS}`);
  // Exactly the kind the person can undo in Google Play, never DEVELOPER_REQUESTED_STOP_PAYMENTS.
  assert.deepEqual(JSON.parse(stopped[0].body), { cancellationContext: { cancellationType: "USER_REQUESTED_STOP_RENEWALS" } });
  // It looked at both purchases first, under our package.
  const looked = calls.filter((c) => c.method === "GET").map((c) => c.path);
  assert.ok(looked.includes(`/androidpublisher/v3/applications/${APP}/purchases/productsv2/tokens/${lifetime}`));
  assert.ok(looked.includes(`/androidpublisher/v3/applications/${APP}/purchases/subscriptionsv2/tokens/${plan}`));
});

test("plain Lifetime bought while a plan renews (a free week too) stops it the same way", async () => {
  const plan = monthlyPlan();
  const lifetime = boughtLifetime({ plan, product: IDS.lifetime });
  const before = cancels().length;
  assert.deepEqual(await answer(await ask(ON, { plan, lifetime, product: IDS.lifetime })), { status: 200, ok: true });
  assert.equal(cancels().length, before + 1);
});

test("a Lifetime tied to another plan, or to none, is refused and nothing is stopped", async () => {
  const plan = monthlyPlan();
  const someoneElse = monthlyPlan();
  const before = cancels().length;
  const tiedElsewhere = boughtLifetime({ plan: someoneElse });
  const wrong = await answer(await ask(ON, { plan, lifetime: tiedElsewhere, product: IDS.upgrade }));
  assert.equal(wrong.status, 403);
  assert.equal(wrong.error, "not-a-pair");
  const untied = boughtLifetime({ plan: undefined });
  const none = await answer(await ask(ON, { plan, lifetime: untied, product: IDS.upgrade }));
  assert.equal(none.status, 403);
  assert.equal(none.error, "not-a-pair");
  // The tag is the plan's token hashed, never the token itself.
  const raw = boughtLifetime({ plan, tag: plan });
  assert.equal((await answer(await ask(ON, { plan, lifetime: raw, product: IDS.upgrade }))).error, "not-a-pair");
  assert.equal(cancels().length, before);
});

test("a Lifetime that isn't paid, is another product, or isn't our app's is refused", async () => {
  const plan = monthlyPlan();
  const before = cancels().length;
  for (const state of ["PENDING", "CANCELLED", "PURCHASE_STATE_UNSPECIFIED"]) {
    const lifetime = boughtLifetime({ plan, state });
    const said = await answer(await ask(ON, { plan, lifetime, product: IDS.upgrade }));
    assert.equal(said.status, 403, state);
    assert.equal(said.error, "lifetime-not-bought", state);
  }
  // Bought, but the other Lifetime than the app says, or something else entirely.
  const plainOne = boughtLifetime({ plan, product: IDS.lifetime });
  assert.equal((await answer(await ask(ON, { plan, lifetime: plainOne, product: IDS.upgrade }))).error, "lifetime-not-this");
  const otherThing = boughtLifetime({ plan, product: "com.example.otherapp.coins" });
  assert.equal((await answer(await ask(ON, { plan, lifetime: otherThing, product: IDS.upgrade }))).error, "lifetime-not-this");
  // Another app's token: Google finds nothing under our package.
  const elsewhere = await answer(await ask(ON, { plan, lifetime: token("another-app"), product: IDS.upgrade }));
  assert.equal(elsewhere.status, 403);
  assert.equal(elsewhere.error, "lifetime-not-found");
  assert.equal(cancels().length, before);
});

test("a plan that isn't ours, or isn't found, is refused", async () => {
  const before = cancels().length;
  const notOurs = monthlyPlan({ product: "com.example.otherapp.monthly" });
  assert.equal((await answer(await ask(ON, { plan: notOurs, lifetime: boughtLifetime({ plan: notOurs }), product: IDS.upgrade }))).error, "plan-not-ours");
  const gone = token("plan-unknown");
  assert.equal((await answer(await ask(ON, { plan: gone, lifetime: boughtLifetime({ plan: gone }), product: IDS.upgrade }))).error, "plan-not-found");
  const pending = monthlyPlan({ state: "SUBSCRIPTION_STATE_PENDING" });
  assert.equal((await answer(await ask(ON, { plan: pending, lifetime: boughtLifetime({ plan: pending }), product: IDS.upgrade }))).error, "plan-not-on");
  assert.equal(cancels().length, before);
});

test("a plan already off answers already, and isn't cancelled again", async () => {
  const before = cancels().length;
  for (const [state, renews] of [
    ["SUBSCRIPTION_STATE_CANCELED", false],
    ["SUBSCRIPTION_STATE_EXPIRED", false],
    ["SUBSCRIPTION_STATE_ACTIVE", false],
  ]) {
    const plan = monthlyPlan({ state, renews });
    const said = await answer(await ask(ON, { plan, lifetime: boughtLifetime({ plan }), product: IDS.upgrade }));
    assert.deepEqual(said, { status: 200, ok: true, already: true }, state);
  }
  assert.equal(cancels().length, before);
});

test("a plan in its grace period or on hold still renews, so it's stopped", async () => {
  for (const state of ["SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_ON_HOLD"]) {
    const before = cancels().length;
    const plan = monthlyPlan({ state });
    assert.deepEqual(await answer(await ask(ON, { plan, lifetime: boughtLifetime({ plan }), product: IDS.upgrade })), { status: 200, ok: true }, state);
    assert.equal(cancels().length, before + 1, state);
  }
});

test("anything not shaped like the app's request is refused before Google is asked", async () => {
  const plan = monthlyPlan();
  const lifetime = boughtLifetime({ plan });
  const before = calls.length;
  for (const body of [
    { plan, lifetime },
    { plan, lifetime, product: IDS.monthly },
    { plan, lifetime, product: "com.example.otherapp.lifetime" },
    { plan: "", lifetime, product: IDS.upgrade },
    { plan: 42, lifetime, product: IDS.upgrade },
    { plan: "p".repeat(1000), lifetime, product: IDS.upgrade },
    { plan, lifetime: plan, product: IDS.upgrade },
    "not json",
  ]) {
    const said = await answer(await ask(ON, body));
    assert.equal(said.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(said.error, "bad-request");
  }
  assert.equal(calls.length, before);
});

test("a browser (any Origin) is turned away, even from our own site", async () => {
  const plan = monthlyPlan();
  const lifetime = boughtLifetime({ plan });
  const before = calls.length;
  const fromSite = await ask(ON, { plan, lifetime, product: IDS.upgrade }, { Origin: "https://creatio-aura.com" });
  assert.equal(fromSite.status, 403);
  assert.equal((await fromSite.json()).error, "origin");
  assert.equal((await fetch(`${ON.base}/effugium/end-plan`, { headers: { Origin: "https://example.com" } })).status, 403);
  assert.equal(calls.length, before);
});

test("it asks Google for an access token once and keeps it", async () => {
  assert.equal(calls.filter((c) => c.path === "/token").length, 1);
});

test("no purchase token is ever printed, while its refusals are", async () => {
  // Give the last lines a moment to come through wrangler.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  // The spy hears the service: its refusals say which check, and nothing more.
  assert.match(printed, /end-plan: refused \(not-a-pair\)/);
  assert.match(printed, /end-plan: refused \(lifetime-not-found\)/);
  for (const made of tokens) assert.ok(!printed.includes(made), "a purchase token was printed");
  assert.ok(!printed.includes(ACCESS), "Google's access token was printed");
  assert.ok(!printed.includes("PRIVATE KEY"), "the key was printed");
});

// Last: it uses up this machine's tries on the service with no key, which keeps the real limit.
test("the 11th try in an hour from one connection gets 429", async () => {
  const body = { plan: token("flood-plan"), lifetime: token("flood-lifetime"), product: IDS.upgrade };
  const seen = [];
  for (let i = 0; i < 11; i++) seen.push((await ask(OFF, body)).status);
  // The first test here used one try already.
  assert.deepEqual(seen.slice(0, 9), Array(9).fill(503));
  assert.equal(seen[9], 429);
  assert.equal(seen[10], 429);
});
