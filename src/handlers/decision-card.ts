import { coverageOf, decisionCardSchema, type DecisionCard } from "../schemas.js";
import { canonicalJsonSha256, fetchJson, pretty, unsafeNumberReason, wellKnownOrigin } from "../common.js";

const WELL_KNOWN_PREFIX = "/.well-known/decisions/";

export function decisionCardWellKnownUrl(origin: string, decision_id: string): string {
  return wellKnownOrigin(origin) + WELL_KNOWN_PREFIX + encodeURIComponent(decision_id) + ".json";
}

async function loadCard(args: {
  url?: string;
  document_json?: string;
}): Promise<DecisionCard> {
  if (args.document_json) return decisionCardSchema.parse(JSON.parse(args.document_json));
  if (args.url) return decisionCardSchema.parse(await fetchJson(args.url));
  throw new Error("must provide either `url` or `document_json`");
}

export async function handleDecisionCardWellKnownUrl(args: {
  origin: string;
  decision_id: string;
}): Promise<string> {
  return pretty({ url: decisionCardWellKnownUrl(args.origin, args.decision_id) });
}

export async function handleDecisionCardFetch(args: { url: string }): Promise<string> {
  const card = decisionCardSchema.parse(await fetchJson(args.url));
  return pretty(card);
}

export async function handleDecisionCardValidate(args: { document_json: string }): Promise<string> {
  try {
    const card = decisionCardSchema.parse(JSON.parse(args.document_json));
    return pretty({
      valid: true,
      coverage: coverageOf(decisionCardSchema),
      decision_id: card.decision_id,
      status: card.decision.status,
      buyer: card.buyer.name,
      buyer_type: card.buyer.type,
      vendor: card.subject.vendor_name,
      product: card.subject.product_name ?? null,
      documents_reviewed: card.subject.documents_reviewed?.length ?? 0,
      has_conditions: (card.conditions?.length ?? 0) > 0,
      condition_count: card.conditions?.length ?? 0,
      is_public: card.publication?.is_public ?? false,
    });
  } catch (err) {
    return pretty({ valid: false, coverage: coverageOf(decisionCardSchema), reason: err instanceof Error ? err.message : String(err) });
  }
}

export async function handleDecisionCardInspect(args: {
  url?: string;
  document_json?: string;
}): Promise<string> {
  const card = await loadCard(args);

  // Pull out the most procurement-useful summary
  const rubricSummary = card.criteria?.rubric
    ? {
        total_criteria: card.criteria.rubric.length,
        pass: card.criteria.rubric.filter((r) => r.result === "pass").length,
        pass_with_condition: card.criteria.rubric.filter((r) => r.result === "pass-with-condition").length,
        partial: card.criteria.rubric.filter((r) => r.result === "partial").length,
        fail: card.criteria.rubric.filter((r) => r.result === "fail").length,
        n_a: card.criteria.rubric.filter((r) => r.result === "n/a").length,
      }
    : null;

  const reviewed_types = card.subject.documents_reviewed
    ? Array.from(new Set(card.subject.documents_reviewed.map((d) => d.type)))
    : [];

  return pretty({
    decision_card_version: card.decision_card_version,
    decision_id: card.decision_id,
    issued_at: card.issued_at,
    buyer: {
      name: card.buyer.name,
      type: card.buyer.type,
      jurisdiction: card.buyer.jurisdiction ?? null,
      category: card.buyer.category ?? null,
    },
    decision: {
      status: card.decision.status,
      scope: card.decision.scope ?? null,
      effective_from: card.decision.effective_from ?? null,
      effective_until: card.decision.effective_until ?? null,
    },
    subject: {
      vendor: card.subject.vendor_name,
      product: card.subject.product_name ?? null,
      vendor_id: card.subject.vendor_id ?? null,
      documents_reviewed_count: card.subject.documents_reviewed?.length ?? 0,
      reviewed_document_types: reviewed_types,
    },
    rubric_summary: rubricSummary,
    conditions_count: card.conditions?.length ?? 0,
    signatures_count: card.signatures?.length ?? 0,
    has_appeals: card.appeals !== undefined,
    is_public: card.publication?.is_public ?? false,
    history_event_count: card.history?.length ?? 0,
    withdrawn: card.decision.status === "withdrawn",
  });
}

// ---------------------------------------------------------------------------
// v0.6.0 — Decision Intelligence preview tools (mirror procurement-decision-api
// and policy-as-code-engine logic at preview scale).
// ---------------------------------------------------------------------------

/**
 * Given a rubric, infer the right `decision.status`. Mirrors
 * `procurement-decision-api.rubric.infer_status()`.
 *
 *   any fail              -> "rejected-with-remediation"
 *   any partial / p-w-c   -> "approved-with-conditions"
 *   all pass              -> "approved"
 *   empty / all n/a       -> "pending"
 */
export async function handleDecisionCardInferStatus(args: {
  rubric: unknown;
}): Promise<string> {
  if (!Array.isArray(args.rubric)) {
    return pretty({ error: "`rubric` must be an array" });
  }
  if (args.rubric.length === 0) {
    return pretty({ status: "pending", reason: "empty rubric" });
  }
  const validResults = new Set(["pass", "pass-with-condition", "partial", "fail", "n/a"]);
  for (const [index, row] of args.rubric.entries()) {
    if (
      typeof row !== "object" ||
      row === null ||
      Array.isArray(row) ||
      typeof row.id !== "string" ||
      row.id.length === 0 ||
      !validResults.has(row.result)
    ) {
      return pretty({ error: `rubric[${index}] requires a non-empty id and a supported result` });
    }
  }
  const results = args.rubric.map((r) => r.result);
  if (results.some((r) => r === "fail")) {
    return pretty({ status: "rejected-with-remediation", reason: "at least one `fail`" });
  }
  if (results.some((r) => r === "partial" || r === "pass-with-condition")) {
    return pretty({
      status: "approved-with-conditions",
      reason: "at least one `partial` or `pass-with-condition`",
    });
  }
  if (results.some((r) => r === "pass")) {
    return pretty({ status: "approved", reason: "all results pass or n/a" });
  }
  return pretty({ status: "pending", reason: "all results are n/a" });
}

/** Read-only deny preview. Positive decisions require the live policy engine's
 * identity, scope, expiry, and trusted-buyer-attestation checks. */
export async function handleDecisionCardToPolicyBundle(args: {
  document_json?: string;
  url?: string;
}): Promise<string> {
  const card = await loadCard(args);
  const status = card.decision.status;
  const vendor = card.subject.vendor_name;
  const decision_id = card.decision_id;
  const source = `decision-card:${decision_id}`;

  const rejectStatuses = new Set([
    "rejected",
    "rejected-with-remediation",
    "withdrawn",
    "expired",
    "pending",
  ]);

  if (rejectStatuses.has(status)) {
    return pretty({
      preview_only: true,
      enforceable: false,
      bundle_id: `decision-card-${decision_id}`,
      source,
      policies: [
        {
          id: `${decision_id}__${status}`,
          description: `Vendor "${vendor}" is ${status}; all requests denied.`,
          default_effect: "deny",
          rules: [{ id: `${status}-deny`, effect: "deny", when_kind: "always" }],
        },
      ],
    });
  }

  if (status === "approved" || status === "approved-with-conditions") {
    throw new Error(pretty({
      error: "positive_decision_requires_live_policy_engine",
      decision_id,
      status,
      authorization_granted: false,
      detail: "A card status alone cannot authorize use. The live policy engine must verify the buyer identity and trusted attestation, vendor scope, allowed action, and effective window before producing an enforceable bundle.",
    }));
  }

  // Unknown status -> deny-all.
  return pretty({
    preview_only: true,
    enforceable: false,
    bundle_id: `decision-card-${decision_id}`,
    source,
    policies: [
      {
        id: `${decision_id}__unknown-status-${status}`,
        description: `Unknown decision.status "${status}"; failing safe.`,
        default_effect: "deny",
        rules: [{ id: "unknown-status-deny", effect: "deny", when_kind: "always" }],
      },
    ],
  });
}

/**
 * Check that a Decision Card carries at least one signature whose hash
 * matches the recomputed canonical hash of the card body (minus the
 * `signatures` block itself). This is the structural check — full
 * cryptographic verification needs `attestation_verify`.
 */
export async function handleDecisionCardSignatureCheck(args: {
  document_json?: string;
  url?: string;
}): Promise<string> {
  // Hash the document as supplied, not the schema-parsed copy.
  const raw = args.document_json ? JSON.parse(args.document_json) : args.url ? await fetchJson(args.url) : undefined;
  if (raw === undefined) throw new Error("must provide either `url` or `document_json`");
  const signatures = decisionCardSchema.parse(raw).signatures ?? [];

  if (signatures.length === 0) {
    return pretty({
      has_signature: false,
      reason: "decision card has no signatures[] block",
    });
  }

  // Compute the canonical hash of the body excluding signatures.
  const { signatures: _omitted, ...bodyWithoutSignatures } = raw as Record<string, unknown>;
  const unsafe = unsafeNumberReason(bodyWithoutSignatures, args.document_json);
  if (unsafe) return pretty({ error: `document ${unsafe}` });
  const expected_hash = canonicalJsonSha256(bodyWithoutSignatures);

  return pretty({
    has_signature: true,
    signature_count: signatures.length,
    signers: signatures.map((s) => ({
      signer: s.signer,
      signed_at: s.signed_at,
      method: s.method ?? null,
      key_uri: s.key_uri ?? null,
      has_signature_value: typeof s.signature_value === "string" && s.signature_value.length > 0,
    })),
    expected_canonical_hash: expected_hash,
    note: "Use `attestation_verify` with a Suite-style attestation envelope for cryptographic verification.",
  });
}
