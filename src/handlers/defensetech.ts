// handlers/defensetech.ts — v0.8.0 DefenseTech tooling extension.
//
// 8 MCP tools wrapping the DefenseTech 6-pack semantics so a Claude
// chat can validate / resolve / classify DefenseTech artifacts directly:
//
//   1. defensetech_vault_resolve_3axis
//   2. defensetech_audit_event_check_invariants
//   3. defensetech_check_dfars_72h_clock
//   4. defensetech_check_cui_distribution_statement
//   5. defensetech_check_itar_us_person
//   6. defensetech_incident_classify_event_type
//   7. defensetech_summarize_cmmc_evidence_bundle
//   8. defensetech_vault_contract_cross_binding_check
//
// No new runtime deps — uses the same pretty() helper as the other handlers.

import { parseDateOrInstant, parseInstant, pluralKey, pretty, squash, withinEdits } from "../common.js";

const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1000;

const USER_STATUSES = [
  "any",
  "us-person-verified",
  "authorized-foreign-person-with-license",
  "secret-clearance",
  "top-secret-clearance",
  "ts-sci-clearance"
] as const;

const SPECIFIED_PLUS = new Set([
  "CUI-SPECIFIED",
  "CUI-SPECIFIED-NOFORN",
  "CONTROLLED-NOFORN",
  "CLASSIFIED-CONFIDENTIAL",
  "CLASSIFIED-SECRET",
  "CLASSIFIED-TOP-SECRET",
  "SCI"
]);

const CUI_TIERS = new Set(["PUBLIC", "CUI-BASIC", ...SPECIFIED_PLUS]);
const EXPORT_TIERS = new Set(["NOT-EXPORT-CONTROLLED", "EAR-99", "EAR-CCL-RESTRICTED", "ITAR"]);

// DoDI 5230.24 statements run from A to F.
function hasDistributionStatement(value: any): boolean {
  return typeof value?.statement_letter === "string" && /^[A-F]$/.test(value.statement_letter) && parseDateOrInstant(value.applied_at) !== null;
}

const CYBER_INCIDENT_KIND = "defensetech.dfars.cyber-incident-flagged";

function looksLikeCyberIncident(kind: unknown): boolean {
  if (typeof kind !== "string" || kind.length > 256) return false;
  const text = squash(kind);
  return text.includes("cyberincidentflagged") || withinEdits(text, squash(CYBER_INCIDENT_KIND), 2);
}

const CMMC_OUTCOMES = new Set(["satisfied", "partially-satisfied", "not-satisfied", "not-applicable", "planned-poam"]);

const KNOWN_INCIDENT_EVENT_TYPES = [
  "dfars-72-hour-cyber-incident",
  "cui-spillage-detected",
  "cui-marking-failure",
  "cui-mishandling-on-unauthorized-system",
  "itar-deemed-export-violation",
  "itar-license-mismatch",
  "ear-license-mismatch",
  "ear-entity-list-screening-failure",
  "foreign-person-unauthorized-access",
  "foreign-person-access-attempt-blocked",
  "classified-environment-ai-misuse",
  "scif-policy-violation-detected",
  "nispom-insider-threat-flag",
  "personnel-clearance-status-change-mishandling",
  "cmmc-l2-l3-readiness-gap-discovered",
  "cmmc-poam-open-finding-related-failure",
  "sprs-self-assessment-discrepancy",
  "ai-generated-classified-marking-error",
  "ai-tool-supply-chain-compromise-detected",
  "ai-tool-update-introduced-non-conformance",
  "ai-output-on-unverified-us-person-system",
  "third-party-shared-responsibility-incident"
];

// --- 1. 3-axis vault resolver ---
export async function handleDefensetechVaultResolve3axis(args: {
  contract: any;
  tuple: { cui: string; export_control: string; foreign_person: string };
}): Promise<string> {
  const ax = args.contract?.axis_policies;
  if (!ax) return pretty({ ok: false, reason: "contract.axis_policies missing" });
  if (!args.tuple) return pretty({ ok: false, reason: "tuple missing" });
  const cuiP = ax.cui_handling_policy?.[args.tuple.cui];
  const expP = ax.export_control_handling_policy?.[args.tuple.export_control];
  const forP = ax.foreign_person_handling_policy?.[args.tuple.foreign_person];
  if (!cuiP || !expP || !forP) return pretty({ ok: false, reason: "one or more tiers missing from contract" });

  const policies: any[] = [cuiP, expP, forP];
  if (policies.some((p) => !Array.isArray(p.allowed_actions) || p.allowed_actions.some((action: unknown) => typeof action !== "string"))) {
    return pretty({ ok: false, reason: "each axis must declare allowed_actions as strings" });
  }
  const statuses = policies.map((p) => p.minimum_human_user_status ?? "any");
  if (statuses.some((status) => !USER_STATUSES.includes(status))) {
    return pretty({ ok: false, reason: "unknown minimum_human_user_status" });
  }
  const specificStatuses = [...new Set(statuses.filter((status) => status !== "any"))];
  if (specificStatuses.length > 1) {
    return pretty({ ok: false, reason: "incomparable minimum_human_user_status requirements; resolve with an authorized policy owner" });
  }
  const sets: Set<string>[] = policies.map((p: any) => new Set<string>(p.allowed_actions));
  const firstSet = sets[0] ?? new Set<string>();
  const intersected = [...firstSet].filter((a) => sets.every((s) => s.has(a)));
  const reqs: Record<string, boolean> = {};
  for (const p of policies as any[]) {
    for (const k of Object.keys(p)) {
      if (!k.startsWith("requires_")) continue;
      if (typeof p[k] !== "boolean") return pretty({ ok: false, reason: `${k} must be boolean` });
      reqs[k] = reqs[k] === true || p[k] === true;
    }
  }

  return pretty({
    ok: true,
    tuple: args.tuple,
    resolved_allowed_actions: intersected,
    resolved_minimum_human_user_status: specificStatuses[0] ?? "any",
    ...reqs
  });
}

// --- 2. Run all 3 DefenseTech invariants against an audit event ---
export async function handleDefensetechAuditEventCheckInvariants(args: { event: any }): Promise<string> {
  const e = args.event ?? {};
  const errors: string[] = [];
  const passed: string[] = [];
  const not_evaluated: string[] = [];

  // #1 CUI distribution-statement
  const tier = e.resource?.cui_categorization;
  if (tier !== undefined && !CUI_TIERS.has(tier)) {
    errors.push(`#1: unrecognized cui_categorization; expected one of ${[...CUI_TIERS].join(", ")}`);
  } else if (SPECIFIED_PLUS.has(tier)) {
    if (!hasDistributionStatement(e.distribution_statement)) errors.push(`#1: CUI tier=${tier} requires distribution_statement with statement_letter (A to F) and applied_at (ISO date) (DoDI 5230.24)`);
    else passed.push(`#1: distribution_statement present`);
  } else {
    not_evaluated.push(tier === undefined ? "#1: resource.cui_categorization is missing" : "#1: not applicable (CUI tier not Specified+)");
  }

  // #2 ITAR us-person verification
  const exportStatus = e.resource?.export_control_status;
  if (exportStatus !== undefined && !EXPORT_TIERS.has(exportStatus)) {
    errors.push(`#2: unrecognized export_control_status; expected one of ${[...EXPORT_TIERS].join(", ")}`);
  } else if (exportStatus === "ITAR") {
    const verified = e.agent?.human_user_us_person_status === "US-PERSON-VERIFIED";
    const foreignLicensed = e.agent?.human_user_us_person_status === "AUTHORIZED-FOREIGN-PERSON-WITH-LICENSE" &&
      typeof e.agent?.ddtc_export_license_number_tokenized === "string" &&
      e.agent.ddtc_export_license_number_tokenized.trim().length > 0;
    if (!verified && !foreignLicensed) errors.push(`#2: ITAR resource requires US-PERSON-VERIFIED or AUTHORIZED-FOREIGN-PERSON-WITH-LICENSE with a tokenized DDTC license`);
    else passed.push(`#2: ITAR us-person verification present`);
  } else {
    not_evaluated.push(exportStatus === undefined ? "#2: resource.export_control_status is missing" : "#2: not applicable (export control status not ITAR)");
  }

  // #3 DFARS 72-hour clock starts at discovery, not occurrence or event creation.
  if (e.kind === CYBER_INCIDENT_KIND) {
    if (!e.dfars_cyber_incident_report_ref?.filed_at) {
      errors.push(`#3: DFARS cyber-incident-flagged event requires dfars_cyber_incident_report_ref.filed_at`);
    } else {
      const discovered = parseInstant(e.discovered_at);
      const filed = parseInstant(e.dfars_cyber_incident_report_ref.filed_at);
      if (discovered === null || filed === null) {
        errors.push("#3: DFARS clock requires valid timezone-qualified event.discovered_at and filed_at timestamps; event.timestamp is not discovery");
      } else if (filed < discovered) {
        errors.push("#3: DFARS report cannot be filed before discovery");
      } else {
        const over = Math.ceil((filed - discovered - SEVENTY_TWO_HOURS_MS) / 1000);
        if (over > 0) errors.push(`#3: DFARS 72-hour clock missed (filed ${over} second${over === 1 ? "" : "s"} after the deadline)`);
        else passed.push(`#3: DFARS 72-hour clock met (filed ${Math.floor((filed - discovered) / 3600000)}h after discovery)`);
      }
    }
  } else if (looksLikeCyberIncident(e.kind)) {
    errors.push(`#3: unrecognized kind; did you mean ${CYBER_INCIDENT_KIND}?`);
  } else {
    not_evaluated.push(e.kind === undefined ? "#3: kind is missing" : "#3: not applicable (kind not cyber-incident-flagged)");
  }

  // No verdict when nothing applied: an empty or misnamed event must not read as a pass.
  const ok = errors.length ? false : passed.length ? true : null;
  return pretty({ ok, ...(ok === null ? { reason: "not evaluated: no invariant applies to this event" } : {}), errors, passed, not_evaluated });
}

// --- 3. Specifically: check DFARS 72-hour clock ---
export async function handleDefensetechCheckDfars72hClock(args: {
  discovered_at?: string;
  occurred_at?: string;
  filed_at: string;
}): Promise<string> {
  if (!args.discovered_at && args.occurred_at) {
    return pretty({ valid: false, within_window: false, reason: "discovered_at_required_occurrence_is_not_discovery", elapsed_hours: null, deadline_hours: 72, overrun_hours: null });
  }
  const discovered = parseInstant(args.discovered_at);
  const filed = parseInstant(args.filed_at);
  if (discovered === null || filed === null) {
    return pretty({ valid: false, within_window: false, reason: "invalid_timestamp", elapsed_hours: null, deadline_hours: 72, overrun_hours: null });
  }
  if (filed < discovered) {
    return pretty({ valid: false, within_window: false, reason: "filed_before_discovery", elapsed_hours: null, deadline_hours: 72, overrun_hours: null });
  }
  const elapsedMs = filed - discovered;
  const elapsedH = elapsedMs / 3600000;
  return pretty({
    valid: true,
    interval_from: "discovery",
    elapsed_hours: Math.round(elapsedH * 100) / 100,
    deadline_hours: 72,
    within_window: elapsedMs <= SEVENTY_TWO_HOURS_MS,
    overrun_hours: elapsedMs > SEVENTY_TWO_HOURS_MS ? Math.round((elapsedH - 72) * 100) / 100 : 0,
    overrun_seconds: Math.max(0, Math.ceil((elapsedMs - SEVENTY_TWO_HOURS_MS) / 1000))
  });
}

// --- 4. Check CUI distribution_statement present on Specified+ ---
export async function handleDefensetechCheckCuiDistributionStatement(args: {
  cui_categorization: string;
  distribution_statement?: any;
}): Promise<string> {
  if (!CUI_TIERS.has(args.cui_categorization)) {
    return pretty({
      cui_categorization: args.cui_categorization,
      ok: false,
      applicable: null,
      rationale: `Unrecognized CUI tier; expected one of ${[...CUI_TIERS].join(", ")}`
    });
  }
  const required = SPECIFIED_PLUS.has(args.cui_categorization);
  const present = hasDistributionStatement(args.distribution_statement);
  return pretty({
    applicable: required,
    cui_categorization: args.cui_categorization,
    distribution_statement_required: required,
    distribution_statement_present: present,
    ok: !required || present,
    rationale: required ? "DoDI 5230.24 requires a distribution statement (statement_letter A to F and an ISO applied_at) on Specified+ tier" : "Not required for this CUI tier"
  });
}

// --- 5. Check ITAR us-person verification ---
export async function handleDefensetechCheckItarUsPerson(args: {
  export_control_status: string;
  human_user_us_person_status?: string;
  ddtc_export_license_number_tokenized?: string;
}): Promise<string> {
  if (!EXPORT_TIERS.has(args.export_control_status)) {
    return pretty({ ok: false, applicable: null, rationale: `Unrecognized export_control_status; expected one of ${[...EXPORT_TIERS].join(", ")}` });
  }
  if (args.export_control_status !== "ITAR") {
    return pretty({ ok: true, applicable: false, rationale: "Not ITAR — invariant N/A" });
  }
  const verified = args.human_user_us_person_status === "US-PERSON-VERIFIED";
  const afp = args.human_user_us_person_status === "AUTHORIZED-FOREIGN-PERSON-WITH-LICENSE";
  const afpOk = afp && typeof args.ddtc_export_license_number_tokenized === "string" && args.ddtc_export_license_number_tokenized.trim().length > 0;
  const ok = verified || afpOk;
  return pretty({
    ok,
    applicable: true,
    rationale: ok
      ? (verified ? "US-PERSON-VERIFIED" : "AUTHORIZED-FOREIGN-PERSON with DDTC license")
      : `ITAR requires US-PERSON-VERIFIED or AUTHORIZED-FOREIGN-PERSON-WITH-LICENSE (+ DDTC license); got "${args.human_user_us_person_status}"`
  });
}

// --- 6. Classify a freeform incident description → DefenseTech Incident Card event_type ---
export async function handleDefensetechIncidentClassifyEventType(args: {
  description: string;
}): Promise<string> {
  // Whole words only: "military" must not match "itar".
  const words = new Set(((args.description ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? []).map(pluralKey));
  const scored = KNOWN_INCIDENT_EVENT_TYPES
    .map((t) => {
      const tokens = t.split("-").filter((x) => x.length >= 4 || x === "ear" || x === "cui");
      const tokens_matched = tokens.filter((tok) => words.has(pluralKey(tok)));
      return { event_type: t, score: tokens_matched.length, tokens_matched };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score);
  const tied = scored.length > 1 && scored[0]!.score === scored[1]!.score;
  return pretty({
    description: args.description,
    candidates: scored.slice(0, 3),
    best_match: tied ? null : scored[0]?.event_type ?? null,
    ...(tied ? { reason: "tie: the best candidates match the same number of words" } : {}),
    all_known_event_types_count: KNOWN_INCIDENT_EVENT_TYPES.length
  });
}

// --- 7. Summarize a CMMC L2/L3 readiness evidence bundle ---
export async function handleDefensetechSummarizeCmmcEvidenceBundle(args: { bundle: any }): Promise<string> {
  const b = args.bundle ?? {};
  const items: any[] = Array.isArray(b.evidence) ? b.evidence : [];
  const familyCounts = new Map<string, number>();
  const outcomeCounts = new Map<string, number>();
  for (const i of items) {
    if (typeof i?.control_family === "string") familyCounts.set(i.control_family, (familyCounts.get(i.control_family) ?? 0) + 1);
    if (typeof i?.outcome === "string") outcomeCounts.set(i.outcome, (outcomeCounts.get(i.outcome) ?? 0) + 1);
  }
  const orphanFailures = items.filter((i) => i?.outcome === "not-satisfied" && !String(i.poam_ref ?? "").trim()).length;
  const sprsPresent = familyCounts.has("cmmc-sprs-scoring");
  const not_evaluated: string[] = [];

  const unknownOutcomes = [...outcomeCounts.keys()].filter((outcome) => !CMMC_OUTCOMES.has(outcome));
  const missingOutcomes = items.filter((i) => typeof i?.outcome !== "string").length;
  const outcomeGaps = [
    items.length ? "" : "no evidence items",
    unknownOutcomes.length ? "unrecognized outcomes" : "",
    missingOutcomes ? `${missingOutcomes} evidence item${missingOutcomes === 1 ? "" : "s"} without an outcome` : "",
  ].filter(Boolean);
  const noOrphans = orphanFailures ? false : outcomeGaps.length ? null : true;
  if (noOrphans === null) not_evaluated.push(`no_orphan_failures: ${outcomeGaps.join("; ")}`);

  const scope = b.assessment?.dfars_clauses_in_scope;
  const clauses: unknown[] = Array.isArray(scope) ? scope : [];
  const unknownClauses = clauses.filter((c) => typeof c !== "string" || !/^dfars-252-\d{3}-7\d{3}$/.test(c));
  const sprsNeeded = clauses.includes("dfars-252-204-7019") || clauses.includes("dfars-252-204-7020");
  if (!sprsNeeded) {
    not_evaluated.push("sprs_evidence_present_if_7019_or_7020: " + (
      !clauses.length ? "assessment.dfars_clauses_in_scope is missing or empty" :
      unknownClauses.length ? "unrecognized clauses; write them as dfars-252-204-7019" :
      "not applicable (neither clause is in scope)"));
  }

  return pretty({
    bundle_id: b.bundle_id,
    target_cmmc_level: b.assessment?.target_cmmc_level,
    assessment_mode: b.assessment?.assessment_mode,
    evidence_count: items.length,
    family_coverage_count: familyCounts.size,
    outcome_distribution: Object.fromEntries(outcomeCounts),
    unrecognized_outcomes: unknownOutcomes.slice(0, 20),
    unrecognized_clauses: unknownClauses.slice(0, 20),
    orphan_failures_count: orphanFailures,
    sprs_evidence_present: sprsPresent,
    invariant_checks: {
      no_orphan_failures: noOrphans,
      sprs_evidence_present_if_7019_or_7020: sprsNeeded ? sprsPresent : null
    },
    not_evaluated
  });
}

// --- 8. Vault contract cross_binding_refs syntactic check ---
export async function handleDefensetechVaultContractCrossBindingCheck(args: { contract: any }): Promise<string> {
  const refs = args.contract?.cross_binding_refs;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) return pretty({ ok: false, applicable: false, reason: "cross_binding_refs must be an object" });
  const errors: string[] = [];
  const ok: string[] = [];
  for (const [k, v] of Object.entries(refs)) {
    try {
      if (typeof v !== "string") throw new Error("not a URL");
      const url = new URL(v);
      if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error("not a safe HTTPS URL");
      ok.push(`${k}: ${v}`);
    } catch {
      errors.push(`${k}: must be an absolute HTTPS URL without credentials`);
    }
  }
  return pretty({
    applicable: true,
    ok: errors.length === 0,
    ref_count: Object.keys(refs).length,
    valid_refs: ok,
    errors
  });
}
