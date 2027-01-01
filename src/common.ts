/**
 * Shared utilities used by every spec handler.
 */
import { markRemote } from "./remote-result.js";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Agent, fetch as undiciFetch, type Response as UndiciResponse } from "undici";

const ACCEPT_HEADER = "application/aeo+json, application/json";

/**
 * SSRF guard for every fetchJson() call across all 20 url/origin-accepting
 * tools. This is the single choke point: every handler in src/handlers goes
 * through fetchJson() (some via a per-file loadDoc/loadCard wrapper, some
 * calling it directly), so putting the check here covers all of them rather
 * than needing it duplicated per file.
 *
 * Two layers, not one:
 *
 *   1. assertSafeFetchTarget() -- an early, fast-fail check: scheme must be
 *      http(s), and a first DNS snapshot must not land in a blocked range.
 *      Cheap, gives a clear error before any network activity, and is
 *      authoritative for literal-IP targets (nothing to resolve, so nothing
 *      to race).
 *
 *   2. makeGuardedLookup() -- the actual enforcement point for hostname
 *      targets, wired into the undici Agent's `connect.lookup`. This is
 *      called at the moment a socket is about to be opened, and the address
 *      it returns IS the address the socket connects to -- not a separate
 *      earlier answer. This is what closes the DNS-rebinding gap: a domain
 *      whose DNS server hands out a public address on an early lookup and a
 *      private one moments later cannot slip through, because there is no
 *      "moments later" here -- the check and the connection use the same
 *      resolution, at the same time.
 *
 * Rejects nonpublic address ranges on both the literal host in the URL and
 * every address it resolves to. This includes unspecified addresses such as
 * 0.0.0.0, which can connect to a loopback listener on some hosts.
 */
export class UnsafeFetchTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeFetchTargetError";
  }
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    throw new Error(`invalid ipv4 address: ${ip}`);
  }
  const [a, b, c, d] = parts as [number, number, number, number];
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

const BLOCKED_IPV4: Array<{ base: number; bits: number }> = [
  { base: ipv4ToInt("0.0.0.0"), bits: 8 }, // unspecified/current-network; can reach localhost
  { base: ipv4ToInt("127.0.0.0"), bits: 8 }, // loopback
  { base: ipv4ToInt("10.0.0.0"), bits: 8 }, // RFC1918
  { base: ipv4ToInt("100.64.0.0"), bits: 10 }, // shared address space
  { base: ipv4ToInt("172.16.0.0"), bits: 12 }, // RFC1918
  { base: ipv4ToInt("192.168.0.0"), bits: 16 }, // RFC1918
  { base: ipv4ToInt("169.254.0.0"), bits: 16 }, // link-local
  { base: ipv4ToInt("192.0.0.0"), bits: 24 }, // protocol assignments
  { base: ipv4ToInt("192.88.99.0"), bits: 24 }, // deprecated 6to4 relay
  { base: ipv4ToInt("192.0.2.0"), bits: 24 }, // documentation
  { base: ipv4ToInt("198.18.0.0"), bits: 15 }, // benchmarking
  { base: ipv4ToInt("198.51.100.0"), bits: 24 }, // documentation
  { base: ipv4ToInt("203.0.113.0"), bits: 24 }, // documentation
  { base: ipv4ToInt("224.0.0.0"), bits: 4 }, // multicast
  { base: ipv4ToInt("240.0.0.0"), bits: 4 }, // reserved/broadcast
];

/** Exported for direct unit testing of the range math, not just indirectly
 * through assertSafeFetchTarget. */
export function isBlockedIpv4(ip: string): boolean {
  const asInt = ipv4ToInt(ip);
  return BLOCKED_IPV4.some(({ base, bits }) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (asInt & mask) === (base & mask);
  });
}

/** Converts a trailing dotted-decimal IPv4 segment (RFC 4291 SS2.2 case 3,
 * e.g. the "127.0.0.1" in "::ffff:127.0.0.1") into its two proper 16-bit
 * hex groups. Feeding a string like "127.0.0.1" straight into
 * parseInt(g, 16) silently truncates at the first "." and produces a wrong
 * value (0x127) instead of throwing, which is what let IPv4-mapped
 * addresses slip past every check below undetected. */
function ipv4TailToHexGroups(seg: string): [string, string] {
  const octets = seg.split(".").map((o) => Number(o));
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    throw new Error(`invalid embedded ipv4 segment: ${seg}`);
  }
  const [a, b, c, d] = octets as [number, number, number, number];
  const high = ((a << 8) | b) >>> 0;
  const low = ((c << 8) | d) >>> 0;
  return [high.toString(16).padStart(4, "0"), low.toString(16).padStart(4, "0")];
}

/** Maps a raw (":"-split) list of group strings, expanding any trailing
 * dotted-decimal segment into its two hex groups via ipv4TailToHexGroups.
 * Ordinary hex groups never contain ".", so detecting one is unambiguous. */
function expandGroupSegment(raw: string[]): string[] {
  const out: string[] = [];
  for (const g of raw) {
    if (g.includes(".")) {
      out.push(...ipv4TailToHexGroups(g));
    } else {
      out.push(g);
    }
  }
  return out;
}

function expandIpv6Groups(addr: string): string[] {
  const parts = addr.split("::");
  if (parts.length > 2) throw new Error(`invalid ipv6 address: ${addr}`);
  const head = parts[0]
    ? expandGroupSegment(parts[0].split(":").filter((s) => s.length > 0))
    : [];
  const tail =
    parts.length === 2 && parts[1]
      ? expandGroupSegment(parts[1].split(":").filter((s) => s.length > 0))
      : [];
  if (parts.length === 1) {
    if (head.length !== 8) throw new Error(`invalid ipv6 address: ${addr}`);
    return head;
  }
  const fillCount = 8 - head.length - tail.length;
  if (fillCount < 0) throw new Error(`invalid ipv6 address: ${addr}`);
  return [...head, ...Array(fillCount).fill("0"), ...tail];
}

function ipv6ToBigInt(addr: string): bigint {
  const groups = expandIpv6Groups(addr);
  let value = 0n;
  for (const g of groups) value = (value << 16n) | BigInt(parseInt(g === "" ? "0" : g, 16));
  return value;
}

function ipv6InCidr(value: bigint, cidrBase: string, prefixBits: number): boolean {
  const base = ipv6ToBigInt(cidrBase);
  const mask = (~0n << (128n - BigInt(prefixBits))) & ((1n << 128n) - 1n);
  return (value & mask) === (base & mask);
}

/** If `value`'s top 96 bits are all zero (the deprecated IPv4-compatible
 * form, ::/96) or are zero-then-0xffff (the IPv4-mapped form, ::ffff:0:0/96),
 * returns the embedded low-32-bit IPv4 address as a dotted string so it can
 * be checked through isBlockedIpv4. Returns null for any other address. */
function extractEmbeddedIpv4(value: bigint): string | null {
  const top96 = value >> 32n;
  if (top96 !== 0n && top96 !== 0xffffn) return null;
  const low32 = Number(value & 0xffffffffn);
  return [(low32 >>> 24) & 0xff, (low32 >>> 16) & 0xff, (low32 >>> 8) & 0xff, low32 & 0xff].join(".");
}

/** ::1 (loopback), fc00::/7 (unique local), fe80::/10 (link-local), and
 * both IPv4-embedding forms (::ffff:0:0/96 and the deprecated ::/96) --
 * an IPv4-mapped or IPv4-compatible address is exactly as blocked as the
 * IPv4 address it embeds, checked via isBlockedIpv4. Without this, every
 * range above and every RFC1918/loopback/link-local check in isBlockedIpv4
 * was bypassable by writing the same destination as ::ffff:a.b.c.d, since
 * net.isIP() routes any IPv6-syntax string here and this function had no
 * idea those forms existed.
 * Exported for direct unit testing of the range math. */
export function isBlockedIpv6(ip: string): boolean {
  let value: bigint;
  try {
    value = ipv6ToBigInt(ip);
  } catch {
    return true; // can't parse it confidently -- fail closed
  }
  if (value === 1n) return true; // ::1
  const embeddedIpv4 = extractEmbeddedIpv4(value);
  if (embeddedIpv4 !== null) return isBlockedIpv4(embeddedIpv4);
  // Only ordinary global unicast is eligible. Tunnel and documentation
  // prefixes are excluded because they can conceal a different destination.
  if (!ipv6InCidr(value, "2000::", 3)) return true;
  if (ipv6InCidr(value, "2001::", 23)) return true;
  if (ipv6InCidr(value, "2001:db8::", 32)) return true;
  if (ipv6InCidr(value, "2002::", 16)) return true;
  return false;
}

function isBlockedAddress(address: string, family: number): boolean {
  return family === 4 ? isBlockedIpv4(address) : family === 6 ? isBlockedIpv6(address) : true;
}

/** A resolver is just "given a hostname, return the addresses it maps to."
 * The real implementation calls node:dns/promises. Tests inject a fake one
 * so the guard's *logic* can be proven without needing a real DNS server
 * that can be made to answer differently on successive queries -- which is
 * exactly the rebinding scenario this exists to catch. */
export type AddressResolver = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

async function defaultResolve(hostname: string): Promise<Array<{ address: string; family: number }>> {
  return lookup(hostname, { all: true });
}

/**
 * Test-only escape hatch, hard-gated so it cannot function as a callable
 * bypass in the published package. Real handler calls have no path to this
 * regardless -- it is an explicitly named export that a *test file* calls
 * directly, to let its own local mock HTTP servers (127.0.0.1 on an
 * OS-assigned ephemeral port, a different one each run) through the guard
 * without weakening it for anything else.
 *
 * Both functions throw unless process.env.VITEST is exactly "true" -- the
 * marker vitest itself sets on every worker process, confirmed empirically
 * rather than assumed (a quick throwaway test printed process.env.VITEST
 * under a real `vitest run`). This is deliberately narrower than the more
 * common NODE_ENV==="test" convention: other tools set NODE_ENV=test for
 * unrelated reasons, so that check alone would activate in more contexts
 * than intended. VITEST is vitest's own internal signal that vitest itself
 * is the process running right now, which is a much smaller, harder to
 * accidentally-satisfy set of circumstances -- and it will never be true
 * in a consumer's real deployment of the published package, since nothing
 * about running this MCP server sets it.
 *
 * These functions are exported from src/common.ts (not moved into a test
 * file) because assertSafeFetchTarget needs a single shared place to check
 * against, and that place has to live in the same module as the guard
 * itself. The gate is what keeps that necessity from also being a hole.
 */
const testAllowedHosts = new Set<string>();

function assertRunningUnderVitest(fnName: string): void {
  if (process.env.VITEST !== "true") {
    throw new Error(
      `${fnName} is test-only and is inert outside a real vitest run (process.env.VITEST !== "true"). ` +
        "If you are seeing this from an application that depends on this package, this function was " +
        "never meant to be called outside this repo's own test suite.",
    );
  }
}

export function __allowFetchTargetForTests(hostPort: string): void {
  assertRunningUnderVitest("__allowFetchTargetForTests");
  testAllowedHosts.add(hostPort);
}

export function __clearFetchTargetAllowlistForTests(): void {
  assertRunningUnderVitest("__clearFetchTargetAllowlistForTests");
  testAllowedHosts.clear();
}

export async function assertSafeFetchTarget(
  rawUrl: string,
  resolve: AddressResolver = defaultResolve,
): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeFetchTargetError(`not a valid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeFetchTargetError(`scheme not allowed: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeFetchTargetError("URL credentials are not allowed");
  }
  if (testAllowedHosts.has(parsed.host)) {
    return;
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  const kind = net.isIP(hostname);
  if (kind !== 0) {
    if (isBlockedAddress(hostname, kind)) {
      throw new UnsafeFetchTargetError(`blocked address range: ${hostname}`);
    }
    return; // literal IP: nothing left to resolve, nothing to re-check later
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await resolve(hostname);
  } catch (err) {
    throw new UnsafeFetchTargetError(
      `could not resolve host: ${hostname} (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  for (const { address, family } of addresses) {
    if (isBlockedAddress(address, family)) {
      throw new UnsafeFetchTargetError(`${hostname} resolves to a blocked address range (${address})`);
    }
  }
}

/**
 * Builds a Node-style `lookup(hostname, options, callback)` function suitable
 * for an undici Agent's `connect.lookup`. This is the connect-time half of
 * the guard: whatever address this returns is the address the socket
 * connects to, in the same call, so there is no gap between "checked" and
 * "used" for an attacker's DNS server to exploit.
 *
 * Node calls this with `options.all` set for the modern Happy-Eyeballs path;
 * both the array form and the single-address legacy form are handled.
 */
export function makeGuardedLookup(resolve: AddressResolver = defaultResolve) {
  return function guardedLookup(
    hostname: string,
    options: { all?: boolean },
    callback: (
      err: Error | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ): void {
    resolve(hostname)
      .then((addresses) => {
        for (const { address, family } of addresses) {
          if (isBlockedAddress(address, family)) {
            callback(
              new UnsafeFetchTargetError(
                `${hostname} resolves to a blocked address range at connect time (${address})`,
              ),
              "",
            );
            return;
          }
        }
        const first = addresses[0];
        if (!first) {
          callback(new Error(`no addresses resolved for ${hostname}`), "");
          return;
        }
        if (options.all) {
          callback(null, addresses);
        } else {
          callback(null, first.address, first.family);
        }
      })
      .catch((err) => callback(err instanceof Error ? err : new Error(String(err)), ""));
  };
}

/** Shared dispatcher for the production path (real DNS). Tests build their
 * own Agent with an injected resolver rather than using this one, so a
 * rebinding scenario can be simulated deterministically. */
const guardedAgent = new Agent({ connect: { lookup: makeGuardedLookup() } });

async function readBodyWithLimit(
  response: UndiciResponse,
  maxBytes: number,
  controller: AbortController,
): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader && Number(contentLengthHeader) > maxBytes) {
    controller.abort();
    throw new Error(`response exceeds ${maxBytes} byte limit (Content-Length: ${contentLengthHeader})`);
  }
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      controller.abort();
      throw new Error(`response exceeds ${maxBytes} byte limit`);
    }
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}

const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
const MAX_REDIRECTS = 5;

/** Fetch JSON with bounded redirects and a hard response-body limit. */
export async function fetchJson(
  url: string,
  timeoutMs = 10_000,
  maxBytes = DEFAULT_MAX_RESPONSE_BYTES,
): Promise<unknown> {
  markRemote();
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError("maxBytes must be a positive safe integer");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let target = url;
    for (let redirects = 0; ; redirects += 1) {
      await assertSafeFetchTarget(target);
      const response = await undiciFetch(target, {
        headers: { Accept: ACCEPT_HEADER },
        signal: controller.signal,
        dispatcher: guardedAgent,
        redirect: "manual",
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) throw new Error(`redirect is missing Location (${target})`);
        if (redirects >= MAX_REDIRECTS) throw new Error(`too many redirects (${target})`);
        target = new URL(location, target).href;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status} ${response.statusText} (${target})`);
      }
      const text = await readBodyWithLimit(response, maxBytes, controller);
      return JSON.parse(text);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * SHA-256 over canonicalized UTF-8 bytes:
 *   - normalize line endings to LF
 *   - strip a single trailing newline
 * Matches the rule defined in the AI Evidence Format and Prompt
 * Provenance specifications.
 */
export function canonicalSha256(content: string): string {
  let normalized = content.replace(/\r\n/g, "\n");
  if (normalized.endsWith("\n")) {
    normalized = normalized.slice(0, -1);
  }
  const hex = createHash("sha256").update(normalized, "utf8").digest("hex");
  return `sha256:${hex}`;
}

export function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/**
 * SHA-256 over canonical JSON of a parsed value: sorted object keys,
 * no whitespace, UTF-8. This is the **structural** hash convention used
 * across the Kinetic Gain implementation stack (procurement-decision-api,
 * aeo-validator-service, aeo-graph-explorer-rs, hash-attestation-rs).
 *
 * Distinct from `canonicalSha256()` above, which hashes a *text content*
 * string after line-ending normalization (the AI Evidence / Prompt
 * Provenance convention).
 *
 * Identical JSON values produce identical hashes regardless of how the
 * input was originally serialised:
 *   { "foo": 1, "bar": 2 }  and  { "bar": 2, "foo": 1 }  -> same hash.
 */
export function canonicalJsonSha256(value: unknown): string {
  const canonical = canonicalJson(value);
  const hex = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `sha256:${hex}`;
}

/** Canonical JSON: sorted keys, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    // JSON.stringify of a non-finite number is "null" — preserve that.
    if (!Number.isFinite(value)) return "null";
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts = keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k]));
    return "{" + parts.join(",") + "}";
  }
  // undefined / symbol / function — JSON doesn't carry them; treat as null.
  return "null";
}

const UNSAFE_INTEGER = "integer exceeds the safe range (2^53 - 1); send it as a string";
const OUT_OF_RANGE = "number is too large or too small for a JSON double; send it as a string";

/** Number literals in JSON text, as written. Strings are skipped, so digits inside one do not count. */
function* numberTokens(json: string): Generator<string> {
  for (let i = 0; i < json.length; i++) {
    if (json[i] === '"') {
      for (i++; i < json.length && json[i] !== '"'; i++) if (json[i] === "\\") i++;
    } else if (/[-\d]/.test(json[i]!)) {
      const start = i;
      while (/[-+.\deE]/.test(json[i + 1] ?? "")) i++;
      yield json.slice(start, i + 1);
    }
  }
}

/**
 * Reason a value cannot be hashed or compared faithfully, or null. Integers
 * beyond 2^53 lose digits when JSON is parsed, and a number too large for a
 * double becomes Infinity, so two different documents could share one hash.
 * Pass the raw text where there is one: it also shows a number that parsing
 * turned into a harmless-looking 0 or 1.
 */
export function unsafeNumberReason(value: unknown, rawText?: string): string | null {
  for (const token of rawText === undefined ? [] : numberTokens(rawText)) {
    const number = Number(token);
    const [mantissa = ""] = token.split(/e/i);
    if (!Number.isFinite(number) || (number === 0 && /[1-9]/.test(mantissa))) return OUT_OF_RANGE;
    if (Number.isInteger(number) && mantissa === token && /[1-9]/.test(mantissa.split(".")[1] ?? "")) {
      return "number has more digits than a JSON double holds; send it as a string";
    }
  }
  const pending: unknown[] = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "number" && !Number.isFinite(item)) return OUT_OF_RANGE;
    if (typeof item === "number" && Number.isInteger(item) && !Number.isSafeInteger(item)) return UNSAFE_INTEGER;
    if (typeof item === "object" && item !== null) {
      for (const child of Object.values(item)) pending.push(child);
    }
  }
  return null;
}

/**
 * Whether Node was started on this module. `arg` is argv[1]: a file, a link that
 * npm made, a path without its extension, or a package folder.
 */
export function isEntryPoint(arg: string | undefined, moduleUrl: string): boolean {
  if (!arg) return false;
  try {
    return realpathSync(createRequire(moduleUrl).resolve(resolve(arg))) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

/**
 * Drops an English plural ending. The result is a key, not a word: compare it
 * only with another key ("theory" and "theories" both give "theori").
 */
export function pluralKey(word: string): string {
  let key = word;
  if (key.length > 3 && !/(?:ss|us|is)$/.test(key)) key = key.replace(/(?<=ss|x|ch|sh)es$|s$/, "");
  return key.length > 4 ? key.replace(/e$/, "").replace(/y$/, "i") : key;
}

/** Bytes of standard base64 (line breaks and missing padding allowed), or null when the text is anything else. */
export function decodeBase64(text: string): Buffer | null {
  const compact = text.replace(/[\r\n]/g, "");
  const bytes = Buffer.from(compact, "base64");
  // Buffer.from skips what it cannot read, so compare with its own encoding.
  const canonical = bytes.toString("base64");
  return compact === canonical || compact === canonical.replaceAll("=", "") ? bytes : null;
}

/** Milliseconds for an ISO date-time with an explicit offset, or null. */
export function parseInstant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const zone = match[7]!;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const offsetHour = zone === "Z" ? 0 : Number(zone.slice(1, 3));
  const offsetMinute = zone === "Z" ? 0 : Number(zone.slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]! ||
      hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** Milliseconds for a date-time with an offset, or for an ISO date (2026-01-31) at midnight UTC, or null. */
export function parseDateOrInstant(value: unknown): number | null {
  return typeof value === "string" ? parseInstant(value) ?? parseInstant(value + "T00:00:00Z") : null;
}

/** Letters and digits only, for spotting a different case or separator. */
export const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Whether `a` becomes `b` with at most `max` single-character edits. */
export function withinEdits(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]! <= max;
}

/** An ID for a well-known path, percent-encoded. A blank or invisible ID would name a file nobody can publish. */
export function pathId(id: string): string {
  if (!id.trim() || /\p{C}/u.test(id)) throw new TypeError("ID must not be blank or contain control or invisible characters");
  return encodeURIComponent(id);
}

/** Origin to fetch a well-known file from. Plain HTTP is left to the destination check in fetchJson. */
export function fetchOrigin(origin: string): string {
  return wellKnownOrigin(origin, ["https:", "http:"]);
}

/** Origin for a well-known URL: HTTPS scheme, host and port only. */
export function wellKnownOrigin(origin: string, protocols = ["https:"]): string {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new TypeError("origin must be an absolute HTTPS origin URL");
  }
  if (
    !protocols.includes(parsed.protocol) || parsed.username || parsed.password ||
    /[^/]/.test(parsed.pathname) || /[?#]/.test(origin)
  ) {
    throw new TypeError(`origin must be an ${protocols.includes("http:") ? "HTTP or HTTPS" : "HTTPS"} origin without credentials, path, query, or fragment`);
  }
  return parsed.origin;
}

export function errorJson(error: string, details: Record<string, unknown> = {}): string {
  return pretty({ error, ...details });
}
