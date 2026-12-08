// Sale notes for the studio (Andrew, 2026-12-08: "do it"): Apple and Google tell this service about each
// sale, renewal and refund of an app's Pro, and it emails the studio, usually within a minute.
//
//   POST /notify/apple          App Store Server Notifications V2 (App Store Connect > the app > App Information:
//                               the production and the sandbox URL). Each notice is signed by Apple: checked
//                               against Apple's root certificate (apple-jws.ts) before anything is believed.
//   POST /notify/google?token=… Google Play's real-time developer notifications, pushed by a Pub/Sub subscription
//                               whose address carries the GOOGLE_PUSH_TOKEN secret.
//
// Never who bought: Apple and Google don't say, and of what they do send (their purchase numbers) nothing is
// kept. store_notices keeps one row per notice (migrations/0012_store_notices.sql), so a notice sent twice is
// emailed once, and the sales can be counted. Answering anything but 2xx makes the store send it again later.

import type { Env } from "./index";
import { sendEmail } from "./mail";
import { APPLE_ROOT_CA_G3, NotApple, payloadOf, verifiedPayload } from "./apple-jws";

/** The apps on sale, by App Store bundle ID and Google Play package (the same for each app), and their products. */
const APPS: Record<string, { name: string; plans: Record<string, string> }> = {
  "com.creatioaura.effugiumaura": {
    name: "Effugium Aura",
    plans: {
      "com.creatioaura.effugiumaura.pro.monthly": "Monthly plan",
      "com.creatioaura.effugiumaura.pro.yearly": "Yearly plan",
      "com.creatioaura.effugiumaura.pro.lifetime": "Lifetime",
      "com.creatioaura.effugiumaura.pro.lifetime.upgrade": "Lifetime (upgrade from monthly)",
    },
  },
};

type Kind = "sale" | "renewal" | "refund" | "refund reversed" | "test";

interface Notice {
  /** The store's own ID for the notice (not the purchase): "apple:…" or "play:…". */
  id: string;
  store: "App Store" | "Google Play";
  app: string;
  kind: Kind;
  /** The product ID, when the notice names it. */
  product?: string;
  /** What the product is, in words. */
  plan?: string;
  /** Apple only: the price in thousandths of the currency, and the currency. */
  priceMilli?: number;
  currency?: string;
  /** Apple only: the store's country (three letters, e.g. USA). */
  country?: string;
  /** Apple's sandbox: TestFlight or a developer's test, no money. */
  sandbox: boolean;
  /** Anything else worth a line: "a returning subscriber", "after a failed payment". */
  detail?: string;
  at: Date;
}

const respond = (status: number, text = status < 300 ? "ok" : "no") =>
  new Response(text, { status, headers: { "Content-Type": "text/plain" } });

// ---------------------------------------------------------------- Apple

const APPLE_KINDS: Record<string, Kind> = {
  SUBSCRIBED: "sale",
  ONE_TIME_CHARGE: "sale",
  DID_RENEW: "renewal",
  REFUND: "refund",
  REFUND_REVERSED: "refund reversed",
  TEST: "test",
};
const APPLE_DETAILS: Record<string, string> = {
  RESUBSCRIBE: "A returning subscriber",
  BILLING_RECOVERY: "After a payment that had failed",
};

/** Our copy of Apple's root, or in the tests (only there) a made-up one. */
const appleRoot = (env: Env) => (env.MAIL_MODE === "test" && env.APPLE_TEST_ROOT ? env.APPLE_TEST_ROOT : APPLE_ROOT_CA_G3);

export async function appleNotice(env: Env, request: Request): Promise<Response> {
  let signed: unknown;
  try {
    signed = ((await request.json()) as { signedPayload?: unknown }).signedPayload;
  } catch {
    return respond(400);
  }
  let notice: Record<string, unknown>;
  try {
    notice = await verifiedPayload(typeof signed === "string" ? signed : "", appleRoot(env));
  } catch (error) {
    if (!(error instanceof NotApple)) throw error;
    console.error("A notice that says it's from Apple didn't check out:", error.message);
    await alertOnce(env, "apple", `A notice came to the sales address for Apple that didn't check out (${error.message}). If Apple changed its certificates, sale emails from the App Store stop until the service is updated; if it wasn't Apple, nothing needs doing.`);
    return respond(401);
  }
  const data = (notice.data ?? {}) as Record<string, unknown>;
  const app = APPS[String(data.bundleId)];
  const kind = APPLE_KINDS[String(notice.notificationType)];
  const uuid = String(notice.notificationUUID ?? "");
  if (!app || !kind || !uuid) return respond(200, "ignored"); // another app, or a kind of notice we don't email about
  const transaction = payloadOf(data.signedTransactionInfo);
  // Family Sharing: someone in the buyer's family got it too. No new money, so no email.
  if (transaction.inAppOwnershipType === "FAMILY_SHARED") return respond(200, "ignored");
  const product = typeof transaction.productId === "string" ? transaction.productId : undefined;
  const at = Number(kind === "refund" ? transaction.revocationDate : transaction.purchaseDate) || Number(notice.signedDate) || Date.now();
  return handle(env, {
    id: `apple:${uuid}`,
    store: "App Store",
    app: app.name,
    kind,
    product,
    plan: product ? (app.plans[product] ?? product) : undefined,
    priceMilli: typeof transaction.price === "number" ? transaction.price : undefined,
    currency: typeof transaction.currency === "string" ? transaction.currency : undefined,
    country: typeof transaction.storefront === "string" ? transaction.storefront : undefined,
    sandbox: data.environment !== "Production",
    detail: APPLE_DETAILS[String(notice.subtype)],
    at: new Date(at),
  });
}

// ---------------------------------------------------------------- Google

/** Real-time developer notifications: subscriptionNotification.notificationType. */
const GOOGLE_SUBSCRIPTION: Record<number, { kind: Kind; detail?: string }> = {
  4: { kind: "sale" }, // SUBSCRIPTION_PURCHASED
  2: { kind: "renewal" }, // SUBSCRIPTION_RENEWED
  1: { kind: "renewal", detail: "After a payment that had failed" }, // SUBSCRIPTION_RECOVERED
};

export async function googleNotice(env: Env, request: Request, url: URL): Promise<Response> {
  if (!env.GOOGLE_PUSH_TOKEN || !(await sameSecret(url.searchParams.get("token") ?? "", env.GOOGLE_PUSH_TOKEN))) {
    return respond(403);
  }
  let message: { data?: unknown; messageId?: unknown; message_id?: unknown };
  let data: Record<string, unknown>;
  try {
    message = ((await request.json()) as { message?: typeof message }).message ?? {};
    const bytes = Uint8Array.from(atob(String(message.data ?? "")), (c) => c.charCodeAt(0));
    data = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    // The key was right, so it's Google (or our test); a broken message won't mend by being sent again.
    console.error("A Google Play notice couldn't be read");
    return respond(200, "unreadable");
  }
  const id = String(message.messageId ?? message.message_id ?? "");
  const app = APPS[String(data.packageName)];
  if (!app || !id) return respond(200, "ignored");
  const at = new Date(Number(data.eventTimeMillis) || Date.now());
  const base = { id: `play:${id}`, store: "Google Play" as const, app: app.name, sandbox: false, at };
  const named = (product: unknown) =>
    typeof product === "string" ? { product, plan: app.plans[product] ?? product } : {};

  if (data.testNotification) return handle(env, { ...base, kind: "test" });
  const subscription = data.subscriptionNotification as { notificationType?: number; subscriptionId?: string } | undefined;
  if (subscription) {
    const what = GOOGLE_SUBSCRIPTION[Number(subscription.notificationType)];
    return what ? handle(env, { ...base, ...what, ...named(subscription.subscriptionId) }) : respond(200, "ignored");
  }
  const oneTime = data.oneTimeProductNotification as { notificationType?: number; sku?: string } | undefined;
  if (oneTime) {
    // 1: ONE_TIME_PRODUCT_PURCHASED (2 is a pending purchase that was cancelled: no money moved).
    return Number(oneTime.notificationType) === 1 ? handle(env, { ...base, kind: "sale", ...named(oneTime.sku) }) : respond(200, "ignored");
  }
  const voided = data.voidedPurchaseNotification as { productType?: number; refundType?: number } | undefined;
  if (voided) {
    // A refund (or a chargeback, or Google revoking it). Google doesn't say which product, only which kind.
    return handle(env, {
      ...base,
      kind: "refund",
      plan: Number(voided.productType) === 1 ? "A subscription (monthly or yearly)" : "Lifetime",
      detail: Number(voided.refundType) === 2 ? "Part of the purchase" : undefined,
    });
  }
  return respond(200, "ignored");
}

/** Compares secrets without the time it takes saying how much matched. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  return a.every((byte, i) => byte === b[i]);
}

// ---------------------------------------------------------------- both

/** Keeps the notice (once) and emails the studio. If the email can't go, forgets it, so the store sends it again. */
async function handle(env: Env, notice: Notice): Promise<Response> {
  const kept = await env.DB.prepare(
    "INSERT OR IGNORE INTO store_notices (id, store, app, kind, product, price_milli, currency, country, sandbox, at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      notice.id,
      notice.store,
      notice.app,
      notice.kind,
      notice.product ?? null,
      notice.priceMilli ?? null,
      notice.currency ?? null,
      notice.country ?? null,
      notice.sandbox ? 1 : 0,
      notice.at.toISOString(),
      new Date().toISOString(),
    )
    .run();
  if (!kept.meta.changes) return respond(200, "already had it");
  try {
    await sendEmail(env, { to: env.OWNER_EMAIL, ...saleEmail(notice) });
  } catch (error) {
    console.error("The sale email couldn't go:", error);
    await env.DB.prepare("DELETE FROM store_notices WHERE id = ?").bind(notice.id).run();
    return respond(500);
  }
  return respond(200);
}

/** At most one email a day about notices that didn't check out (a store that changed something, or someone guessing). */
async function alertOnce(env: Env, store: string, text: string) {
  const day = new Date().toISOString().slice(0, 10);
  try {
    const kept = await env.DB.prepare(
      "INSERT OR IGNORE INTO store_notices (id, store, app, kind, sandbox, at, received_at) VALUES (?, ?, '', 'alert', 0, ?, ?)",
    )
      .bind(`alert:${store}:${day}`, store, new Date().toISOString(), new Date().toISOString())
      .run();
    if (kept.meta.changes) {
      await sendEmail(env, { to: env.OWNER_EMAIL, subject: "Sales notices: one didn't check out", text, html: `<p>${escape(text)}</p>` });
    }
  } catch (error) {
    console.error("The alert couldn't go:", error);
  }
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function money(priceMilli: number | undefined, currency: string | undefined): string | undefined {
  if (priceMilli === undefined || !currency) return undefined;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(priceMilli / 1000);
  } catch {
    return `${(priceMilli / 1000).toFixed(2)} ${currency}`;
  }
}

const HEADLINE: Record<Kind, string> = {
  sale: "A sale",
  renewal: "A renewal",
  refund: "A refund",
  "refund reversed": "A refund taken back",
  test: "A test notice",
};

/** To the studio: what was bought (or renewed, or refunded), where, for how much, and whether it was real money. */
export function saleEmail(notice: Notice) {
  const price = money(notice.priceMilli, notice.currency);
  const where = notice.store === "App Store" ? "the App Store" : "Google Play";
  const real =
    notice.kind === "test"
      ? `Only a test: ${where} can reach the sales address.`
      : notice.sandbox
        ? "A test purchase in Apple's sandbox (TestFlight or a developer's test): no money."
        : notice.store === "Google Play"
          ? "Real, unless it was a test purchase: Google doesn't say (license testers' purchases show here too)."
          : "Real money.";
  const when = notice.at.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Denver",
    timeZoneName: "short",
  });
  const rows: [string, string][] = [
    ["What", notice.plan ?? "—"],
    ...(price ? [[notice.kind === "refund" ? "Refunded" : "Price", `${price} (the store price, before Apple's commission)`] as [string, string]] : []),
    ...(notice.country ? [["Store country", notice.country] as [string, string]] : []),
    ["Store", notice.store],
    ["When", when],
    ...(notice.detail ? [["Note", notice.detail] as [string, string]] : []),
    ["Real or test", real],
  ];
  const headline = notice.kind === "test" ? `${HEADLINE.test} from ${where}` : `${HEADLINE[notice.kind]} on ${where}`;
  const footer = "Apple and Google don't say who bought, and nothing about the buyer is kept.";
  const lead = headline.charAt(0).toLowerCase() + headline.slice(1);
  const text = [`${notice.app}: ${lead}.`, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", footer].join("\n");
  const html = `<!doctype html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#1d1a16">
<h2 style="margin:0 0 12px">${escape(notice.app)}: ${escape(lead)}</h2>
<table cellpadding="4" style="font-size:15px">
${rows.map(([k, v]) => `<tr><td valign="top"><b>${escape(k)}</b></td><td>${escape(v)}</td></tr>`).join("\n")}
</table>
<p style="font-size:13px;color:#4a433b">${escape(footer)}</p>
</body></html>`;
  const test = notice.kind === "test" ? "[Test] " : notice.sandbox ? "[Sandbox] " : "";
  const subjectWhat = [notice.plan, price, notice.store].filter(Boolean).join(", ");
  const subject = `${test}${notice.app} ${notice.kind === "test" ? "sales notices work" : notice.kind}: ${subjectWhat}`;
  return { subject, text, html };
}
