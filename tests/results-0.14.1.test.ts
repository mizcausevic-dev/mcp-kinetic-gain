/** Regression tests for wrong or misleading results fixed in 0.14.1. */
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { unsafeNumberReason } from "../src/common.js";
import { buildServer } from "../src/server.js";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const client = new Client({ name: "results", version: "1.0.0" }, { capabilities: {} });

beforeAll(async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([buildServer().connect(b), client.connect(a)]);
});
afterAll(() => client.close());

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as Array<{ text: string }>)[0]!.text;
  let out: any = text;
  try { out = JSON.parse(text); } catch { /* plain error text */ }
  return { isError: r.isError === true, out };
}

describe("numbers that JSON parsing cannot hold", () => {
  const unsafe = [["rounded integer", 2 ** 53], ["negative rounded integer", -(2 ** 60)], ["overflow", JSON.parse("1e400")]] as const;

  it.each(unsafe)("audit checks say cannot verify: %s", async (_label, n) => {
    const base = (await call("audit_event_compose", { event_id: 1, kind: "other", source: "s" })).out;
    const event = { ...base, payload: { n } };
    const chain = (await call("audit_chain_verify", { events: [event] })).out;
    expect(chain).toMatchObject({ valid: null, checked: 0, first_break_at: null });
    expect(chain.reason).toMatch(/cannot verify event #1/);
    const inspected = (await call("audit_event_inspect", { event })).out;
    expect(inspected.self_consistent).toBeNull();
    expect(inspected.reason).toMatch(/cannot verify/);
  });

  it.each(unsafe)("compose, hash and verify refuse: %s", async (_label, n) => {
    expect((await call("audit_event_compose", { event_id: 1, kind: "other", source: "s", payload: { n } })).isError).toBe(true);
    expect((await call("attestation_canonical_hash", { body: { n } })).isError).toBe(true);
    const v = fixture("jcs-rfc8785-v1.json");
    const out = (await call("attestation_verify", { attestation: v.attestation, body: { n }, public_key: v.public_key_hex })).out;
    expect(out.ok).toBeNull();
    expect(out.reason).toMatch(/cannot verify/);
    const drift = (await call("suite_doc_drift", { before: { n }, after: { n: 1 } })).out;
    expect(drift.drifted).toBeNull();
    expect(drift.reason).toMatch(/cannot compare/);
  });

  it("compose refuses an unsafe event_id", async () => {
    expect((await call("audit_event_compose", { event_id: 2 ** 53, kind: "other", source: "s" })).isError).toBe(true);
  });

  const card = {
    decision_card_version: "0.1", decision_id: "D-1", issued_at: "2026-01-01T00:00:00Z",
    buyer: { name: "b", type: "agency" }, decision: { status: "approved" }, subject: { vendor_name: "v" }, rationale: "r",
    signatures: [{ signer: "s", signed_at: "2026-01-01T00:00:00Z" }],
  };
  it.each(["1e-400", "0.99999999999999999999"])("signature_check reads the raw text: %s", async (raw) => {
    const text = JSON.stringify(card).replace(/}$/, `,"criteria":{"rubric":[{"id":"a","result":"pass","weight":${raw}}]}}`);
    const { isError, out } = await call("decision_card_signature_check", { document_json: text });
    expect(isError).toBe(true);
    expect(out.error).toMatch(/JSON double/);
  });
  it.each(["9007199254740993", "9007199254740991.4", "1e400", "-1e400", "1e-400"])("the helper flags %s in raw text", (raw) => {
    const text = `{"a\\"1":[${raw}]}`;
    expect(unsafeNumberReason(JSON.parse(text), text)).toBeTruthy();
  });
  it.each(["0", "-0.0", "1.0", "0.1", "1e3", "1.5e3", "9007199254740991"])("the helper accepts %s in raw text", (raw) => {
    const text = `{"1e400 \\" 1e400":[${raw}]}`;
    expect(unsafeNumberReason(JSON.parse(text), text)).toBeNull();
  });
  it("accepts ordinary numbers in the raw text", async () => {
    const text = JSON.stringify(card).replace('"r"', '"serial 9007199254740993"');
    expect((await call("decision_card_signature_check", { document_json: text })).out.expected_canonical_hash).toMatch(/^sha256:/);
  });
});

describe("attestation envelopes", () => {
  const v = fixture("jcs-rfc8785-v1.json");
  const args = { attestation: v.attestation, body: v.body, public_key: v.public_key_hex };

  it("refuses a small-order key that signs everything", async () => {
    const identity = Uint8Array.from([1, ...Array(31).fill(0)]);
    const signature = Buffer.concat([identity, Buffer.alloc(32)]).toString("base64");
    const body = { any: "body" };
    const hash = (await call("attestation_canonical_hash", { body })).out.hash;
    const attestation = { algorithm: "ed25519", signed_hash: hash, signature, key_url: "https://a.example/k", signed_at: "2026-01-01T00:00:00Z" };
    const out = (await call("attestation_verify", { attestation, body, public_key: Buffer.from(identity).toString("hex") })).out;
    expect(out.ok).toBe(false);
  });
  it.each([["junk characters", (s: string) => "!!" + s], ["trailing text", (s: string) => s + "=="], ["url alphabet", () => "-_".repeat(43)]])(
    "refuses base64 with %s", async (_label, change) => {
      const attestation = { ...v.attestation, signature: change(v.attestation.signature) };
      expect((await call("attestation_verify", { ...args, attestation })).out).toMatchObject({ ok: false, reason: "invalid_base64_signature" });
    });
  it("accepts wrapped base64", async () => {
    const s = v.attestation.signature as string;
    const attestation = { ...v.attestation, signature: s.slice(0, 40) + "\n" + s.slice(40) };
    expect((await call("attestation_verify", { ...args, attestation })).out.ok).toBe(true);
  });

  it("inspect accepts a good envelope", async () => {
    expect((await call("attestation_inspect", { attestation: v.attestation })).out).toMatchObject({ valid_envelope: true, problems: [] });
  });
  it.each([
    ["algorithm", "rsa"], ["signed_hash", "sha256:00"], ["signature", "AAAA"], ["signature", "not base64!"],
    ["key_url", "not a url"], ["signed_at", "yesterday"], ["hash_profile", "other"],
  ])("inspect reports a bad %s", async (field, value) => {
    const { out } = await call("attestation_inspect", { attestation: { ...v.attestation, [field]: value } });
    expect(out.valid_envelope).toBe(false);
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]).toContain(field);
  });
});

describe("disclosure artifact input", () => {
  const empty = "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const document_json = JSON.stringify({
    disclosure_version: "0.1", disclosure_id: "d", created_at: "2026-01-01T00:00:00Z", student: { id: "s" },
    assignment: { id: "a", title: "t", course_id: "c" }, ai_used: false, artifact_hash: empty,
    signed_by_student: true, student_signature_at: "2026-01-01T00:00:00Z",
  });
  const verify = (rest: object) => call("disclosure_verify_artifact_hash", { document_json, ...rest });

  it("refuses two artifacts at once", async () => {
    const r = await verify({ candidate_text: "a", candidate_bytes_base64: "" });
    expect(r.isError).toBe(true);
  });
  it("refuses text that is not base64 instead of hashing nothing", async () => {
    const r = await verify({ candidate_bytes_base64: "!!!!" });
    expect(r).toMatchObject({ isError: true, out: { error: "invalid_base64" } });
  });
  it("labels an empty binary artifact as raw bytes", async () => {
    expect((await verify({ candidate_bytes_base64: "" })).out).toMatchObject({ ok: true, mode: "raw_bytes" });
  });
});
