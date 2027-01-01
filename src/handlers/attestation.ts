/**
 * Attestation tools — verify ed25519 signatures over Kinetic Gain Suite
 * documents using the canonical-hash convention.
 *
 * Same wire format as `hash-attestation-rs`:
 *   {
 *     "algorithm":   "ed25519",
 *     "signed_hash": "sha256:<hex>",
 *     "signature":   "<base64>",
 *     "key_url":     "https://acme.example/keys/aeo",
 *     "signed_at":   "2026-05-15T00:00:00Z"
 *   }
 *
 * v0.2 envelopes add "hash_profile": "jcs-rfc8785-v1" and sign the ASCII prefix
 * `hash-attestation/v2`, a NUL byte, then RFC 8785 JSON of the other five fields.
 *
 * For v0.1 the signature is over the UTF-8 bytes of `signed_hash` (the hash string,
 * not the raw hash bytes). The verifier recomputes the canonical-JSON
 * hash of the body and matches it against `signed_hash` before checking
 * the signature.
 *
 * v0.6.0 is verify-only — signing requires a private key, which we don't
 * want loaded inside an MCP server's process.
 */
import { verifyAsync } from "@noble/ed25519";

import { canonicalJson, canonicalJsonSha256, decodeBase64, parseInstant, pretty, unsafeNumberReason } from "../common.js";

const JCS_PROFILE = "jcs-rfc8785-v1";

interface Attestation {
  hash_profile?: string;
  algorithm: string;
  signed_hash: string;
  signature: string;
  key_url: string;
  signed_at: string;
}

/**
 * Compute the canonical-JSON hash of an arbitrary value. Returns the same
 * hash `hash-attestation-rs::canonical_hash` produces for the same input.
 */
export async function handleAttestationCanonicalHash(args: {
  body: unknown;
}): Promise<string> {
  if (args.body === undefined || args.body === null) {
    return pretty({ error: "`body` is required" });
  }
  const unsafe = unsafeNumberReason(args.body);
  if (unsafe) return pretty({ error: `body ${unsafe}` });
  const hash = canonicalJsonSha256(args.body);
  return pretty({ hash });
}

/**
 * Verify an Attestation envelope against a body + an ed25519 public key.
 *
 * Public key is accepted as either raw 32-byte hex or base64. The
 * signature in the envelope is always base64.
 */
export async function handleAttestationVerify(args: {
  attestation: unknown;
  body: unknown;
  public_key: string;
}): Promise<string> {
  const att = parseAttestation(args.attestation);
  if ("error" in att) return pretty(att);

  if (att.algorithm !== "ed25519") {
    return pretty({
      ok: false,
      reason: `unsupported algorithm: ${att.algorithm}`,
    });
  }

  if (args.body === undefined || args.body === null) {
    return pretty({ ok: false, reason: "`body` is required" });
  }

  if (att.hash_profile !== undefined && att.hash_profile !== JCS_PROFILE) {
    return pretty({ ok: false, reason: `unsupported hash_profile: ${att.hash_profile}` });
  }
  const unsafe = unsafeNumberReason(args.body);
  if (unsafe) return pretty({ ok: null, reason: `cannot verify: body ${unsafe}` });

  const actual = canonicalJsonSha256(args.body);
  if (actual !== att.signed_hash) {
    return pretty({
      ok: false,
      reason: "hash_mismatch",
      expected: att.signed_hash,
      actual,
    });
  }

  const signatureBytes = decodeBase64(att.signature);
  if (!signatureBytes) return pretty({ ok: false, reason: "invalid_base64_signature" });
  if (signatureBytes.length !== 64) {
    return pretty({
      ok: false,
      reason: "wrong_signature_length",
      bytes: signatureBytes.length,
    });
  }

  let publicKeyBytes: Uint8Array;
  try {
    publicKeyBytes = decodePublicKey(args.public_key);
  } catch (err) {
    return pretty({
      ok: false,
      reason: "invalid_public_key",
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  const messageBytes = new TextEncoder().encode(
    att.hash_profile === undefined
      ? att.signed_hash
      : "hash-attestation/v2\0" + canonicalJson({
          algorithm: att.algorithm,
          hash_profile: att.hash_profile,
          signed_hash: att.signed_hash,
          key_url: att.key_url,
          signed_at: att.signed_at,
        }),
  );
  let ok: boolean;
  try {
    // The RFC 8032 rules. The library default also accepts small-order keys, which can sign any message.
    ok = await verifyAsync(signatureBytes, messageBytes, publicKeyBytes, { zip215: false });
  } catch (err) {
    return pretty({
      ok: false,
      reason: "verify_threw",
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  if (!ok) return pretty({ ok: false, reason: "bad_signature" });
  return pretty({
    ok: true,
    signature_valid_for_supplied_key: true,
    key_identity_verified: false,
    // v0.1 signs only the hash, so its key_url and signed_at can be altered.
    metadata_signed: att.hash_profile !== undefined,
    key_url: att.key_url,
    signed_at: att.signed_at,
  });
}

/**
 * Pretty-print an Attestation envelope with shape checks. Useful for
 * "what's in this .sig.json file?" conversations.
 */
export async function handleAttestationInspect(args: {
  attestation: unknown;
}): Promise<string> {
  const att = parseAttestation(args.attestation);
  if ("error" in att) return pretty(att);

  const signature = decodeBase64(att.signature);
  const problems = [
    att.algorithm === "ed25519" ? "" : "algorithm must be ed25519",
    att.hash_profile === undefined || att.hash_profile === JCS_PROFILE ? "" : `hash_profile must be ${JCS_PROFILE} when present`,
    /^sha256:[0-9a-f]{64}$/.test(att.signed_hash) ? "" : "signed_hash must be sha256: and 64 lowercase hex digits",
    signature?.length === 64 ? "" : "signature must be base64 of 64 bytes",
    URL.canParse(att.key_url) ? "" : "key_url must be an absolute URL",
    parseInstant(att.signed_at) !== null ? "" : "signed_at must be an ISO date-time with an offset",
  ].filter(Boolean);

  return pretty({
    valid_envelope: problems.length === 0,
    problems,
    algorithm: att.algorithm,
    hash_profile: att.hash_profile ?? null,
    signed_hash: att.signed_hash,
    signed_at: att.signed_at,
    key_url: att.key_url,
    signature_length_bytes: signature?.length ?? null,
  });
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function parseAttestation(raw: unknown): Attestation | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "`attestation` must be an object" };
  }
  const a = raw as Record<string, unknown>;
  for (const key of ["algorithm", "signed_hash", "signature", "key_url", "signed_at"]) {
    if (typeof a[key] !== "string" || (a[key] as string).length === 0) {
      return { error: `attestation.${key} must be a non-empty string` };
    }
  }
  if (a.hash_profile !== undefined && typeof a.hash_profile !== "string") {
    return { error: "attestation.hash_profile must be a string when present" };
  }
  return {
    ...(a.hash_profile === undefined ? {} : { hash_profile: a.hash_profile as string }),
    algorithm: a.algorithm as string,
    signed_hash: a.signed_hash as string,
    signature: a.signature as string,
    key_url: a.key_url as string,
    signed_at: a.signed_at as string,
  };
}

/** Accept the public key as 64-char hex (32 bytes) or as base64. */
function decodePublicKey(raw: string): Uint8Array {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      out[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  const bytes = decodeBase64(raw);
  if (!bytes) throw new Error("expected 64 hex digits or base64");
  if (bytes.length !== 32) {
    throw new Error(`expected 32-byte public key; got ${bytes.length}`);
  }
  return bytes;
}
