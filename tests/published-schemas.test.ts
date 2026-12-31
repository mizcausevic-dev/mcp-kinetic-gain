import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { describe, expect, it, vi } from "vitest";

import { runValidate } from "../src/cli.js";
import { publishedSchemas, type SpecKey } from "../src/published-schemas.js";
import * as schemas from "../src/schemas.js";
import { handlers } from "../src/server.js";
import { toolDescriptors } from "../src/tools.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/specs", import.meta.url));

const VALIDATORS: Record<SpecKey, { safeParse(doc: unknown): { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } } }> = {
  aeo: schemas.aeoDocumentSchema,
  promptProvenance: schemas.promptProvenanceSchema,
  agentCard: schemas.agentCardSchema,
  aiEvidence: schemas.aiEvidenceSchema,
  aiIncidentCard: schemas.aiIncidentCardSchema,
};

type Json = any;

function examples(key: SpecKey): Array<[string, Json]> {
  return readdirSync(join(FIXTURES, key)).map((file) => [
    file,
    JSON.parse(readFileSync(join(FIXTURES, key, file), "utf8")),
  ]);
}

function example(key: SpecKey, file: string): Json {
  return JSON.parse(readFileSync(join(FIXTURES, key, file), "utf8"));
}

function edit(doc: Json, path: string, value: unknown): Json {
  const copy = structuredClone(doc);
  const keys = path.split(".");
  const last = keys.pop()!;
  const parent = keys.reduce((node, key) => node[key], copy);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return copy;
}

/** Break every member of the document in every way its JSON type allows. */
function* mutations(node: Json, path: string[] = []): Generator<[string, string, unknown]> {
  const at = path.join(".");
  if (Array.isArray(node)) {
    if (node.length > 0) {
      yield* mutations(node[0], [...path, "0"]);
      yield [at, "duplicate", [node[0], node[0]]];
    }
    yield [at, "empty", []];
  } else if (node && typeof node === "object") {
    for (const key of Object.keys(node)) {
      yield [[...path, key].join("."), "delete", undefined];
      yield* mutations(node[key], [...path, key]);
    }
    yield [[...path, "zz_unknown"].join("."), "add", 1];
  } else if (typeof node === "string") {
    yield [at, "blank", ""];
    yield [at, "junk", "jUnk ~"];
    yield [at, "number", 7];
    yield [at, "null", null];
  } else if (typeof node === "number") {
    yield [at, "negative", -5];
    yield [at, "huge fraction", 1e9 + 0.5];
    yield [at, "string", "1"];
  } else if (typeof node === "boolean") {
    yield [at, "flip", !node];
    yield [at, "string", "true"];
  } else {
    yield [at, "string", ""];
  }
}

describe.each(Object.keys(VALIDATORS) as SpecKey[])("%s against its published schema", (key) => {
  const schema = publishedSchemas[key];
  const ajv = new Ajv2020({ strict: false });
  addFormatsModule.default(ajv);
  const conforms = ajv.compile(schema);

  it("accepts every official example unchanged", () => {
    for (const [file, doc] of examples(key)) {
      const result = VALIDATORS[key].safeParse(doc);
      expect(result.error?.issues ?? [], file).toEqual([]);
      expect((result as { data?: unknown }).data, file).toEqual(doc);
    }
  });

  it("gives the published schema's verdict on every mutated example", () => {
    const missed: string[] = [];
    const extra = new Set<string>();
    let rejected = 0;
    for (const [file, doc] of examples(key)) {
      for (const [path, kind, value] of mutations(doc)) {
        const mutated = edit(doc, path, value);
        const expected = conforms(mutated);
        const actual = VALIDATORS[key].safeParse(mutated).success;
        if (!expected) rejected++;
        if (!expected && actual) missed.push(`${file}: ${path} ${kind}`);
        if (expected && !actual) extra.add(`${path} ${kind}`);
      }
    }
    expect(rejected).toBeGreaterThan(50);
    expect(missed).toEqual([]);
    expect([...extra].sort()).toEqual([]);
  });

  it("requires every top-level required field and the declared version", () => {
    const [, doc] = examples(key)[0]!;
    for (const field of schema.required as string[]) {
      const result = VALIDATORS[key].safeParse(edit(doc, field, undefined));
      expect(result.success, field).toBe(false);
      expect(result.error!.issues.map((issue) => issue.path.join("."))).toContain(field);
    }
    const versionField = (schema.required as string[])[0]!;
    expect(versionField).toMatch(/_version$/);
    for (const version of ["banana", "0.10", "1.0", 0.1]) {
      expect(VALIDATORS[key].safeParse(edit(doc, versionField, version)).success).toBe(false);
    }
  });
});

describe("issue reporting", () => {
  it("rejects the evidence document that used to pass, naming each field", () => {
    let doc = example("aiEvidence", "supporting-citation.json");
    doc = edit(doc, "evidence_version", "banana");
    doc = edit(doc, "verification.content_hash", "x");
    doc = edit(doc, "retrieval.confidence", 42);
    doc = edit(doc, "source.fetched_at", "never");
    const result = schemas.aiEvidenceSchema.safeParse(doc);
    expect(result.error!.issues.map((issue) => issue.path.join(".")).sort()).toEqual([
      "evidence_version", "retrieval.confidence", "source.fetched_at", "verification.content_hash",
    ]);
  });

  it("uses numeric array positions and names unknown keys", () => {
    const doc = edit(example("aeo", "aeo-product.json"), "claims.0.bogus", 1);
    const [issue] = schemas.aeoDocumentSchema.safeParse(doc).error!.issues;
    expect(issue!.path).toEqual(["claims", 0]);
    expect(issue!.message).toBe('unrecognized key "bogus"');
  });

  it("reports a non-object document instead of throwing", () => {
    for (const schema of Object.values(VALIDATORS)) {
      for (const doc of [undefined, null, [], "x", 1]) expect(schema.safeParse(doc).success).toBe(false);
    }
  });

  it("caps the issue count", () => {
    const doc = edit(example("aeo", "aeo-product.json"), "claims", Array(1_000).fill({}));
    const { issues } = schemas.aeoDocumentSchema.safeParse(doc).error!;
    expect(issues).toHaveLength(101);
    expect(issues.at(-1)!.message).toMatch(/more schema errors not shown/);
  });

  it("stays fast on large hostile arrays and strings", () => {
    const incident = example("aiIncidentCard", "aviation-maintenance-synthetic.json");
    const aeo = example("aeo", "aeo-product.json");
    const cases: Array<[SpecKey, Json]> = [
      ["aiIncidentCard", edit(incident, "incident.categories", Array.from({ length: 100_000 }, (_, i) => `r${i}`))],
      ["aiIncidentCard", edit(incident, "affected.versions", Array.from({ length: 100_000 }, (_, i) => `v${i}`))],
      ["aiIncidentCard", edit(incident, "aviation_profile.adrep_category_refs", Array.from({ length: 90_000 }, (_, i) => ({ a: i })))],
      ["aeo", edit(aeo, "claims", Array(300_000).fill({}))],
      ["aeo", edit(aeo, "claims.0.id", `${"a-".repeat(450_000)}!`)],
      ["aeo", edit(aeo, "entity.id", `http://${"a@".repeat(450_000)} `)],
      ["agentCard", edit(example("agentCard", "sre-incident-agent.json"), "agent.version", `1.1.1-${"+".repeat(900_000)}\n`)],
    ];
    const started = performance.now();
    for (const [key, doc] of cases) VALIDATORS[key].safeParse(doc);
    // Quadratic handling of any one of these takes tens of seconds.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("partial checks", () => {
  const aup = {
    aup_version: "0.1", policy_id: "p1", policy_name: "P", version: "1.0.0",
    scope: { type: "school", institution_id: "i" },
    permitted_use: { permitted_roles: ["edit"], assistance_extent_max: "minor" },
    disclosure_requirements: { required_when: "always", signature_required: true },
    published_by: { name: "n" }, published_at: "2020-01-01T00:00:00Z",
  };
  const withWindow = (effective_at: string, expires_at?: string) =>
    schemas.classroomAupSchema.safeParse({ ...aup, effective_at, expires_at }).success;

  it("compares the AUP window as instants, not as text", () => {
    // Later as text, earlier as an instant.
    expect(withWindow("2026-09-01T00:00:00Z", "2026-09-01T01:00:00+05:00")).toBe(false);
    // Earlier as text, later as an instant.
    expect(withWindow("2026-09-01T01:00:00+05:00", "2026-09-01T00:00:00Z")).toBe(true);
    // The same instant written two ways.
    expect(withWindow("2026-09-01T00:00:00Z", "2026-09-01T05:00:00+05:00")).toBe(false);
    expect(withWindow("2026-09-01T00:00:00Z")).toBe(true);
  });

  it("requires AUP window timestamps to be ISO date-times with an offset", () => {
    for (const bad of ["", "2027-09-01", "2027-09-01T00:00:00", "2027-09-01 00:00:00Z", "2027-02-30T00:00:00Z"]) {
      expect(withWindow("2026-09-01T00:00:00Z", bad), bad).toBe(false);
      expect(withWindow(bad, "2030-09-01T00:00:00Z"), bad).toBe(false);
    }
  });

  const HASH = "a".repeat(64);
  const attestation = {
    algorithm: "ed25519", signing_key_id: "k", signed_at: "2026-01-01T00:00:00Z",
  };
  const card = {
    claims_card_version: "0.1",
    claim: { claim_id: "c", policy_id: "p", claimant_ref: "r", claim_type: "auto", filed_at: "2026-01-01T00:00:00Z" },
    decision: { outcome: "approve", reasons: ["r"], rule_refs: [], coverage: { covered: true, amount: 1, currency: "USD" } },
    evidence_bundle: {
      sources: [{ source_id: "s", source_type: "document", content_hash: HASH, retrieval_confidence: 1, synthesis_role: "primary" }],
      model: { model_id: "m", model_version: "1", provider: "p" }, synthesis_method: "m",
    },
    governance: { underwriting_rules_version: "1", jurisdiction: "US", regulatory_refs: [], human_in_loop: true, reviewer_ref: null },
    disclaimer: "Synthetic test card, not a real decision.",
  };

  it.each([
    [0, null, true], [7, HASH, true], [7, null, false], [0, HASH, false],
    [7, "Z".repeat(64), false], [7, "A".repeat(64), false],
  ])("Claims Card chain_index %s with predecessor %s: %s", (chain_index, prev_card_hash, ok) => {
    const link = { ...attestation, chain_index, prev_card_hash };
    expect(schemas.unsignedClaimsCardSchema.safeParse({ ...card, attestation: link }).success).toBe(ok);
    const signed = { ...link, card_hash: HASH, signature: "b".repeat(128) };
    expect(schemas.claimsCardSchema.safeParse({ ...card, attestation: signed }).success).toBe(ok);
  });
});

describe("coverage is stated", () => {
  const FULL = ["agent_card_validate", "ai_evidence_validate", "incident_validate", "prompt_provenance_validate"];

  it("labels every *_validate result and description", async () => {
    const tools = toolDescriptors.filter((tool) => tool.name.endsWith("_validate"));
    expect(tools).toHaveLength(11);
    for (const { name, description } of tools) {
      const full = FULL.includes(name);
      const args = name === "claims_card_validate" ? { document: {} } : { document_json: "{}" };
      const out = JSON.parse(await handlers[name]!(args as never));
      expect(out, name).toMatchObject({ valid: false, coverage: full ? "published schema" : "partial" });
      expect(description, name).toMatch(full ? /published v0\.1 JSON Schema/ : /^Partial check of .*not the full specification\./);
    }
    const valid = JSON.parse(await handlers.ai_evidence_validate!({
      document_json: JSON.stringify(example("aiEvidence", "supporting-citation.json")),
    } as never));
    expect(valid).toMatchObject({ valid: true, coverage: "published schema" });
  });

  it("marks a partial pass in the CLI and leaves a full pass unmarked", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kg-coverage-"));
    let text = "";
    const out = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => { text += String(chunk); return true; }) as never);
    try {
      writeFileSync(join(dir, "partial.json"), JSON.stringify({
        decision_card_version: "0.1", decision_id: "D", issued_at: "2026-01-01T00:00:00Z", buyer: { name: "b", type: "agency" },
        decision: { status: "approved" }, subject: { vendor_name: "v" }, rationale: "r",
      }));
      writeFileSync(join(dir, "full.json"), JSON.stringify(example("aeo", "aeo-product.json")));
      expect(await runValidate([join(dir, "partial.json"), join(dir, "full.json")])).toBe(0);
    } finally {
      out.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
    expect(text).toMatch(/partial\.json \[AI Procurement Decision Card\] \(partial check\)/);
    expect(text).toMatch(/full\.json \[AEO Protocol\]\n/);
  });
});
