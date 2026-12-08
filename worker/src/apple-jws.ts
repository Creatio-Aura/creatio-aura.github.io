// Checking that a notice really comes from Apple (App Store Server Notifications V2, sales.ts).
//
// Apple signs each notice as a JWS: a header, the notice, and an ES256 signature. The header carries three
// certificates (x5c): Apple's signing certificate, the Apple Worldwide Developer Relations G6 certificate that
// signed it, and Apple Root CA - G3. We check the chain against our own copy of Apple's root (below, from
// https://www.apple.com/certificateauthority/AppleRootCA-G3.cer, SHA-256 63343abf…653e9179), each certificate's
// dates, Apple's marks on the two lower certificates, and the signature, with the runtime's own WebCrypto.
// No imports, so the tests can load this file in Node as well.

/** Apple Root CA - G3, as DER (base64). */
export const APPLE_ROOT_CA_G3 =
  "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==";

/** Apple's marks: on its signing certificate, and on the Developer Relations certificate above it. */
const LEAF_MARK = "1.2.840.113635.100.6.11.1";
const INTERMEDIATE_MARK = "1.2.840.113635.100.6.2.1";

const CURVES: Record<string, { name: "P-256" | "P-384"; size: number }> = {
  "1.2.840.10045.3.1.7": { name: "P-256", size: 32 },
  "1.3.132.0.34": { name: "P-384", size: 48 },
};
const HASHES: Record<string, "SHA-256" | "SHA-384"> = {
  "1.2.840.10045.4.3.2": "SHA-256",
  "1.2.840.10045.4.3.3": "SHA-384",
};

export class NotApple extends Error {}

// ---- reading DER (only what certificates need) ----

interface Der {
  tag: number;
  /** The whole thing, tag and length included (what a signature covers, for tbsCertificate). */
  all: Uint8Array;
  /** Just its contents. */
  body: Uint8Array;
}

function der(bytes: Uint8Array, at = 0): Der {
  const tag = bytes[at];
  let length = bytes[at + 1];
  let start = at + 2;
  if (tag === undefined || length === undefined) throw new NotApple("a certificate ends too soon");
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 3) throw new NotApple("a certificate has a length it can't have");
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + (bytes[start + i] ?? 0);
    start += count;
  }
  if (start + length > bytes.length) throw new NotApple("a certificate ends too soon");
  return { tag, all: bytes.subarray(at, start + length), body: bytes.subarray(start, start + length) };
}

function children(node: Der): Der[] {
  const list: Der[] = [];
  for (let at = 0; at < node.body.length; ) {
    const child = der(node.body, at);
    list.push(child);
    at += child.all.length;
  }
  return list;
}

function oid(node: Der): string {
  if (node.tag !== 0x06) throw new NotApple("expected an object identifier");
  const b = node.body;
  const parts = [Math.floor((b[0] ?? 0) / 40), (b[0] ?? 0) % 40];
  let value = 0;
  for (let i = 1; i < b.length; i++) {
    value = value * 128 + ((b[i] ?? 0) & 0x7f);
    if (!((b[i] ?? 0) & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join(".");
}

function time(node: Der): number {
  const text = new TextDecoder().decode(node.body);
  const full = node.tag === 0x17 ? `${Number(text.slice(0, 2)) < 50 ? "20" : "19"}${text}` : text; // UTCTime or GeneralizedTime
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(full);
  if (!m) throw new NotApple("a certificate's date can't be read");
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
}

/** An X.509 ECDSA signature (DER: two integers) as WebCrypto wants it: r and s, each the curve's size. */
function rawSignature(signature: Uint8Array, size: number): Uint8Array {
  const [r, s] = children(der(signature));
  if (!r || !s) throw new NotApple("a certificate's signature can't be read");
  const out = new Uint8Array(size * 2);
  for (const [i, n] of [r, s].entries()) {
    const value = n.body.subarray(n.body.findIndex((byte) => byte !== 0)); // no leading zeros
    if (value.length > size) throw new NotApple("a certificate's signature is too long");
    out.set(value, i * size + size - value.length);
  }
  return out;
}

export interface Certificate {
  signed: Uint8Array;
  hash: "SHA-256" | "SHA-384";
  signature: Uint8Array;
  notBefore: number;
  notAfter: number;
  spki: Uint8Array;
  curve: { name: "P-256" | "P-384"; size: number };
  marks: string[];
}

export function certificate(bytes: Uint8Array): Certificate {
  const [tbs, algorithm, signatureBits] = children(der(bytes));
  if (!tbs || !algorithm || !signatureBits || signatureBits.tag !== 0x03) throw new NotApple("not a certificate");
  const fields = children(tbs);
  const at = fields[0]?.tag === 0xa0 ? 1 : 0; // the version, when there is one
  const validity = fields[at + 3];
  const spki = fields[at + 5];
  const extensions = fields.find((f) => f.tag === 0xa3);
  const hash = HASHES[oid(children(algorithm)[0]!)];
  const keyAlgorithm = spki && children(children(spki)[0]!);
  const curve = keyAlgorithm?.[1] && CURVES[oid(keyAlgorithm[1])];
  if (!validity || !spki || !hash || !curve) throw new NotApple("a certificate Apple wouldn't use");
  const [notBefore, notAfter] = children(validity).map(time);
  const marks = extensions ? children(children(extensions)[0]!).map((extension) => oid(children(extension)[0]!)) : [];
  return {
    signed: tbs.all,
    hash,
    signature: signatureBits.body.subarray(1), // past the unused-bits byte
    notBefore: notBefore!,
    notAfter: notAfter!,
    spki: spki.all,
    curve,
    marks,
  };
}

const key = (cert: Certificate) =>
  crypto.subtle.importKey("spki", cert.spki, { name: "ECDSA", namedCurve: cert.curve.name }, false, ["verify"]);

/** True if `issuer` signed `cert`. */
export async function signedBy(cert: Certificate, issuer: Certificate): Promise<boolean> {
  return crypto.subtle.verify(
    { name: "ECDSA", hash: cert.hash },
    await key(issuer),
    rawSignature(cert.signature, issuer.curve.size),
    cert.signed,
  );
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const fromBase64Url = (text: string) => fromBase64(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "="));
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * Checks a chain of certificates (base64 DER, Apple's signing certificate first) up to `root` (base64 DER):
 * each signed by the next, the last by the root (or the root itself), all in date, with Apple's marks.
 * Returns Apple's signing certificate's key. Throws NotApple otherwise.
 */
export async function appleKey(x5c: string[], root = APPLE_ROOT_CA_G3, now = Date.now()): Promise<CryptoKey> {
  if (x5c.length < 2 || x5c.length > 3) throw new NotApple("the notice doesn't carry Apple's certificates");
  const rootBytes = fromBase64(root);
  const trusted = certificate(rootBytes);
  const [leaf, intermediate, third] = x5c.map((c) => certificate(fromBase64(c)));
  if (third && !sameBytes(fromBase64(x5c[2]!), rootBytes)) throw new NotApple("the chain doesn't end at Apple's root");
  for (const cert of [leaf!, intermediate!, trusted]) {
    if (now < cert.notBefore || now > cert.notAfter) throw new NotApple("a certificate is out of date");
  }
  if (!leaf!.marks.includes(LEAF_MARK)) throw new NotApple("the signing certificate isn't Apple's App Store one");
  if (!intermediate!.marks.includes(INTERMEDIATE_MARK)) throw new NotApple("the middle certificate isn't Apple's");
  if (!(await signedBy(intermediate!, trusted))) throw new NotApple("Apple's root didn't sign the middle certificate");
  if (!(await signedBy(leaf!, intermediate!))) throw new NotApple("the middle certificate didn't sign the signing certificate");
  return key(leaf!);
}

/** The notice inside a JWS Apple signed, once its chain and signature check out. Throws NotApple otherwise. */
export async function verifiedPayload(jws: string, root = APPLE_ROOT_CA_G3, now = Date.now()): Promise<Record<string, unknown>> {
  const parts = jws.split(".");
  if (parts.length !== 3) throw new NotApple("not a signed notice");
  const [head, body, signature] = parts as [string, string, string];
  let header: { alg?: unknown; x5c?: unknown };
  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(head)));
  } catch {
    throw new NotApple("the notice's header can't be read");
  }
  if (header.alg !== "ES256" || !Array.isArray(header.x5c) || !header.x5c.every((c) => typeof c === "string")) {
    throw new NotApple("the notice isn't signed the way Apple signs");
  }
  const leafKey = await appleKey(header.x5c as string[], root, now);
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    leafKey,
    fromBase64Url(signature),
    new TextEncoder().encode(`${head}.${body}`),
  );
  if (!ok) throw new NotApple("the notice's signature doesn't match");
  return JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as Record<string, unknown>;
}

/** The contents of a JWS inside a notice already checked (Apple signs them with the same chain). */
export function payloadOf(jws: unknown): Record<string, unknown> {
  if (typeof jws !== "string" || jws.split(".").length !== 3) return {};
  try {
    return JSON.parse(new TextDecoder().decode(fromBase64Url(jws.split(".")[1]!))) as Record<string, unknown>;
  } catch {
    return {};
  }
}
