/**
 * AI Claims Decision Card (InsurTech) — 12th Suite spec.
 *
 * Tools for the buyer/insurer-side claims-adjudication artifact defined at
 * github.com/mizcausevic-dev/ai-claims-decision-card-spec (v0.1). Detection
 * key is `claims_card_version` (distinct from the procurement Decision Card's
 * `decision_card_version`).
 *
 *   claims_card_validate  — structural validity + first-failing-check reason
 *   claims_card_inspect   — structured summary
 *   claims_card_sign      — canonical SHA-256 (attestation-excluded) for offline ed25519 signing
 *   claims_card_chain     — link a card to its predecessor (chain_index + prev_card_hash)
 *
 * All four take the card as a parsed object (`document` / `card`), never a
 * JSON string, and use only Node built-ins (crypto). Zero new dependencies.
 */
import { createHash } from "node:crypto";

import { canonicalJson, pretty, unsafeNumberReason } from "../common.js";
import { claimsCardSchema, coverageOf, unsignedClaimsCardSchema } from "../schemas.js";

const HEX64 = /^[0-9a-f]{64}$/;

type AnyRecord = Record<string, any>;

// ---------------------------------------------------------------------------
// claims_card_validate
// ---------------------------------------------------------------------------
export async function handleClaimsCardValidate(args: { document: AnyRecord }): Promise<string> {
  const d = args?.document;
  const parsed = claimsCardSchema.safeParse(d);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") || "document";
    return pretty({ valid: false, coverage: coverageOf(claimsCardSchema), reason: `${path}: ${issue?.message ?? "invalid Claims Decision Card"}` });
  }

  return pretty({
    valid: true,
    coverage: coverageOf(claimsCardSchema),
    claims_card_id: parsed.data.claim.claim_id,
    version: parsed.data.claims_card_version,
  });
}

// ---------------------------------------------------------------------------
// claims_card_inspect
// ---------------------------------------------------------------------------
export async function handleClaimsCardInspect(args: { document: AnyRecord }): Promise<string> {
  const d = args?.document ?? {};
  const prev = d.attestation?.prev_card_hash;
  return pretty({
    claims_card_version: d.claims_card_version,
    claim_id: d.claim?.claim_id,
    claim_type: d.claim?.claim_type,
    outcome: d.decision?.outcome,
    covered: d.decision?.coverage?.covered,
    coverage_amount: d.decision?.coverage?.amount,
    coverage_currency: d.decision?.coverage?.currency,
    evidence_count: d.evidence_bundle?.sources?.length ?? 0,
    model_id: d.evidence_bundle?.model?.model_id,
    jurisdiction: d.governance?.jurisdiction,
    human_in_loop: d.governance?.human_in_loop,
    chain_index: d.attestation?.chain_index,
    has_predecessor: prev !== null && prev !== undefined,
    attestation_signed_at: d.attestation?.signed_at,
    disclaimer_present: typeof d.disclaimer === "string" && d.disclaimer.length > 0,
  });
}

// ---------------------------------------------------------------------------
// claims_card_sign
// ---------------------------------------------------------------------------
// Hash and signature are outputs. Validate every other required field before hashing.
// The hash covers everything else in the card, chain fields included.
export async function handleClaimsCardSign(args: { document: AnyRecord }): Promise<string> {
  const d = args?.document;
  if (d === null || typeof d !== "object" || Array.isArray(d)) {
    return pretty({ error: "`document` must be a JSON object" });
  }
  if (!unsignedClaimsCardSchema.safeParse(d).success) {
    return pretty({ error: "Invalid unsigned Claims Decision Card" });
  }
  // Deep-clone, then strip the attestation fields that are downstream of the hash.
  const clone = JSON.parse(JSON.stringify(d)) as AnyRecord;
  if (clone.attestation && typeof clone.attestation === "object") {
    delete clone.attestation.card_hash;
    delete clone.attestation.signature;
  }
  const unsafe = unsafeNumberReason(clone);
  if (unsafe) return pretty({ error: `document ${unsafe}` });
  const canonical = canonicalJson(clone);
  const card_hash = createHash("sha256").update(canonical, "utf8").digest("hex");
  return pretty({
    card_hash,
    algorithm: "SHA-256",
    canonical_length: canonical.length,
    note: "Sign card_hash offline with ed25519. Set attestation.card_hash and attestation.signature to the results.",
  });
}

// ---------------------------------------------------------------------------
// claims_card_chain
// ---------------------------------------------------------------------------
export async function handleClaimsCardChain(args: {
  card: AnyRecord;
  prev_card_hash: string;
  prev_chain_index: number;
}): Promise<string> {
  const { card, prev_card_hash, prev_chain_index } = args ?? {};

  if (typeof prev_card_hash !== "string" || !HEX64.test(prev_card_hash)) {
    return pretty({ error: "`prev_card_hash` must be a 64-char lowercase hex string" });
  }
  if (!Number.isInteger(prev_chain_index) || prev_chain_index < 0) {
    return pretty({ error: "`prev_chain_index` must be an integer >= 0" });
  }
  if (card === null || typeof card !== "object" || Array.isArray(card)) {
    return pretty({ error: "`card` must be a JSON object" });
  }

  // Any earlier hash or signature is void once the chain fields change.
  const { card_hash: _hash, signature: _signature, ...kept } =
    card.attestation && typeof card.attestation === "object" && !Array.isArray(card.attestation) ? card.attestation : {};
  const chained = {
    ...card,
    attestation: { ...kept, chain_index: prev_chain_index + 1, prev_card_hash },
  };
  const check = unsignedClaimsCardSchema.safeParse(chained);
  const issue = check.success ? undefined : check.error.issues[0];

  return pretty({
    chain_index: chained.attestation.chain_index,
    prev_card_hash,
    ready_for_signing: check.success,
    ...(issue ? { reason: `${issue.path.join(".") || "card"}: ${issue.message}` } : {}),
    card: chained,
    note: check.success
      ? "Pass `card` to claims_card_sign to compute card_hash."
      : "Fix `reason` first. claims_card_sign rejects an incomplete card.",
  });
}
