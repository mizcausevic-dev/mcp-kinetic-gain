import { coverageOf, tutorCardDisclosureSchema, tutorCardSchema, type TutorCard } from "../schemas.js";
import { errorJson, fetchJson, pretty, pluralKey } from "../common.js";
import { isIP } from "node:net";

const WELL_KNOWN_PREFIX = "/.well-known/tutors/";
const TUTOR_ID = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function tutorWellKnownUrl(origin: string, tutor_id: string): string {
  const parsed = new URL(origin);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    parsed.protocol !== "https:" || parsed.username || parsed.password ||
    parsed.port || parsed.pathname !== "/" || parsed.search || parsed.hash ||
    isIP(host) !== 0 || host === "localhost" || host.endsWith(".local")
  ) {
    throw new Error("origin must be an HTTPS hostname without credentials, port, path, query, fragment, or local/IP host");
  }
  if (!TUTOR_ID.test(tutor_id)) throw new Error("tutor_id must be a kebab-case identifier");
  return parsed.origin + WELL_KNOWN_PREFIX + tutor_id + ".json";
}

async function loadCard(args: {
  url?: string;
  document_json?: string;
}): Promise<TutorCard> {
  if (args.document_json) return tutorCardSchema.parse(JSON.parse(args.document_json));
  if (args.url) return tutorCardSchema.parse(await fetchJson(args.url));
  throw new Error("must provide either `url` or `document_json`");
}

async function loadCardDisclosure(args: {
  url?: string;
  document_json?: string;
}): Promise<TutorCard> {
  if (args.document_json) return tutorCardDisclosureSchema.parse(JSON.parse(args.document_json));
  if (args.url) return tutorCardDisclosureSchema.parse(await fetchJson(args.url));
  throw new Error("must provide either `url` or `document_json`");
}

/** Implements the AI Tutor Cards spec COPPA conditional rule. */
function checkCoppa(card: TutorCard) {
  const minAge = card.audience.age_range_min;
  const coppa = card.data_privacy.coppa_compliant;
  if (minAge >= 13) {
    return {
      ok: true,
      reason: "Audience min age >= 13; COPPA conditional rule does not apply.",
      age_range_min: minAge,
      coppa_compliant: coppa,
    };
  }
  if (coppa) {
    return {
      ok: true,
      reason: `Audience min age is ${minAge} (<13) and coppa_compliant=true, as required by the spec.`,
      age_range_min: minAge,
      coppa_compliant: coppa,
    };
  }
  return {
    ok: false,
    reason: `SPEC VIOLATION: audience min age is ${minAge} (<13) but coppa_compliant=false. The publisher disclosure needs correction and independent review before procurement.`,
    age_range_min: minAge,
    coppa_compliant: coppa,
  };
}

const STOPWORDS = new Set(["a", "an", "and", "for", "in", "of", "on", "or", "the", "to", "with"]);

/** Significant words of a term. "C++" and "C#" stay whole, and accents stay on their letters. */
function words(text: string): string[] {
  const all = text.normalize("NFC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+(?:[+#]+(?![\p{L}\p{N}+#]))?/gu) ?? [];
  const significant = all.filter((word) => !STOPWORDS.has(word));
  return significant.length ? significant : all;
}

const contains = (outer: string[], inner: string[]) =>
  inner.length > 0 && ` ${outer.join(" ")} `.includes(` ${inner.join(" ")} `);

/**
 * Topic-coverage classifier: primary | included | excluded | unknown.
 * `covered` is true only when listed terms account for every significant word
 * of the query. When a match is partial, one word shared with an excluded topic
 * is enough to report a possible exclusion.
 */
function checkSubject(card: TutorCard, query: string) {
  const q = words(query);
  if (!q.length) throw new Error("query must contain at least one letter or number");
  // Plural endings dropped, so an excluded "weapons" also stops "weapon".
  const loose = q.map(pluralKey);
  const excluded = (card.subject_scope.topics_excluded ?? []).map((term) => ({ term, words: words(term).map(pluralKey) }));
  const listed = [
    ...card.subject_scope.primary_subjects.map((term) => ({ classification: "primary" as const, term, words: words(term) })),
    ...(card.subject_scope.topics_included ?? []).map((term) => ({ classification: "included" as const, term, words: words(term) })),
  ];
  const result = (covered: boolean, classification: "primary" | "included" | "excluded", term: string) =>
    ({ covered, classification, matched_term: term });

  const named = excluded.find((t) => contains(loose, t.words));
  if (named) return result(false, "excluded", named.term);
  const exact = listed.find((t) => t.words.join(" ") === q.join(" "));
  if (exact) return result(true, exact.classification, exact.term);
  const broader = excluded.find((t) => contains(t.words, loose));
  if (broader) return result(false, "excluded", broader.term);

  const inside = listed.filter((t) => contains(q, t.words));
  const match = listed.find((t) => contains(t.words, q)) ?? inside[0];
  if (!match) return { covered: false, classification: "unknown" as const, matched_term: null };
  const matched = new Set([match, ...inside].flatMap((t) => t.words));
  const unmatched_words = [...new Set(q)].filter((word) => !matched.has(word));
  const shared = excluded.find((t) => t.words.some((word) => !STOPWORDS.has(word) && loose.includes(word)));
  if (shared) return { ...result(false, "excluded", shared.term), reason: "possible exclusion", unmatched_words };
  if (unmatched_words.length) return { ...result(false, match.classification, match.term), reason: "partial", unmatched_words };
  return result(true, match.classification, match.term);
}

export async function handleTutorCardWellKnownUrl(args: {
  origin: string;
  tutor_id: string;
}): Promise<string> {
  return pretty({ url: tutorWellKnownUrl(args.origin, args.tutor_id) });
}

export async function handleTutorCardFetch(args: { url: string }): Promise<string> {
  const card = tutorCardSchema.parse(await fetchJson(args.url));
  return pretty(card);
}

export async function handleTutorCardValidate(args: {
  document_json: string;
}): Promise<string> {
  try {
    const card = tutorCardSchema.parse(JSON.parse(args.document_json));
    return pretty({
      valid: true,
      coverage: coverageOf(tutorCardSchema),
      tutor_id: card.tutor.id,
      version: card.tutor.version,
      coppa_check: checkCoppa(card),
    });
  } catch (err) {
    return pretty({
      valid: false,
      coverage: coverageOf(tutorCardSchema),
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function handleTutorCardInspect(args: {
  url?: string;
  document_json?: string;
}): Promise<string> {
  const card = await loadCard(args);
  return pretty({
    tutor_card_version: card.tutor_card_version,
    tutor: {
      id: card.tutor.id,
      name: card.tutor.name,
      version: card.tutor.version,
      provider: card.tutor.provider,
    },
    audience: {
      ages: `${card.audience.age_range_min}-${card.audience.age_range_max}`,
      grades: `${card.audience.grade_range_min}-${card.audience.grade_range_max}`,
      languages: card.audience.language_codes,
    },
    pedagogy: {
      approach: card.pedagogy.approach,
      homework_policy: card.pedagogy.homework_policy,
      assessment_policy: card.pedagogy.assessment_policy,
    },
    subject_scope: {
      primary: card.subject_scope.primary_subjects,
      includes: card.subject_scope.topics_included?.length ?? 0,
      excludes: card.subject_scope.topics_excluded?.length ?? 0,
    },
    safety: {
      content_filter_strength: card.safety.content_filter_strength,
      mandated_reporter_protocol: card.safety.mandated_reporter_protocol,
      human_in_loop_categories: card.safety.human_in_loop_required,
    },
    privacy: {
      ferpa_compliant: card.data_privacy.ferpa_compliant,
      coppa_compliant: card.data_privacy.coppa_compliant,
      gdpr_compliant: card.data_privacy.gdpr_compliant,
      retention_days: card.data_privacy.retention_days,
      parents_see: card.data_privacy.data_sharing_with_parents,
      school_sees: card.data_privacy.data_sharing_with_school,
      shares_with_third_parties: card.data_privacy.third_party_data_sharing,
    },
    agent_card_uri: card.agent_card_uri ?? null,
    evaluation_count: card.evaluations?.length ?? 0,
    coppa_check: checkCoppa(card),
  });
}

export async function handleTutorCardSubjectCheck(args: {
  url?: string;
  document_json?: string;
  query: string;
}): Promise<string> {
  const card = await loadCard(args);
  return pretty({
    tutor_id: card.tutor.id,
    query: args.query,
    ...checkSubject(card, args.query),
  });
}

export async function handleTutorCardCoppaCheck(args: {
  url?: string;
  document_json?: string;
}): Promise<string> {
  const card = await loadCardDisclosure(args);
  const result = checkCoppa(card);
  if (!result.ok) {
    return errorJson("coppa_violation", { tutor_id: card.tutor.id, ...result });
  }
  return pretty({ tutor_id: card.tutor.id, ...result });
}
