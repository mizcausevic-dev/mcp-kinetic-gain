/**
 * CLI mode for mcp-kinetic-gain.
 *
 * When invoked with subcommand args, the binary acts as a Suite JSON validator
 * instead of an MCP stdio server. The version field on each input document
 * decides which Kinetic Gain Protocol Suite spec it belongs to; the matching
 * validator from schemas.ts checks it.
 *
 * Subcommands:
 *   validate <paths...>   Validate JSON file(s) or glob(s) against the 12 specs.
 *   --help, -h            Print usage.
 *   --version, -v         Print the package version.
 *
 * With no subcommand, falls through to MCP stdio server mode.
 */
import { squash, withinEdits } from "./common.js";
import { TOOLSETS } from "./toolsets.js";
import { readFile } from "node:fs/promises";
import { glob } from "tinyglobby";
import type { ZodTypeAny } from "zod";

import {
  aeoDocumentSchema,
  agentCardSchema,
  aiEvidenceSchema,
  aiIncidentCardSchema,
  claimsCardSchema,
  coverageOf,
  classroomAupSchema,
  clinicalAiCardSchema,
  decisionCardSchema,
  mcpToolCardSchema,
  promptProvenanceSchema,
  studentDisclosureSchema,
  tutorCardSchema,
} from "./schemas.js";

// Import + re-export PACKAGE_VERSION from the shared single-source-of-truth
// module so `cli.ts`, `server.ts`, and the test suite all read the same value
// (the one in package.json). The previous design hardcoded "0.5.2" here,
// which drifted every release. See src/version.ts for the rationale.
//
// The combined `import ... ; export {...}` pattern is needed (not just a
// re-export) because `printVersion()` below consumes the binding directly
// from this module's scope.
import { PACKAGE_VERSION } from "./version.js";
export { PACKAGE_VERSION };

interface SpecMapping {
  key: string;
  versionField: string;
  displayName: string;
  schema: ZodTypeAny;
}

// Discriminator: top-level version field -> matching validator. The order is
// only for human-friendly output; lookup is by field name.
const SPECS: SpecMapping[] = [
  { key: "aeo",                versionField: "aeo_version",              displayName: "AEO Protocol",            schema: aeoDocumentSchema },
  { key: "prompt-provenance",  versionField: "provenance_version",       displayName: "Prompt Provenance",       schema: promptProvenanceSchema },
  { key: "agent-card",         versionField: "agent_card_version",       displayName: "Agent Card",              schema: agentCardSchema },
  { key: "ai-evidence",        versionField: "evidence_version",         displayName: "AI Evidence Format",      schema: aiEvidenceSchema },
  { key: "tool-card",          versionField: "tool_card_version",        displayName: "MCP Tool Card",           schema: mcpToolCardSchema },
  { key: "tutor-card",         versionField: "tutor_card_version",       displayName: "AI Tutor Card",           schema: tutorCardSchema },
  { key: "student-disclosure", versionField: "disclosure_version",       displayName: "Student AI Disclosure",   schema: studentDisclosureSchema },
  { key: "classroom-aup",      versionField: "aup_version",              displayName: "Classroom AI AUP",        schema: classroomAupSchema },
  { key: "clinical-ai",        versionField: "clinical_ai_card_version", displayName: "Clinical AI Card",        schema: clinicalAiCardSchema },
  { key: "ai-incident",        versionField: "incident_card_version",    displayName: "AI Incident Card",        schema: aiIncidentCardSchema },
  { key: "decision-card",      versionField: "decision_card_version",    displayName: "AI Procurement Decision Card", schema: decisionCardSchema },
  { key: "claims-card",        versionField: "claims_card_version",      displayName: "AI Claims Decision Card", schema: claimsCardSchema },
];

function detectSpec(doc: unknown): SpecMapping | null {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return null;
  const obj = doc as Record<string, unknown>;
  for (const spec of SPECS) {
    if (Object.prototype.hasOwnProperty.call(obj, spec.versionField)) {
      return spec;
    }
  }
  return null;
}

/** The version field a misspelled top-level key was probably meant to be. */
function nearMissField(doc: unknown): { key: string; field: string } | null {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return null;
  const keys = Object.keys(doc).filter((key) => key.length <= 64);
  for (const edits of [0, 1, 2]) {
    for (const key of keys) {
      for (const { versionField: field } of SPECS) {
        const [a, b] = [squash(key), squash(field)];
        // aeo_version and aup_version are short enough to resemble app_version, so their prefix must match.
        const prefix = b.length > 10 ? 0 : 3;
        if (a.slice(0, prefix) === b.slice(0, prefix) && withinEdits(a.slice(prefix), b.slice(prefix), edits)) return { key, field };
      }
    }
  }
  return null;
}

function isGitHubActions(): boolean {
  return process.env.GITHUB_ACTIONS === "true";
}

export function escapeWorkflowCommandData(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

export function escapeWorkflowCommandProperty(value: string): string {
  return escapeWorkflowCommandData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

function annotate(level: "error" | "warning", message: string, file?: string): void {
  if (!isGitHubActions()) return;
  const fields = file ? ` file=${escapeWorkflowCommandProperty(file)}` : "";
  process.stdout.write(`::${level}${fields}::${escapeWorkflowCommandData(message)}\n`);
}

type ResultStatus = "pass" | "fail" | "unrecognized" | "parse-error" | "config-error";

interface ValidationResult {
  file: string;
  status: ResultStatus;
  spec?: SpecMapping;
  errors?: Array<{ path: string; message: string }>;
  parseError?: string;
}

async function validateFile(filePath: string): Promise<ValidationResult> {
  let raw: string;
  let doc: unknown;
  try {
    raw = await readFile(filePath, "utf8");
    doc = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    annotate("error", `Could not parse JSON: ${message}`, filePath);
    return { file: filePath, status: "parse-error", parseError: message };
  }

  const spec = detectSpec(doc);
  if (!spec) {
    const near = nearMissField(doc);
    if (near) {
      const error = { path: "/" + near.key, message: `is not a Suite version field; did you mean ${near.field}?` };
      annotate("error", `${error.path} ${error.message}`, filePath);
      return { file: filePath, status: "fail", errors: [error] };
    }
    annotate(
      "warning",
      "No recognized Kinetic Gain Protocol Suite version field found at the top level. Skipping.",
      filePath,
    );
    return { file: filePath, status: "unrecognized" };
  }

  const parsed = spec.schema.safeParse(doc);
  if (parsed.success) {
    return { file: filePath, status: "pass", spec };
  }

  const errors = parsed.error.issues.map((issue) => ({
    path: issue.path.length === 0 ? "(root)" : "/" + issue.path.join("/"),
    message: issue.message,
  }));
  for (const e of errors) {
    annotate("error", `${spec.displayName}: ${e.path} ${e.message}`, filePath);
  }
  return { file: filePath, status: "fail", spec, errors };
}

// File names and document text are untrusted. A raw line break could start a new
// line that GitHub Actions reads as a workflow command.
function plain(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
    .replace(/##\[/g, "## [");
}

async function expandPatterns(patterns: string[]): Promise<{ files: string[]; unmatched: string[] }> {
  // tinyglobby handles literal paths and patterns. Normalize Windows path
  // separators before matching so they are not interpreted as glob escapes.
  const seen = new Set<string>();
  const out: string[] = [];
  const unmatched: string[] = [];
  for (const pat of patterns) {
    const normalized = pat.split("\\").join("/");
    const matches = await glob(normalized, {
      onlyFiles: true,
      dot: true,
      followSymbolicLinks: false,
      expandDirectories: false,
    });
    if (matches.length === 0) unmatched.push(pat);
    for (const m of matches) {
      if (!seen.has(m)) {
        seen.add(m);
        out.push(m);
      }
    }
  }
  return { files: out, unmatched };
}

function printHelp(): void {
  process.stdout.write(`mcp-kinetic-gain — Kinetic Gain Protocol Suite tooling

USAGE
  mcp-kinetic-gain                       Run the stdio MCP server (default)
  mcp-kinetic-gain validate <paths...>   Validate JSON files / globs against the 12 specs
  mcp-kinetic-gain validate --strict <paths...>
                                         Also fail when a file is not a Suite document
  mcp-kinetic-gain --help                Print this message
  mcp-kinetic-gain --version             Print the package version

SERVER SETTING
  MCP_TOOLSETS   Environment variable with the toolsets to offer, for example
                 "aeo,agent_card". Unset, empty or "all" offers every tool.
                 Toolsets: ${TOOLSETS.join(", ")}

EXAMPLES
  mcp-kinetic-gain validate .well-known/ai-entity.json
  mcp-kinetic-gain validate ".well-known/**/*.json"
  mcp-kinetic-gain validate cards/clinical-ai.json cards/incident-*.json

COVERAGE
  AEO, Prompt Provenance, Agent Card, AI Evidence and AI Incident Card files are
  checked against the published JSON Schema. The other seven specs get a partial
  check, marked "(partial check)": required fields and selected rules only.

EXIT CODES
  0   Every Suite document passed. Files without a Suite version field are
      skipped and counted in the summary, not checked
  1   At least one file failed validation or parsing, has a misspelled version
      field, or a path matched no file. With --strict, also any skipped file
  2   Every file was skipped: none has a Suite version field
  3   Usage error

The version field on each document selects the spec:
  aeo_version, provenance_version, agent_card_version, evidence_version,
  tool_card_version, tutor_card_version, disclosure_version, aup_version,
  clinical_ai_card_version, incident_card_version, decision_card_version,
  claims_card_version
`);
}

function printVersion(): void {
  process.stdout.write(`mcp-kinetic-gain v${PACKAGE_VERSION}\n`);
}

export async function runValidate(args: string[]): Promise<number> {
  const strict = args.includes("--strict");
  const patterns = args.filter((arg) => arg !== "--strict");
  if (patterns.length === 0) {
    process.stderr.write(`mcp-kinetic-gain validate: expected at least one path or glob.\nRun \`mcp-kinetic-gain --help\` for usage.\n`);
    return 3;
  }

  const option = patterns.find((p) => p.startsWith("-"));
  if (option !== undefined) {
    if (option === "--help" || option === "-h") {
      printHelp();
      return 0;
    }
    process.stderr.write(`mcp-kinetic-gain validate: unknown option ${plain(option)}\nRun \`mcp-kinetic-gain --help\` for usage.\n`);
    return 3;
  }

  const { files, unmatched } = await expandPatterns(patterns);
  if (files.length === 0) {
    process.stdout.write(`mcp-kinetic-gain validate: no files matched ${patterns.map((p) => `"${plain(p)}"`).join(", ")}\n`);
    return 1;
  }

  process.stdout.write(`mcp-kinetic-gain validate: ${files.length} file(s) matched\n\n`);

  for (const pattern of unmatched) {
    annotate("error", "No file matched this path or pattern.", pattern);
    process.stdout.write(`  ${"MISSING".padEnd(13)} ${plain(pattern)}\n`);
  }

  const results: ValidationResult[] = [];
  for (const file of files) {
    const result = await validateFile(file);
    results.push(result);

    const tag =
      result.status === "pass"          ? "PASS" :
      result.status === "fail"          ? "FAIL" :
      result.status === "unrecognized"  ? "SKIP" :
      result.status === "parse-error"   ? "PARSE-ERROR" :
                                          "CONFIG-ERROR";
    const partial = result.status === "pass" && result.spec && coverageOf(result.spec.schema) === "partial";
    const specLabel = result.spec ? ` [${result.spec.displayName}]${partial ? " (partial check)" : ""}` : "";
    process.stdout.write(`  ${tag.padEnd(13)} ${plain(result.file)}${specLabel}\n`);

    if (result.status === "fail" && result.errors) {
      for (const e of result.errors) {
        process.stdout.write(`      ${plain(`${e.path} ${e.message}`)}\n`);
      }
    } else if (result.status === "parse-error" && result.parseError) {
      process.stdout.write(`      ${plain(result.parseError)}\n`);
    }
  }

  const counts = {
    pass: results.filter((r) => r.status === "pass").length,
    fail: results.filter((r) => r.status === "fail").length,
    unrecognized: results.filter((r) => r.status === "unrecognized").length,
    parseError: results.filter((r) => r.status === "parse-error").length,
    configError: results.filter((r) => r.status === "config-error").length,
  };

  process.stdout.write(
    `\nmcp-kinetic-gain validate summary: ${counts.pass} pass, ${counts.fail} fail, ${counts.unrecognized} skipped, ${counts.parseError} parse error, ${counts.configError} config error, ${unmatched.length} missing\n`,
  );
  if (counts.unrecognized > 0) {
    process.stdout.write(
      `${counts.unrecognized} file${counts.unrecognized === 1 ? " was" : "s were"} not checked: no Suite version field at the top level.${strict ? "" : " Use --strict to fail on this."}\n`,
    );
  }

  if (counts.fail > 0 || counts.parseError > 0 || counts.configError > 0 || unmatched.length > 0) return 1;
  if (strict && counts.unrecognized > 0) return 1;
  if (counts.unrecognized > 0 && counts.pass === 0) return 2;
  return 0;
}

/**
 * Dispatch argv. Returns:
 *   - { handled: false } if no arguments were given (caller should run MCP server)
 *   - { handled: true, exitCode: N } if a subcommand ran (caller should exit N)
 */
export async function dispatchCli(argv: string[]): Promise<{ handled: boolean; exitCode?: number }> {
  // argv[0] = node, argv[1] = script, argv[2] = subcommand or flag
  const cmd = argv[2];

  if (!cmd) {
    return { handled: false };
  }

  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    printHelp();
    return { handled: true, exitCode: 0 };
  }

  if (cmd === "--version" || cmd === "-v") {
    printVersion();
    return { handled: true, exitCode: 0 };
  }

  if (cmd === "validate") {
    const code = await runValidate(argv.slice(3));
    return { handled: true, exitCode: code };
  }

  process.stderr.write(`mcp-kinetic-gain: unknown ${cmd.startsWith("-") ? "option" : "command"} ${cmd}\nRun \`mcp-kinetic-gain --help\` for usage.\n`);
  return { handled: true, exitCode: 3 };
}
