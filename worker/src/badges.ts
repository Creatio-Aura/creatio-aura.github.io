// Taps on the store badges and store links on creatio-aura.com (Andrew, 2026-12-31: "yes we need to start tracking
// badge clicks"). The links still go straight to the App Store or Google Play; as one is tapped, the page sends us
// which page it was on (the same campaign name the link carries: ct for Apple, utm_campaign for Google), which store,
// and whether it was a badge or a link in the text. We add 1 to that day's count, and keep nothing else: no IP
// address, no cookie, no browser details (the privacy page says so). Counts are read by the handbook's collector.

import type { Env } from "./index";

const STORES = new Set(["appstore", "play"]);
const SPOTS = new Set(["badge", "link"]);
// The site's campaign names (tools/journal/build.mjs campaignFor): web_ and then the page, 30 characters at most.
const PAGE = /^web_[a-z0-9_]{1,40}$/;
// Only a browser running the page's script can send a tap, so link-preview fetchers never reach this. Crawlers that do
// run scripts are left out by name. Kept narrow on purpose: an in-app browser (LinkedIn's, Facebook's) is a person.
const CRAWLER = /[a-z]bot[/-]|\bbot\b|crawler|spider|headless|lighthouse/i;

export type Tap = { day: string; page: string; store: string; spot: string };

/** The tap a page sent, or null when it isn't one of ours. */
export function tapOf(body: Record<string, unknown>, now: Date): Tap | null {
  const page = typeof body.c === "string" ? body.c : "";
  const store = typeof body.s === "string" ? body.s : "";
  const spot = typeof body.p === "string" && SPOTS.has(body.p) ? body.p : "link";
  if (!PAGE.test(page) || !STORES.has(store)) return null;
  // The studio's day, as everywhere else in the numbers (Colorado).
  const day = now.toLocaleDateString("en-CA", { timeZone: "America/Denver" });
  return { day, page, store, spot };
}

export function isCrawler(userAgent: string | null): boolean {
  return !userAgent || CRAWLER.test(userAgent);
}

export async function badgeTap(
  env: Env,
  request: Request,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<Response> {
  const done = new Response(null, { status: 204, headers });
  if (isCrawler(request.headers.get("User-Agent"))) return done;
  const tap = tapOf(body, new Date());
  if (!tap) return new Response(null, { status: 400, headers });
  await env.DB.prepare(
    `INSERT INTO badge_taps (day, page, store, spot, taps) VALUES (?1, ?2, ?3, ?4, 1)
     ON CONFLICT (day, page, store, spot) DO UPDATE SET taps = taps + 1`,
  )
    .bind(tap.day, tap.page, tap.store, tap.spot)
    .run();
  return done;
}
