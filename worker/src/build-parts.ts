// Test builds' small parts, with nothing to import, so the tests can load them straight from here:
// the ways in, the invite codes, version order, and telling devices (and link previews) apart.

/** The ways to get a test build: iPhone (TestFlight), Android from Google Play, Android's app file, the web. */
export const PLATFORMS = ["ios", "android-play", "android-file", "web"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Where a version is on each way in. Only ready and live are offered on the invite page. */
export const STATUSES = ["building", "waiting-review", "ready", "live"] as const;
export type Status = (typeof STATUSES)[number];
export const OFFERED: readonly Status[] = ["ready", "live"];

export const isPlatform = (value: unknown): value is Platform => PLATFORMS.includes(value as Platform);
export const isStatus = (value: unknown): value is Status => STATUSES.includes(value as Status);

/** Each way in, as the page and emails name it. */
export const PLATFORM_NAMES: Record<Platform, string> = {
  ios: "iPhone",
  "android-play": "Android · Google Play",
  "android-file": "Android · app file",
  web: "Web",
};

/** Letters and digits that can't be mistaken for one another (no 0/O, 1/I/L): the same as the game's join codes. */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A new invite code like K7Q-4MD: six picks from 31, evenly (bytes past the last whole round are thrown back). */
export function newInviteCode(): string {
  const picks: string[] = [];
  const limit = 256 - (256 % CODE_ALPHABET.length);
  while (picks.length < 6) {
    for (const byte of crypto.getRandomValues(new Uint8Array(12))) {
      if (byte < limit && picks.length < 6) picks.push(CODE_ALPHABET[byte % CODE_ALPHABET.length]!);
    }
  }
  return `${picks.slice(0, 3).join("")}-${picks.slice(3).join("")}`;
}

/** A code as typed or linked (any case, with or without its dash), as stored; null if it can't be one. */
export function normalizeCode(text: string): string | null {
  const plain = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (plain.length !== 6 || [...plain].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return `${plain.slice(0, 3)}-${plain.slice(3)}`;
}

/** Version order, by their numbers: 1.0.10 comes after 1.0.9. Negative when a is older. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (v.match(/\d+/g) ?? []).map(Number);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff;
  }
  return a.localeCompare(b);
}

/** A version as Andrew types it: "1.0.5", or with a build number, "1.0.5 (42)". */
export const isVersion = (text: string) => /^\d[0-9A-Za-z.+\- ()]{0,31}$/.test(text);

/** Which device a page is opened on, from its user agent (an iPad that says it's a Mac counts as a computer). */
export function deviceOf(userAgent: string): "ios" | "android" | "computer" {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Android/i.test(userAgent)) return "android";
  return "computer";
}

/** Chrome itself on Android: Google Play's test pages work there, and can stop partway in other browsers. */
export function isChromeOnAndroid(userAgent: string): boolean {
  return (
    /Android/i.test(userAgent) &&
    /Chrome\/\d/.test(userAgent) &&
    !/SamsungBrowser|EdgA|OPR\/|Firefox|; wv\)|FBAN|FBAV|Instagram|GSA\/|YaBrowser|UCBrowser|DuckDuckGo|MiuiBrowser|HuaweiBrowser|Line\//.test(
      userAgent,
    )
  );
}

/** Link previews and mail scanners, which open a link before anyone does: they don't count as opening it. */
export function isPreviewBot(userAgent: string): boolean {
  return (
    !userAgent ||
    /[a-z]bot[/-]|\bbot\b|crawler|spider|preview|facebookexternalhit|slack|whatsapp|telegram|discord|skype|embedly|vkshare|linkedin|pinterest|redditbot|proofpoint|mimecast|barracuda|safelinks/i.test(
      userAgent,
    )
  );
}

/** An address shown on the page without giving it away to anyone else holding the link: s•••@gmail.com. */
export function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 1)}•••@${domain}`;
}
