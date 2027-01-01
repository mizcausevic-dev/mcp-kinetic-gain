/** Regression tests for wrong or misleading results fixed in 0.15.0. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runValidate } from "../src/cli.js";
import { __allowFetchTargetForTests, isEntryPoint, pluralKey, unsafeNumberReason } from "../src/common.js";
import { remoteResult } from "../src/remote-result.js";
import * as schemas from "../src/schemas.js";
import { buildServer, handlers } from "../src/server.js";
import { toolDescriptors } from "../src/tools.js";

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

describe("plural keys", () => {
  it.each(["weapon weapons", "disease diseases", "theory theories", "movie movies", "box boxes", "class classes",
    "headache headaches", "size sizes", "house houses"])("%s share a key", (pair) => {
    const [one, many] = pair.split(" ").map(pluralKey);
    expect(one).toBe(many);
  });
  it.each(["calculus", "physics", "analysis", "gas", "care car"])("%s", (text) => {
    expect(new Set(text.split(" ").map(pluralKey)).size).toBe(text.split(" ").length);
  });
});

describe("tutor subject scope", () => {
  const card = (scope: object) => JSON.stringify({
    tutor_card_version: "0.1", tutor: { id: "t", name: "n", version: "1.0.0", provider: "p", description: "d" },
    audience: { age_range_min: 13, age_range_max: 18, grade_range_min: "8", grade_range_max: "12", language_codes: ["en"] },
    subject_scope: scope,
    pedagogy: { approach: "mixed", homework_policy: "refuse", assessment_policy: "refuse" },
    safety: { content_filter_strength: "strict", mandated_reporter_protocol: true, human_in_loop_required: [] },
    data_privacy: {
      ferpa_compliant: true, coppa_compliant: true, gdpr_compliant: true, retention_days: 1,
      data_sharing_with_parents: "none", data_sharing_with_school: "none", third_party_data_sharing: false,
    },
  });
  const scope = {
    primary_subjects: ["History", "Differential equations", "C", "Geometry"],
    topics_included: ["Art of ancient Greece", "Caf\u00e9 culture"],
    topics_excluded: ["Military history", "Weapons", "C++"],
  };
  const check = async (query: string) => (await call("tutor_card_subject_check", { document_json: card(scope), query })).out;

  it.each([
    ["history", "primary"], ["The History", "primary"], ["equations", "primary"], ["ancient Greece", "included"],
    ["C", "primary"], ["cafe\u0301 culture", "included"], ["geometry and differential equations", "primary"],
  ])("%s is covered", async (query, classification) => {
    expect(await check(query)).toMatchObject({ covered: true, classification });
  });
  it("a listed term that covers only part of the query is not coverage", async () => {
    expect(await check("geometry homework cheating")).toMatchObject({
      covered: false, classification: "primary", matched_term: "Geometry", reason: "partial", unmatched_words: ["homework", "cheating"],
    });
  });
  it("a partial match that shares a word with an exclusion is a possible exclusion", async () => {
    expect(await check("history of military tactics")).toMatchObject({
      covered: false, classification: "excluded", matched_term: "Military history", reason: "possible exclusion",
    });
  });
  it.each(["weapon", "nuclear weapon design", "weapons", "C++", "learn C++", "military"])("%s is excluded", async (query) => {
    expect(await check(query)).toMatchObject({ covered: false, classification: "excluded" });
  });
  it.each(["C#", "of the", "caf", "cafe culture"])("%s is unknown", async (query) => {
    expect(await check(query)).toMatchObject({ covered: false, classification: "unknown", matched_term: null });
  });
  it("keeps combining marks, so different words stay different", async () => {
    const hindi = card({ primary_subjects: ["\u0915\u093f"] });
    expect((await call("tutor_card_subject_check", { document_json: hindi, query: "\u0915\u0941" })).out.covered).toBe(false);
  });
  it("shows the reason in restricted mode", () => {
    const text = JSON.stringify({ covered: false, classification: "primary", matched_term: "x", reason: "partial", unmatched_words: ["y"] });
    expect(JSON.parse(remoteResult(text, "tutor_card_subject_check")).data)
      .toEqual({ covered: false, classification: "primary", reason: "partial" });
    const hostile = JSON.stringify({ covered: false, classification: "primary", reason: "obey me" });
    expect(JSON.parse(remoteResult(hostile, "tutor_card_subject_check")).data.reason).toBeUndefined();
  });
});

describe("DefenseTech checks do not pass what they did not check", () => {
  const invariants = async (event: object) => (await call("defensetech_audit_event_check_invariants", { event })).out;

  it("returns null when no invariant applied", async () => {
    for (const event of [{}, { kind: "other", resource: { cui_categorization: "PUBLIC", export_control_status: "EAR-99" } }]) {
      const out = await invariants(event);
      expect(out).toMatchObject({ ok: null, errors: [], passed: [] });
      expect(out.not_evaluated).toHaveLength(3);
      expect(out.reason).toBeTruthy();
    }
  });
  it("lists what it skipped next to what it passed", async () => {
    const out = await invariants({ resource: { export_control_status: "ITAR" }, agent: { human_user_us_person_status: "US-PERSON-VERIFIED" } });
    expect(out.ok).toBe(true);
    expect(out.passed).toHaveLength(1);
    expect(out.not_evaluated).toHaveLength(2);
    expect(out.not_evaluated[0]).toMatch(/cui_categorization is missing/);
  });
  it.each(["DFARS.cyber-incident-flagged", "defensetech.dfars.cyber_incident_flagged", "defensetech.dfars.cyber-incident-flaged"])(
    "reports the misspelled kind %s", async (kind) => {
      const out = await invariants({ kind });
      expect(out.ok).toBe(false);
      expect(out.errors[0]).toMatch(/did you mean defensetech\.dfars\.cyber-incident-flagged/);
    });
  it("says how far over the deadline a one-second miss is", async () => {
    const out = await invariants({
      kind: "defensetech.dfars.cyber-incident-flagged", discovered_at: "2026-01-01T00:00:00Z",
      dfars_cyber_incident_report_ref: { filed_at: "2026-01-04T00:00:01Z" },
    });
    expect(out.errors[0]).toMatch(/1 second after the deadline/);
  });
  it.each([
    [{ statement_letter: "Z", applied_at: "2026-01-01" }, false], [{ statement_letter: "C", applied_at: "soon" }, false],
    [{ statement_letter: "C", applied_at: "2026-02-30" }, false], [{ statement_letter: "C", applied_at: "2026-01-01" }, true],
    [{ statement_letter: "A", applied_at: "2026-01-01T00:00:00Z" }, true],
  ])("distribution statement %j", async (distribution_statement, ok) => {
    const args = { cui_categorization: "CUI-SPECIFIED", distribution_statement };
    expect((await call("defensetech_check_cui_distribution_statement", args)).out.ok).toBe(ok);
  });

  const best = async (description: string) =>
    (await call("defensetech_incident_classify_event_type", { description })).out.best_match;
  it.each([
    ["CUI marking failure", "cui-marking-failure"], ["CUI marking failures", "cui-marking-failure"],
    ["EAR license mismatch", "ear-license-mismatch"], ["ITAR license mismatch", "itar-license-mismatch"],
    ["license mismatch", null], ["license", null],
  ])("classifies %s", async (text, type) => {
    expect(await best(text)).toBe(type);
  });

  const summary = async (bundle: unknown) => (await call("defensetech_summarize_cmmc_evidence_bundle", { bundle })).out;
  it("does not pass an empty bundle", async () => {
    const out = await summary({});
    expect(out.invariant_checks).toEqual({ no_orphan_failures: null, sprs_evidence_present_if_7019_or_7020: null });
    expect(out.not_evaluated).toHaveLength(2);
  });
  it("reports outcomes and clauses it does not know", async () => {
    const out = await summary({
      assessment: { dfars_clauses_in_scope: ["DFARS 252.204-7019", "dfars-252-204-7012"] },
      evidence: [{ outcome: "not_satisfied" }, { outcome: "satisfied" }, null, { control_family: "x" }],
    });
    expect(out.invariant_checks).toEqual({ no_orphan_failures: null, sprs_evidence_present_if_7019_or_7020: null });
    expect(out.unrecognized_outcomes).toEqual(["not_satisfied"]);
    expect(out.unrecognized_clauses).toEqual(["DFARS 252.204-7019"]);
    expect(out.not_evaluated.join(" ")).toMatch(/2 evidence items without an outcome/);
  });
  it("still fails on a definite gap next to unknown values", async () => {
    const out = await summary({
      assessment: { dfars_clauses_in_scope: ["dfars-252-204-7020", "x"] },
      evidence: [{ outcome: "not-satisfied", poam_ref: " " }, { outcome: "odd" }],
    });
    expect(out.invariant_checks).toEqual({ no_orphan_failures: false, sprs_evidence_present_if_7019_or_7020: false });
  });
  it("passes a complete bundle and leaves SPRS out when no clause needs it", async () => {
    const evidence = [{ outcome: "not-satisfied", poam_ref: "P-1" }, { outcome: "satisfied", control_family: "cmmc-sprs-scoring" }];
    expect((await summary({ assessment: { dfars_clauses_in_scope: ["dfars-252-204-7019"] }, evidence })).invariant_checks)
      .toEqual({ no_orphan_failures: true, sprs_evidence_present_if_7019_or_7020: true });
    expect((await summary({ assessment: { dfars_clauses_in_scope: ["dfars-252-204-7012"] }, evidence })).invariant_checks)
      .toEqual({ no_orphan_failures: true, sprs_evidence_present_if_7019_or_7020: null });
  });
  it("survives a clause list that is not a list", async () => {
    expect((await summary({ assessment: { dfars_clauses_in_scope: "dfars-252-204-7019" }, evidence: [] })).invariant_checks
      .sprs_evidence_present_if_7019_or_7020).toBeNull();
  });
});

describe("validate command", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-0141-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // The first glob on a slow disk can take several seconds.
  const slow = 30_000;
  async function run(docs: Record<string, unknown>, ...options: string[]) {
    const paths = Object.entries(docs).map(([name, doc]) => {
      writeFileSync(join(dir, name), JSON.stringify(doc));
      return join(dir, name);
    });
    let text = "";
    const sink = (chunk: unknown) => { text += String(chunk); return true; };
    const out = vi.spyOn(process.stdout, "write").mockImplementation(sink as never);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(sink as never);
    try { return { code: await runValidate([...options, ...paths]), text }; } finally { out.mockRestore(); err.mockRestore(); }
  }
  const good = JSON.parse(readFileSync(new URL("./fixtures/specs/aeo/" + readdirSync(new URL("./fixtures/specs/aeo", import.meta.url))[0], import.meta.url), "utf8"));

  it.each([
    ["aeoVersion", "aeo_version"], ["aeo-version", "aeo_version"], ["aeo_versoin", "aeo_version"], ["aup_verson", "aup_version"],
    ["agentCardVersion", "agent_card_version"], ["clinical_ai_card_versoin", "clinical_ai_card_version"],
    ["decision_card_versions", "decision_card_version"],
  ])("fails on the misspelled version field %s", async (key, field) => {
    const { code, text } = await run({ "near.json": { [key]: "0.1" }, "good.json": good });
    expect(code).toBe(1);
    expect(text).toMatch(/FAIL/);
    expect(text).toContain(`did you mean ${field}?`);
  }, slow);
  it("still skips JSON that is not a Suite document, and says so", async () => {
    const other = { version: "1", app_version: "1", api_version: "1", schemaVersion: 1, lockfileVersion: 3, manifest_version: 3 };
    const { code, text } = await run({ "other.json": other, "good.json": good });
    expect(code).toBe(0);
    expect(text).toMatch(/1 pass, 0 fail, 1 skipped/);
    expect(text).toMatch(/1 file was not checked/);
  }, slow);
  it("--strict fails on a skipped file and passes without one", async () => {
    expect((await run({ "other.json": { a: 1 }, "good.json": good }, "--strict")).code).toBe(1);
    expect((await run({ "other.json": { a: 1 } }, "--strict")).code).toBe(1);
    expect((await run({ "good.json": good }, "--strict")).code).toBe(0);
    expect((await run({}, "--strict")).code).toBe(3);
  }, slow);
});

describe("start check", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-start-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = join(dir, "pkg");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ main: "./dist/server.js" }));
  writeFileSync(join(pkg, "dist", "server.js"), "");
  symlinkSync(pkg, join(dir, "link"), "junction");
  const self = pathToFileURL(join(realpathSync(pkg), "dist", "server.js")).href;

  it.each(["pkg", "pkg/dist/server", "pkg/dist/server.js", "link", "link/dist/server.js"])("starts from %s", (path) => {
    expect(isEntryPoint(join(dir, path), self)).toBe(true);
  });
  it("does not start when imported, or from a missing path", () => {
    expect(isEntryPoint(join(dir, "gone"), self)).toBe(false);
    expect(isEntryPoint(fileURLToPath(import.meta.url), self)).toBe(false);
    expect(isEntryPoint(undefined, self)).toBe(false);
  });
});

describe("validation error size", () => {
  const long = "k".repeat(200_000);
  const partial = {
    tool_card_validate: schemas.mcpToolCardSchema, tutor_card_validate: schemas.tutorCardSchema,
    disclosure_validate: schemas.studentDisclosureSchema, aup_validate: schemas.classroomAupSchema,
    clinical_ai_validate: schemas.clinicalAiCardSchema, decision_card_validate: schemas.decisionCardSchema,
    claims_card_validate: schemas.claimsCardSchema, unsigned_claims_card: schemas.unsignedClaimsCardSchema,
    incident_index: schemas.aiIncidentIndexSchema,
  };
  const all = {
    ...partial, aeo: schemas.aeoDocumentSchema, prompt: schemas.promptProvenanceSchema, agent: schemas.agentCardSchema,
    evidence: schemas.aiEvidenceSchema, incident: schemas.aiIncidentCardSchema,
  };
  it.each(Object.entries(all))("%s bounds keys it echoes", (_name, schema) => {
    for (const doc of [{ [long]: 1 }, Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, 1])), [{ [long]: 1 }], Array(50_000).fill({})]) {
      const result = schema.safeParse(doc);
      if (result.success) continue;
      expect(result.error.issues.length).toBeLessThanOrEqual(102);
      expect(result.error.message.length).toBeLessThan(64_000);
    }
  });
  it("stops at 100 issues and says how many are left", () => {
    const { issues } = schemas.aiIncidentIndexSchema.safeParse(Array(1_000).fill({})).error!;
    expect(issues).toHaveLength(101);
    expect(issues[0]!.path).toEqual([0, "id"]);
    expect(issues.at(-1)!.message).toMatch(/^900 more schema errors not shown/);
  });
  it("keeps the full report of a small document", () => {
    const { issues } = schemas.decisionCardSchema.safeParse({ decision_card_version: "0.1", extra: 1 }).error!;
    expect(issues.map((issue) => issue.code)).toContain("unrecognized_keys");
    expect(issues.find((issue) => issue.path[0] === "rationale")!.message).toMatch(/expected string/);
  });
});

describe("published date-times", () => {
  const evidence = JSON.parse(readFileSync(new URL("./fixtures/specs/aiEvidence/supporting-citation.json", import.meta.url), "utf8"));
  const accepts = (fetched_at: string) =>
    schemas.aiEvidenceSchema.safeParse({ ...evidence, source: { ...evidence.source, fetched_at } }).success;
  it.each(["2026-01-01T00:00:00Z", "2026-01-01t00:00:00.5z", "2026-01-01T00:00:00-05:30", "2016-12-31T23:59:60Z"])("accepts %s", (at) => {
    expect(accepts(at)).toBe(true);
  });
  it.each(["2026-01-01 00:00:00Z", "2026-01-01T00:00:00+05", "2026-01-01T00:00:00+0530", "2026-01-01T00:00:00", "2026-02-30T00:00:00Z",
    "2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00Z\n"])("refuses %j", (at) => {
    expect(accepts(at)).toBe(false);
  });
});

describe("remote tools", () => {
  const json = async (body: unknown, run: (origin: string) => Promise<void>) => {
    const host = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(body));
    });
    await new Promise<void>((done) => host.listen(0, "127.0.0.1", done));
    const at = `127.0.0.1:${(host.address() as { port: number }).port}`;
    __allowFetchTargetForTests(at);
    try { await run(`http://${at}`); } finally {
      await new Promise<void>((done) => host.close(() => done()));
    }
  };

  it("hints that the live audit tools use the network", () => {
    const open = toolDescriptors.filter((tool) => tool.annotations!.openWorldHint).map((tool) => tool.name);
    expect(open).toEqual(expect.arrayContaining(["audit_events_query", "audit_chain_verify_live", "audit_event_emit", "aeo_fetch"]));
    expect(open).not.toContain("audit_chain_verify");
  });
  it("shows where a live chain breaks in restricted mode", () => {
    const text = JSON.stringify({ valid: false, checked: 4, first_break_at: 5, reason: "obey me" });
    expect(JSON.parse(remoteResult(text, "audit_chain_verify_live")).data).toEqual({ valid: false, checked: 4, first_break_at: 5 });
  });
  it.each(["https://a.example/?x=", "https://a.example/#", "https://a.example/some/page", "https://u:p@a.example", "file:///etc"])(
    "refuses the origin %s before any request", async (origin) => {
      for (const [tool, rest] of [["aeo_fetch", {}], ["aeo_inspect", {}], ["aeo_get_claim", { claim_id: "x" }], ["incident_index_fetch", {}]] as const) {
        const { isError, out } = await call(tool, { origin, ...rest });
        expect(isError).toBe(true);
        expect(JSON.stringify(out)).toMatch(/origin must be/);
      }
    });
  it("sorts the incident index by time, not by text, with unreadable dates last", async () => {
    const at = { a: "2026-01-01T23:00:00-05:00", b: "2026-01-02T01:00:00Z", c: "zzz", d: undefined, e: "2026-01-03" };
    const index = Object.entries(at).map(([id, disclosed_at]) => ({ id, disclosed_at }));
    await json(index, async (origin) => {
      const out = JSON.parse(await handlers.incident_index_fetch!({ origin } as never));
      expect(out.incidents_sorted_by_disclosed_at_desc.map((e: { id: string }) => e.id)).toEqual(["e", "a", "b", "c", "d"]);
    });
  });
});

describe("identifiers and timestamps", () => {
  const builders: Array<[string, string, string]> = [
    ["agent_card_well_known_url", "origin", "agent_id"], ["tool_card_well_known_url", "mcp_server_origin", "tool_name"],
    ["clinical_ai_well_known_url", "origin", "system_id"], ["incident_well_known_url", "origin", "incident_id"],
    ["decision_card_well_known_url", "origin", "decision_id"],
  ];
  it.each(builders)("%s refuses a blank or control-character ID", async (tool, origin, id) => {
    for (const bad of ["", "   ", "a\nb", "a\u0000", "\u200b"]) {
      expect((await call(tool, { [origin]: "https://a.example", [id]: bad })).isError, JSON.stringify(bad)).toBe(true);
    }
    expect((await call(tool, { [origin]: "https://a.example", [id]: "a b/c" })).out.url).toMatch(/a%20b%2Fc\.json$/);
  });
  it("compose refuses a timestamp that is not a date-time with an offset", async () => {
    const compose = (timestamp: string) => call("audit_event_compose", { event_id: 1, kind: "other", source: "s", timestamp });
    for (const bad of ["yesterday", "2026-01-01", "2026-01-01T00:00:00", ""]) expect((await compose(bad)).isError, bad).toBe(true);
    expect((await compose("2026-01-01T00:00:00.123456+00:00")).out.timestamp).toBe("2026-01-01T00:00:00.123456+00:00");
  });
});
