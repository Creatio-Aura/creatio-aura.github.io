// Android's Lifetime upgrade stops the monthly plan (roadmap #83, card b20-17 A; Andrew's 12 Nov ask: "automatically
// ... stop their monthly"). On Android, someone on Pro Monthly (or in its free week) who buys Lifetime today has to turn
// the plan off themselves in Google Play. With this, the app sends us the two purchases once, right after Lifetime is
// bought, and we ask Google to stop the plan's renewals. Only Google can do that for them, and only with our key.
//
//   GET  /effugium/end-plan                              → { on }: whether this service holds the key it needs
//   POST /effugium/end-plan { plan, lifetime, product }  → stops the plan's renewals, once the two purchases prove
//                                                          they belong together: { ok: true }, { ok: true, already:
//                                                          true } when it was off already, or { ok: false, error }
//
// Built switched off. It stays off (GET says off, POST refuses) until the secret PLAY_ORDERS_KEY is set with the
// service account made only for this (H1, Andrew's), and the app's END_PLAN_ON stays false until the privacy line
// and Play's Data safety form say so. Spec: notes/2.0.0/specs/pricing/android-upgrade-ends-monthly.md in the app's
// notes.
//
// The pair is proved, not trusted: when the app buys Lifetime it sets Google's obfuscated account ID to the SHA-256
// (hex) of the plan's purchase token, and Google gives it back with the Lifetime purchase. A random or stolen plan
// token is useless without a paid Lifetime tied to it. The only thing this can do is stop a plan's next renewal,
// which the person can turn back on in Google Play (USER_REQUESTED_STOP_RENEWALS, never DEVELOPER_REQUESTED_STOP_
// PAYMENTS, which can't be restored).
//
// Nothing is kept: no table, and the purchase tokens never go into a log line, an email or the database. The only
// thing written is the hourly try counter (guard.ts allow), by a salted hash of the connection, as for feedback.
//
// Google's API as relied on (androidpublisher v3, read 24 Dec 2026 on developers.google.com):
//   - purchases.productsv2.getproductpurchasev2: GET applications/{packageName}/purchases/productsv2/tokens/{token},
//     a ProductPurchaseV2: productLineItem[].productId, purchaseStateContext.purchaseState (PURCHASED, PENDING,
//     CANCELLED), obfuscatedExternalAccountId (only if it was set at purchase). It has no package name of its own: a
//     token from another app isn't found under our package's path.
//   - purchases.subscriptionsv2.get: GET applications/{packageName}/purchases/subscriptionsv2/tokens/{token}, a
//     SubscriptionPurchaseV2: subscriptionState (SUBSCRIPTION_STATE_ACTIVE, _IN_GRACE_PERIOD, _ON_HOLD, _PAUSED,
//     _CANCELED, _EXPIRED, _PENDING, ...), lineItems[].productId, lineItems[].autoRenewingPlan.autoRenewEnabled.
//   - purchases.subscriptionsv2.cancel: POST applications/{packageName}/purchases/subscriptionsv2/tokens/{token}:cancel
//     with { cancellationContext: { cancellationType: "USER_REQUESTED_STOP_RENEWALS" } }; an empty answer on success.
//   - A service account's access token: a JWT signed RS256 with its private key (iss its client_email, scope
//     androidpublisher, aud the token address, an hour at most), traded at https://oauth2.googleapis.com/token
//     (grant_type urn:ietf:params:oauth:grant-type:jwt-bearer).

import { allow, sha256, visitorKey } from "./guard";
import type { Env } from "./index";

const PACKAGE = "com.creatioaura.effugiumaura";
/** The two Lifetime products the app sells on Google Play (src/lifetime.ts in the app). */
const LIFETIMES = new Set([`${PACKAGE}.pro.lifetime`, `${PACKAGE}.pro.lifetime.upgrade`]);
/** The plans it can stop. */
const PLANS = new Set([`${PACKAGE}.pro.monthly`, `${PACKAGE}.pro.yearly`]);
/** Google's purchase tokens are a few hundred characters; anything this long isn't one. */
const TOKEN_MAX = 1000;
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const GOOGLE = { token: "https://oauth2.googleapis.com/token", api: "https://androidpublisher.googleapis.com" };

/** Plan states that will charge again unless stopped; and those that won't. */
const STILL_ON = new Set(["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_ON_HOLD", "SUBSCRIPTION_STATE_PAUSED"]);
const ALREADY_OFF = new Set(["SUBSCRIPTION_STATE_CANCELED", "SUBSCRIPTION_STATE_EXPIRED"]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Google's addresses, or in the tests (only there) a fake Google on this machine. */
const google = (env: Env) =>
  env.MAIL_MODE === "test" && env.GOOGLE_TEST_BASE
    ? { token: `${env.GOOGLE_TEST_BASE}/token`, api: env.GOOGLE_TEST_BASE }
    : GOOGLE;

interface ServiceKey {
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

/** The service account's key, or null when it isn't set or isn't a whole key (a half-set-up server is off). */
function serviceKey(env: Env): ServiceKey | null {
  if (!env.PLAY_ORDERS_KEY) return null;
  try {
    const key = JSON.parse(env.PLAY_ORDERS_KEY) as Partial<ServiceKey>;
    if (typeof key.client_email !== "string" || !key.client_email) return null;
    if (typeof key.private_key !== "string" || !key.private_key.includes("PRIVATE KEY")) return null;
    return { client_email: key.client_email, private_key: key.private_key, private_key_id: key.private_key_id };
  } catch {
    return null;
  }
}

/** Kept in memory (this copy of the service only) until a minute before Google says it expires. */
let access: { key: string; token: string; until: number } | null = null;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlText = (text: string) => b64url(new TextEncoder().encode(text));

/** A Bearer token for Google's Play API, from the service account's key: a signed JWT traded at Google's token address. */
async function accessToken(env: Env, key: ServiceKey): Promise<string> {
  const which = `${key.client_email}:${key.private_key_id ?? ""}`;
  if (access && access.key === which && access.until > Date.now()) return access.token;
  const pem = key.private_key.replace(/-----[^-]+-----|\s/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const signer = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const address = google(env).token;
  const head = b64urlText(JSON.stringify({ alg: "RS256", typ: "JWT", ...(key.private_key_id ? { kid: key.private_key_id } : {}) }));
  const claims = b64urlText(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: address, iat: now, exp: now + 3600 }));
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signer, new TextEncoder().encode(`${head}.${claims}`)));
  let response: Response;
  try {
    response = await fetch(address, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${head}.${claims}.${b64url(signature)}`,
      }),
    });
  } catch {
    throw new GoogleSaid("access", 0);
  }
  if (!response.ok) throw new GoogleSaid("access", response.status);
  const answer = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof answer.access_token !== "string") throw new GoogleSaid("access", response.status);
  const seconds = Number(answer.expires_in) || 3600;
  access = { key: which, token: answer.access_token, until: Date.now() + Math.max(seconds - 60, 0) * 1000 };
  return access.token;
}

/** Google didn't answer as expected. Carries only the step and the status: never a token, a URL or Google's words. */
class GoogleSaid extends Error {
  readonly step: string;
  constructor(step: string, status: number) {
    super(`Google answered ${status || "nothing"} at the ${step} step`);
    this.step = step;
  }
}

/** One call to Google's Play API, for our app. The path holds a purchase token, so it's never logged. */
async function play(env: Env, bearer: string, step: string, path: string, body?: unknown) {
  let response: Response;
  try {
    response = await fetch(`${google(env).api}/androidpublisher/v3/applications/${PACKAGE}/purchases/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    // A network error's message can carry the address, and so the token: say only which step.
    throw new GoogleSaid(step, 0);
  }
  return response;
}

/** Answers both methods of /effugium/end-plan. The caller has already refused anything with an Origin (a browser). */
export async function endPlan(env: Env, request: Request, perHour: number): Promise<Response> {
  if (request.method === "GET") return json({ on: serviceKey(env) !== null });
  if (request.method !== "POST") return json({ ok: false, error: "method" }, 405);
  if (!(await allow(env, "end-plan", await visitorKey(env, request), perHour))) {
    return json({ ok: false, error: "too-many" }, 429);
  }
  const key = serviceKey(env);
  if (!key) return json({ ok: false, error: "off" }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "bad-request" }, 400);
  }
  const { plan, lifetime, product } = body;
  const isToken = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length < TOKEN_MAX;
  if (!isToken(plan) || !isToken(lifetime) || plan === lifetime || typeof product !== "string" || !LIFETIMES.has(product)) {
    return json({ ok: false, error: "bad-request" }, 400);
  }

  try {
    const bearer = await accessToken(env, key);

    // The Lifetime: bought, ours, this product, and tied to this plan.
    const bought = await play(env, bearer, "lifetime", `productsv2/tokens/${encodeURIComponent(lifetime)}`);
    if (bought.status === 404 || bought.status === 400 || bought.status === 410) return refuse("lifetime-not-found");
    if (!bought.ok) throw new GoogleSaid("lifetime", bought.status);
    const purchase = (await bought.json()) as {
      productLineItem?: { productId?: unknown }[];
      purchaseStateContext?: { purchaseState?: unknown };
      obfuscatedExternalAccountId?: unknown;
    };
    if (purchase.purchaseStateContext?.purchaseState !== "PURCHASED") return refuse("lifetime-not-bought");
    const items = purchase.productLineItem ?? [];
    if (items.length === 0 || !items.every((item) => item.productId === product)) return refuse("lifetime-not-this");
    const tag = typeof purchase.obfuscatedExternalAccountId === "string" ? purchase.obfuscatedExternalAccountId.toLowerCase() : "";
    if (tag !== (await sha256(plan))) return refuse("not-a-pair");

    // The plan: one of ours, and still to renew.
    const held = await play(env, bearer, "plan", `subscriptionsv2/tokens/${encodeURIComponent(plan)}`);
    if (held.status === 404 || held.status === 400 || held.status === 410) return refuse("plan-not-found");
    if (!held.ok) throw new GoogleSaid("plan", held.status);
    const subscription = (await held.json()) as {
      subscriptionState?: unknown;
      lineItems?: { productId?: unknown; autoRenewingPlan?: { autoRenewEnabled?: unknown } }[];
    };
    const ours = (subscription.lineItems ?? []).filter((item) => typeof item.productId === "string" && PLANS.has(item.productId));
    if (ours.length === 0) return refuse("plan-not-ours");
    const state = String(subscription.subscriptionState ?? "");
    const renews = ours.some((item) => item.autoRenewingPlan?.autoRenewEnabled === true);
    if (ALREADY_OFF.has(state) || (STILL_ON.has(state) && !renews)) return json({ ok: true, already: true });
    if (!STILL_ON.has(state)) return refuse("plan-not-on");

    // Stop the next renewal only; the person can turn it back on in Google Play.
    const stopped = await play(env, bearer, "cancel", `subscriptionsv2/tokens/${encodeURIComponent(plan)}:cancel`, {
      cancellationContext: { cancellationType: "USER_REQUESTED_STOP_RENEWALS" },
    });
    if (!stopped.ok) throw new GoogleSaid("cancel", stopped.status);
    return json({ ok: true });
  } catch (error) {
    if (!(error instanceof GoogleSaid)) {
      console.error("end-plan: failed", error instanceof Error ? error.name : "");
      return json({ ok: false, error: "server" }, 500);
    }
    if (error.step === "access") access = null;
    console.error(`end-plan: ${error.message}`);
    return json({ ok: false, error: "google" }, 502);
  }
}

/** A pair that doesn't check out. Says which check, never the tokens. */
function refuse(why: string): Response {
  console.error(`end-plan: refused (${why})`);
  return json({ ok: false, error: why }, 403);
}
