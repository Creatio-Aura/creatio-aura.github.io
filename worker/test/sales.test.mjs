// Sale notes (src/sales.ts): Apple's signed notices and Google Play's Pub/Sub pushes become one email each to the
// studio. Runs the service locally like signup.test.mjs. Apple's notices are signed here with a made-up chain
// (openssl: a root, a middle certificate and a signing one, with Apple's marks), which the service trusts only in
// test mode (APPLE_TEST_ROOT); Apple's real root and its real G6 middle certificate are checked directly as well.

import { execFileSync, spawn } from "node:child_process";
import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

const PORT = 8793;
const BASE = `http://127.0.0.1:${PORT}`;
const cwd = new URL("..", import.meta.url);
const state = mkdtempSync(join(tmpdir(), "sales-test-"));
const certs = mkdtempSync(join(tmpdir(), "sales-certs-"));
const TOKEN = "test-push-token";
const APP = "com.creatioaura.effugiumaura";
const IDS = {
  monthly: `${APP}.pro.monthly`,
  lifetime: `${APP}.pro.lifetime`,
  upgrade: `${APP}.pro.lifetime.upgrade`,
};
// Apple's real Worldwide Developer Relations G6 certificate (https://www.apple.com/certificateauthority/AppleWWDRCAG6.cer).
const APPLE_G6 = "MIIDFjCCApygAwIBAgIUIsGhRwp0c2nvU4YSycafPTjzbNcwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMjEwMzE3MjAzNzEwWhcNMzYwMzE5MDAwMDAwWjB1MUQwQgYDVQQDDDtBcHBsZSBXb3JsZHdpZGUgRGV2ZWxvcGVyIFJlbGF0aW9ucyBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTELMAkGA1UECwwCRzYxEzARBgNVBAoMCkFwcGxlIEluYy4xCzAJBgNVBAYTAlVTMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEbsQKC94PrlWmZXnXgtxzdVJL8T0SGYngDRGpngn3N6PT8JMEb7FDi4bBmPhCnZ3/sq6PF/cGcKXWsL5vOteRhyJ45x3ASP7cOB+aao90fcpxSv/EZFbniAbNgZGhIhpIo4H6MIH3MBIGA1UdEwEB/wQIMAYBAf8CAQAwHwYDVR0jBBgwFoAUu7DeoVgziJqkipnevr3rr9rLJKswRgYIKwYBBQUHAQEEOjA4MDYGCCsGAQUFBzABhipodHRwOi8vb2NzcC5hcHBsZS5jb20vb2NzcDAzLWFwcGxlcm9vdGNhZzMwNwYDVR0fBDAwLjAsoCqgKIYmaHR0cDovL2NybC5hcHBsZS5jb20vYXBwbGVyb290Y2FnMy5jcmwwHQYDVR0OBBYEFD8vlCNR01DJmig97bB85c+lkGKZMA4GA1UdDwEB/wQEAwIBBjAQBgoqhkiG92NkBgIBBAIFADAKBggqhkjOPQQDAwNoADBlAjBAXhSq5IyKogMCPtw490BaB677CaEGJXufQB/EqZGd6CSjiCtOnuMTbXVXmxxcxfkCMQDTSPxarZXvNrkxU3TkUMI33yzvFVVRT4wxWJC994OsdcZ4+RGNsYDyR5gmdr0nDGg=";

// ---- a made-up chain shaped like Apple's: P-384 root and middle, P-256 signing certificate, Apple's marks ----

const openssl = (...args) => execFileSync("openssl", args, { cwd: certs, stdio: ["ignore", "pipe", "pipe"] });
const der = (pem) => readFileSync(join(certs, pem), "utf8").replace(/-----[^-]+-----|\s/g, "");
function chain(name) {
  writeFileSync(
    join(certs, "ext.cnf"),
    [
      "[req]", "distinguished_name = dn", "prompt = no", "[dn]", "CN = x",
      "[root]", "basicConstraints = critical, CA:true", "keyUsage = critical, keyCertSign, cRLSign",
      "[middle]", "basicConstraints = critical, CA:true, pathlen:0", "keyUsage = critical, keyCertSign, cRLSign", "1.2.840.113635.100.6.2.1 = ASN1:NULL",
      "[leaf]", "basicConstraints = critical, CA:false", "keyUsage = critical, digitalSignature", "1.2.840.113635.100.6.11.1 = ASN1:NULL",
    ].join("\n"),
  );
  for (const [file, curve] of [[`${name}-root`, "secp384r1"], [`${name}-middle`, "secp384r1"], [`${name}-leaf`, "prime256v1"]]) {
    openssl("ecparam", "-name", curve, "-genkey", "-noout", "-out", `${file}.key`);
  }
  openssl("req", "-x509", "-new", "-key", `${name}-root.key`, "-sha384", "-days", "30", "-config", "ext.cnf", "-extensions", "root", "-subj", `/CN=${name} root`, "-out", `${name}-root.pem`);
  for (const [cert, issuer, ext] of [["middle", "root", "middle"], ["leaf", "middle", "leaf"]]) {
    openssl("req", "-new", "-key", `${name}-${cert}.key`, "-config", "ext.cnf", "-subj", `/CN=${name} ${cert}`, "-out", `${name}-${cert}.csr`);
    openssl("x509", "-req", "-in", `${name}-${cert}.csr`, "-CA", `${name}-${issuer}.pem`, "-CAkey", `${name}-${issuer}.key`, "-set_serial", "7", "-sha384", "-days", "30", "-extfile", "ext.cnf", "-extensions", ext, "-out", `${name}-${cert}.pem`);
  }
  return {
    x5c: [der(`${name}-leaf.pem`), der(`${name}-middle.pem`), der(`${name}-root.pem`)],
    key: createPrivateKey(readFileSync(join(certs, `${name}-leaf.key`))),
  };
}

const b64url = (data) => Buffer.from(data).toString("base64url");
function jws(payload, signer) {
  const head = b64url(JSON.stringify({ alg: "ES256", x5c: signer.x5c }));
  const body = b64url(JSON.stringify(payload));
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key: signer.key, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64url(signature)}`;
}

let ours, theirs, server;

before(async () => {
  ours = chain("ours");
  theirs = chain("theirs");
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "creatio-aura-beta", "--local", "--persist-to", state], {
    cwd,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    stdio: "ignore",
  });
  const vars = {
    MAIL_MODE: "test",
    TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
    PASS_SECRET: "test-pass-secret",
    IP_SALT: "test-salt",
    SMTP_PASSWORD: "unused",
    SERVICE_URL: BASE,
    ADMIN_TOKEN: "test-admin-key",
    OWNER_EMAIL: "studio@example.com",
    MAIL_PER_HOUR: "1000",
    LINKS_VIA_SITE: "0",
    GOOGLE_PUSH_TOKEN: TOKEN,
    APPLE_TEST_ROOT: ours.x5c[2],
  };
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
  rmSync(certs, { recursive: true, force: true });
});

/** The studio's sale emails, newest first. */
const studioMail = async () => (await (await fetch(`${BASE}/__outbox`)).json()).filter((e) => e.to_addr === "studio@example.com");

/** An App Store Server Notification V2, as Apple sends it. */
function appleBody({ type, subtype, environment = "Production", bundleId = APP, transaction, renewal, signer = ours, uuid = randomUUID() }) {
  const data = { bundleId, environment, appAppleId: 6831839400 };
  if (transaction) data.signedTransactionInfo = jws(transaction, signer);
  if (renewal) data.signedRenewalInfo = jws(renewal, signer);
  const notice = { notificationType: type, ...(subtype ? { subtype } : {}), notificationUUID: uuid, data, version: "2.0", signedDate: Date.now() };
  return { signedPayload: jws(notice, signer) };
}
const toApple = (body) =>
  fetch(`${BASE}/notify/apple`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const purchase = (productId, price, extra = {}) => ({
  productId,
  price,
  currency: "USD",
  storefront: "USA",
  purchaseDate: Date.UTC(2026, 11, 9, 2, 30),
  inAppOwnershipType: "PURCHASED",
  transactionId: "2000000999999999",
  originalTransactionId: "2000000999999999",
  ...extra,
});

/** A Pub/Sub push of a Google Play real-time developer notification. */
function googleBody(notification, messageId = randomUUID()) {
  const data = { version: "1.0", packageName: APP, eventTimeMillis: String(Date.UTC(2026, 11, 9, 3, 0)), ...notification };
  return {
    message: { data: Buffer.from(JSON.stringify(data)).toString("base64"), messageId, publishTime: new Date().toISOString() },
    subscription: "projects/creatio-aura-play/subscriptions/play-sales-push",
  };
}
const toGoogle = (body, token = TOKEN) =>
  fetch(`${BASE}/notify/google?token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

test("Apple's real root signed its real G6 middle certificate, and a chain that isn't Apple's is refused", async () => {
  const jwsCode = await import("../src/apple-jws.ts");
  const root = jwsCode.certificate(Buffer.from(jwsCode.APPLE_ROOT_CA_G3, "base64"));
  const g6 = jwsCode.certificate(Buffer.from(APPLE_G6, "base64"));
  assert.equal(await jwsCode.signedBy(g6, root), true);
  assert.ok(g6.marks.includes("1.2.840.113635.100.6.2.1"));
  // A signing certificate with Apple's mark that G6 never signed.
  await assert.rejects(jwsCode.appleKey([ours.x5c[0], APPLE_G6]), /didn't sign the signing certificate/);
  // Our made-up chain is refused against Apple's real root (what production uses).
  await assert.rejects(jwsCode.appleKey(ours.x5c), /doesn't end at Apple's root/);
  await assert.rejects(jwsCode.appleKey(ours.x5c.slice(0, 2)), /Apple's root didn't sign the middle certificate/);
});

test("an App Store Lifetime sale: one email with the plan, price, country and real money; sent twice, still one", async () => {
  const body = appleBody({ type: "ONE_TIME_CHARGE", transaction: purchase(IDS.lifetime, 29990) });
  assert.equal((await toApple(body)).status, 200);
  assert.equal((await toApple(body)).status, 200); // Apple sends again when unsure: no second email
  const mails = (await studioMail()).filter((m) => m.subject.includes("Lifetime"));
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, "Effugium Aura sale: Lifetime, $29.99, App Store");
  for (const line of ["Effugium Aura: a sale on the App Store.", "What: Lifetime", "Price: $29.99", "Store country: USA", "Store: App Store", "Real or test: Real money."]) {
    assert.ok(mails[0].body.includes(line), line);
  }
  assert.ok(/When: Tue, Dec 8, 2026, 7:30\s?PM MST/.test(mails[0].body), "When is in Colorado time");
  // Nothing about the buyer goes in the email.
  assert.ok(!mails[0].body.includes("2000000999999999"));
});

test("App Store: a sandbox subscription, a renewal, a refund, the upgrade, and Apple's test", async () => {
  await toApple(appleBody({ type: "SUBSCRIBED", subtype: "INITIAL_BUY", environment: "Sandbox", transaction: purchase(IDS.monthly, 7990) }));
  await toApple(appleBody({ type: "DID_RENEW", subtype: "BILLING_RECOVERY", transaction: purchase(IDS.monthly, 7990, { storefront: "GBR", currency: "GBP", price: 6990 }) }));
  await toApple(appleBody({ type: "REFUND", transaction: purchase(IDS.lifetime, 29990, { revocationDate: Date.UTC(2026, 11, 10) }) }));
  await toApple(appleBody({ type: "ONE_TIME_CHARGE", transaction: purchase(IDS.upgrade, 21990) }));
  await toApple(appleBody({ type: "TEST" }));
  const subjects = (await studioMail()).map((m) => m.subject);
  for (const subject of [
    "[Sandbox] Effugium Aura sale: Monthly plan, $7.99, App Store",
    "Effugium Aura renewal: Monthly plan, £6.99, App Store",
    "Effugium Aura refund: Lifetime, $29.99, App Store",
    "Effugium Aura sale: Lifetime (upgrade from monthly), $21.99, App Store",
    "[Test] Effugium Aura sales notices work: App Store",
  ]) {
    assert.ok(subjects.includes(subject), subject);
  }
  const sandbox = (await studioMail()).find((m) => m.subject.startsWith("[Sandbox]"));
  assert.ok(sandbox.body.includes("A test purchase in Apple's sandbox"));
  const renewal = (await studioMail()).find((m) => m.subject.includes("renewal"));
  assert.ok(renewal.body.includes("Note: After a payment that had failed"));
});

test("App Store: notices that aren't Apple's are refused, with one warning a day; other apps, families and other kinds are let be", async () => {
  const before = (await studioMail()).length;
  // Signed by a chain that doesn't end at the trusted root.
  assert.equal((await toApple(appleBody({ type: "ONE_TIME_CHARGE", transaction: purchase(IDS.lifetime, 29990), signer: theirs }))).status, 401);
  // Our chain, but the notice changed after signing.
  const body = appleBody({ type: "ONE_TIME_CHARGE", transaction: purchase(IDS.lifetime, 29990) });
  const [head, , signature] = body.signedPayload.split(".");
  const forged = b64url(JSON.stringify({ notificationType: "ONE_TIME_CHARGE", notificationUUID: randomUUID(), data: { bundleId: APP, environment: "Production" } }));
  assert.equal((await toApple({ signedPayload: `${head}.${forged}.${signature}` })).status, 401);
  assert.equal((await toApple({ signedPayload: "not.a.notice" })).status, 401);
  assert.equal((await toApple({})).status, 401);
  // Let be: another app, a family member's copy, a kind we don't email about.
  assert.equal((await toApple(appleBody({ type: "ONE_TIME_CHARGE", bundleId: "com.example.other", transaction: purchase("x", 990) }))).status, 200);
  assert.equal((await toApple(appleBody({ type: "SUBSCRIBED", transaction: purchase(IDS.monthly, 7990, { inAppOwnershipType: "FAMILY_SHARED" }) }))).status, 200);
  assert.equal((await toApple(appleBody({ type: "DID_CHANGE_RENEWAL_STATUS", subtype: "AUTO_RENEW_DISABLED", transaction: purchase(IDS.monthly, 7990) }))).status, 200);
  const added = (await studioMail()).slice(0, (await studioMail()).length - before);
  assert.deepEqual(added.map((m) => m.subject), ["Sales notices: one didn't check out"]);
});

test("Google Play: only with the key; a Lifetime sale, a new subscription, a renewal, a refund and Google's test; sent twice, still one", async () => {
  const before = (await studioMail()).length;
  const sale = googleBody({ oneTimeProductNotification: { version: "1.0", notificationType: 1, purchaseToken: "secret-token", sku: IDS.lifetime } });
  assert.equal((await toGoogle(sale, "wrong")).status, 403);
  assert.equal((await toGoogle(sale, "")).status, 403);
  assert.equal((await toGoogle(sale)).status, 200);
  assert.equal((await toGoogle(sale)).status, 200); // Pub/Sub sends again when unsure: no second email
  await toGoogle(googleBody({ subscriptionNotification: { version: "1.0", notificationType: 4, purchaseToken: "t", subscriptionId: IDS.monthly } }));
  await toGoogle(googleBody({ subscriptionNotification: { version: "1.0", notificationType: 2, purchaseToken: "t", subscriptionId: IDS.monthly } }));
  await toGoogle(googleBody({ subscriptionNotification: { version: "1.0", notificationType: 3, purchaseToken: "t", subscriptionId: IDS.monthly } })); // cancelled: no email
  await toGoogle(googleBody({ oneTimeProductNotification: { version: "1.0", notificationType: 2, purchaseToken: "t", sku: IDS.lifetime } })); // pending, cancelled: no email
  await toGoogle(googleBody({ voidedPurchaseNotification: { purchaseToken: "t", orderId: "GPA.1234", productType: 2, refundType: 1 } }));
  await toGoogle(googleBody({ testNotification: { version: "1.0" } }));
  assert.equal((await toGoogle({ message: { data: "not json", messageId: "m1" } })).status, 200); // unreadable: not sent again
  const added = (await studioMail()).slice(0, (await studioMail()).length - before).map((m) => m.subject).reverse();
  assert.deepEqual(added, [
    "Effugium Aura sale: Lifetime, Google Play",
    "Effugium Aura new subscription: Monthly plan, Google Play",
    "Effugium Aura renewal: Monthly plan, Google Play",
    "Effugium Aura refund: Lifetime, Google Play",
    "[Test] Effugium Aura sales notices work: Google Play",
  ]);
  const lifetime = (await studioMail()).find((m) => m.subject === "Effugium Aura sale: Lifetime, Google Play");
  assert.ok(lifetime.body.includes("Google doesn't say"));
  assert.ok(!lifetime.body.includes("secret-token") && !lifetime.body.includes("GPA.1234"));
});

// ---- the free week (Pro Monthly's first week free, from 2.0.0): never a sale (card t20-free-week-counts) ----

const kept = (id) =>
  JSON.parse(
    execFileSync(
      "npx",
      ["wrangler", "d1", "execute", "creatio-aura-beta", "--local", "--persist-to", state, "--json", "--command", `SELECT kind, price_milli FROM store_notices WHERE id = 'apple:${id}'`],
      { cwd, env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "ignore"] },
    ).toString(),
  )[0].results[0];

const WEEK_START = Date.UTC(2026, 11, 2, 2, 30);
const freeWeek = (extra = {}) =>
  purchase(IDS.monthly, 0, { offerType: 1, offerDiscountType: "FREE_TRIAL", purchaseDate: WEEK_START, originalPurchaseDate: WEEK_START, ...extra });

test("App Store: a free week starting is its own email, with no price, and is never kept as a sale", async () => {
  const uuid = randomUUID();
  assert.equal((await toApple(appleBody({ type: "SUBSCRIBED", subtype: "INITIAL_BUY", transaction: freeWeek(), uuid }))).status, 200);
  const mail = (await studioMail()).find((m) => m.subject.includes("free week started"));
  assert.equal(mail.subject, "Effugium Aura free week started: Monthly plan, App Store");
  for (const line of [
    "Effugium Aura: a free week started on the App Store.",
    "What: Monthly plan",
    "Note: Nothing is paid yet. If it isn't cancelled, the first payment comes after the week, as a sale email of its own.",
    "Real or test: Real, with no money yet.",
  ]) {
    assert.ok(mail.body.includes(line), line);
  }
  assert.ok(!mail.body.includes("Price:") && !mail.body.includes("$0.00") && !/\bsale\b/.test(mail.subject));
  // HQ counts only sale, renewal and refund: a free week is kept as its own kind.
  assert.equal(kept(uuid).kind, "free week");
  // A returning subscriber's free week says so too.
  await toApple(appleBody({ type: "SUBSCRIBED", subtype: "RESUBSCRIBE", transaction: freeWeek() }));
  assert.ok((await studioMail()).some((m) => m.body.includes("Note: A returning subscriber. Nothing is paid yet.")));
});

test("App Store: the first payment after a free week is the sale; the next ones are renewals", async () => {
  const first = randomUUID();
  // A week after it started: the sale, with its price.
  await toApple(appleBody({ type: "DID_RENEW", transaction: freeWeek({ offerType: undefined, offerDiscountType: undefined, price: 7990, purchaseDate: WEEK_START + 7 * 86400000 }), uuid: first }));
  const sale = (await studioMail()).find((m) => m.body.includes("Note: After the free week"));
  assert.equal(sale.subject, "Effugium Aura sale: Monthly plan, $7.99, App Store");
  assert.ok(sale.body.includes("Real or test: Real money."));
  assert.equal(kept(first).kind, "sale");
  assert.equal(kept(first).price_milli, 7990);
  // A month later: a renewal, as before.
  const later = randomUUID();
  await toApple(appleBody({ type: "DID_RENEW", transaction: freeWeek({ offerType: undefined, offerDiscountType: undefined, price: 7990, purchaseDate: WEEK_START + 38 * 86400000 }), uuid: later }));
  assert.equal(kept(later).kind, "renewal");
  // A plain monthly plan's first renewal, a month after it was bought: a renewal.
  const plain = randomUUID();
  await toApple(appleBody({ type: "DID_RENEW", transaction: purchase(IDS.monthly, 7990, { originalPurchaseDate: Date.UTC(2026, 10, 9, 2, 30) }), uuid: plain }));
  assert.equal(kept(plain).kind, "renewal");
});

test("App Store: someone back after a long gap is measured from their new start (recentSubscriptionStartDate)", async () => {
  const back = randomUUID();
  await toApple(
    appleBody({
      type: "DID_RENEW",
      transaction: purchase(IDS.monthly, 7990, { originalPurchaseDate: Date.UTC(2025, 5, 1) }),
      renewal: { productId: IDS.monthly, autoRenewStatus: 1, recentSubscriptionStartDate: Date.UTC(2026, 11, 2, 2, 30) },
      uuid: back,
    }),
  );
  assert.equal(kept(back).kind, "sale");
  // Without the renewal info, their first purchase long ago makes it a renewal.
  const old = randomUUID();
  await toApple(appleBody({ type: "DID_RENEW", transaction: purchase(IDS.monthly, 7990, { originalPurchaseDate: Date.UTC(2025, 5, 1) }), uuid: old }));
  assert.equal(kept(old).kind, "renewal");
});

test("App Store sandbox: a week runs in 3 minutes, so a renewal 3 minutes in is the sale and 8 minutes in a renewal", async () => {
  const start = Date.UTC(2026, 11, 24, 10, 0);
  const sub = randomUUID();
  await toApple(appleBody({ type: "SUBSCRIBED", subtype: "INITIAL_BUY", environment: "Sandbox", transaction: freeWeek({ purchaseDate: start, originalPurchaseDate: start }), uuid: sub }));
  assert.ok((await studioMail()).some((m) => m.subject === "[Sandbox] Effugium Aura free week started: Monthly plan, App Store"));
  const first = randomUUID();
  await toApple(appleBody({ type: "DID_RENEW", environment: "Sandbox", transaction: purchase(IDS.monthly, 7990, { purchaseDate: start + 3 * 60000, originalPurchaseDate: start }), uuid: first }));
  assert.equal(kept(first).kind, "sale");
  const next = randomUUID();
  await toApple(appleBody({ type: "DID_RENEW", environment: "Sandbox", transaction: purchase(IDS.monthly, 7990, { purchaseDate: start + 8 * 60000, originalPurchaseDate: start }), uuid: next }));
  assert.equal(kept(next).kind, "renewal");
});

test("Google Play: a new subscription is never called a sale (it may be a free week), and names no price", async () => {
  await toGoogle(googleBody({ subscriptionNotification: { version: "1.0", notificationType: 4, purchaseToken: "t2", subscriptionId: IDS.monthly } }));
  await toGoogle(googleBody({ subscriptionNotification: { version: "1.0", notificationType: 2, purchaseToken: "t2", subscriptionId: IDS.monthly } }));
  // The two newest (the test outbox shows the last 20, newest first).
  const [renewal, start] = await studioMail();
  assert.equal(start.subject, "Effugium Aura new subscription: Monthly plan, Google Play");
  assert.ok(start.body.includes("Effugium Aura: a new subscription on Google Play."));
  assert.ok(start.body.includes("Note: A paid month or a free week: Google doesn't say which. Count it as a sale only once Google's money report shows a payment."));
  assert.ok(!start.body.includes("Price:") && !/\$/.test(start.body) && !/\bsale\b/.test(start.subject));
  assert.ok(renewal.body.includes("Note: It may be the first payment after a free week: Google doesn't say."));
});
