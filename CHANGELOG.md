# Changelog

All notable changes to this project are documented here.

## [Unreleased]

## [0.17.0] - 2027-01-01

### Added

- The server answers the MCP 2026-07-28 protocol. Clients that open with the older `initialize` handshake work as before.

### Changed

- The server uses version 2 of the official MCP TypeScript SDK (`@modelcontextprotocol/server`) in place of `@modelcontextprotocol/sdk`. Tools, arguments and results are the same.
- Closing standard input drops the replies to tool calls that are still running. An audit event already sent by `audit_event_emit` may still be recorded, so check before you send it again. A script that pipes requests in must keep standard input open until it has read the replies.
- Malformed `tools/call` or `initialize` parameters return error `-32602` instead of `-32603`. A `tools/call` that asks for a task runs as a normal call instead of failing.

## [0.16.0] - 2027-01-01

### Added

- `MCP_TOOLSETS` limits the server to the toolsets you name, for example `aeo,agent_card`. Tools outside the list are not listed and cannot be called. Nothing changes if you do not set it: all 75 tools stay available.
- The server now sends instructions when a client connects. Clients that load tool definitions on demand can use them to decide when to look for these tools.

### Changed

- The startup line on stderr says how many tools are offered, for example `8 of 75 tools`.

## [0.15.0] - 2026-12-31

### What callers must change

- Test verdicts with `=== true`. `valid` (`audit_chain_verify`), `self_consistent` (`audit_event_inspect`), `ok` (`attestation_verify`, `defensetech_audit_event_check_invariants`), `drifted` (`suite_doc_drift`) and both CMMC `invariant_checks` can now be `null`, which means the check could not be made.
- In `defensetech_audit_event_check_invariants`, read checks that do not apply from `not_evaluated`. They are no longer in `passed`.
- Send `aeo_fetch`, `aeo_inspect`, `aeo_get_claim` and `incident_index_fetch` an origin only. One with a path is refused.
- Do not expect `covered: true` from `tutor_card_subject_check` on a partial match. It returns `covered: false` with a reason.
- Expect `validate` to fail on a misspelled version field that it used to skip.

### Corrected: the 0.14.0 note about large integers

- 0.14.0 said that hash tools refuse integers above 2^53 - 1. That was incomplete. `audit_chain_verify`, `audit_event_inspect` and `suite_doc_drift` still compared such numbers after parsing had rounded them, and no tool noticed a number too large for a double. `audit_chain_verify`, `audit_event_inspect`, `attestation_verify` and `suite_doc_drift` now answer "cannot verify" or "cannot compare" (`null` with a reason). Tools that only compute a hash return an error. `decision_card_signature_check` reads the original text, so it also reports numbers that parsing turned into 0 or 1.
- The tool descriptions and README now state the limit: RFC 8785 allows numbers that these tools refuse, and `attestation_canonical_hash` refuses a `null` body.

### Fixed: checks that passed what they had not checked

- `tutor_card_subject_check` reported `covered: true` when a listed subject matched only part of the query. It now returns `covered: false` with the reason `partial` and the unmatched words, or `possible exclusion` when the query shares a word with an excluded topic. Plural forms of excluded topics match, accents and other marks are kept, and "C", "C++" and "C#" are different subjects.
- `defensetech_audit_event_check_invariants` returned `ok: true` for an empty event. `ok` is now `null` when no check applied, `not_evaluated` lists what was skipped and why, and a misspelled incident `kind` is an error. Checks that do not apply moved from `passed` to `not_evaluated`. A missed 72-hour deadline is stated in seconds.
- `defensetech_summarize_cmmc_evidence_bundle` passed empty bundles and unknown outcomes. Those checks are now `null` with a reason, and unknown outcomes and clauses are listed.
- `defensetech_check_cui_distribution_statement` accepted any text. The letter must be A to F and `applied_at` an ISO date or date-time.
- `defensetech_incident_classify_event_type` picked the first of several equal matches. `best_match` is now `null` on a tie, and "EAR", "CUI" and plural words count.
- `attestation_inspect` set `valid_envelope: true` on any envelope with all fields. It now checks each field and lists `problems`.
- `attestation_verify` accepted small-order public keys, which can sign any message, and ignored characters that are not base64. It now follows RFC 8032 and rejects both.
- `disclosure_verify_artifact_hash` hashed nothing when the input was not base64, and ignored one of two inputs. Both are now errors.
- Date-times in documents checked against a published schema must be RFC 3339. A space instead of `T`, and offsets such as `+05`, used to pass.
- `incident_index_fetch` sorted dates as text. It now sorts by time.

### Fixed: command line

- `validate` skipped a file whose version field was misspelled, such as `aeoVersion`. It now fails and names the field. Files that are not Suite documents are still skipped, and the summary says that they were not checked.
- New `validate --strict` fails when any file is skipped.
- `node <package folder>` and `node dist/server` exited with code 0 without starting.

### Fixed: limits and inputs

- Every validator stops at 100 issues and shortens long keys and messages. One 200,000-character key used to be repeated in the error.
- `aeo_fetch`, `aeo_inspect`, `aeo_get_claim` and `incident_index_fetch` refuse an origin with credentials, a path, a query or a fragment.
- `*_well_known_url` tools refuse a blank ID or one with control or invisible characters.
- `audit_event_compose` refuses a timestamp that is not a date-time with an offset.
- `audit_events_query` and `audit_chain_verify_live` now carry the network hint, and `first_break_at` is shown in restricted results.

## [0.14.0] - 2026-12-31

### Fixed: the command did not start on Linux or macOS

- Running `npx mcp-kinetic-gain` or a global install on Linux or macOS exited with code 0 and no output, in every version since 0.1.0. npm starts commands there through a link, and the start check compared the link with the real file. Windows and `node dist/server.js` were not affected. CI now installs the packed release and runs the linked command.

### Fixed: checks that reported the wrong result

- `audit_chain_verify` and `audit_event_inspect` accepted an event whose payload had been replaced by an array or string, or that carried extra fields. Both now reject it.
- Audit event hashes now match `audit-stream-py` for non-ASCII text and small floats. A payload with whole-number floats (`1.0`) still cannot be checked here; the result says so.
- `decision_card_signature_check` returned a hash that did not match the card without its signatures.
- `aup_check_compliance` compared dates as text, so a policy written with another UTC offset could read as open or expired by mistake. A policy whose window cannot be read is now refused.
- `defensetech_check_cui_distribution_statement`, `defensetech_check_itar_us_person` and `defensetech_audit_event_check_invariants` passed unknown or misspelled categories. They now fail. A distribution statement needs `statement_letter` and `applied_at`.
- `defensetech_incident_classify_event_type` matched inside words ("military" matched "itar").
- `defensetech_check_dfars_72h_clock` adds `overrun_seconds`, since a one-second overrun rounded to 0 hours.
- `tutor_card_subject_check` missed an excluded topic inside a longer query and accepted a blank query.
- `decision_card_inspect` counts `pass-with-condition`.
- `claims_card_chain` returns the updated card, drops any old hash and signature, and sets `ready_for_signing` only when the card is complete.
- `claims_card_sign` orders number-like keys the same way as the other hash tools. Its description now states what the hash covers: the whole card except `attestation.card_hash` and `attestation.signature`, so `chain_index`, `prev_card_hash` and the other attestation fields are covered.
- Hash tools refuse integers above 2^53 - 1, which JSON parsing rounds.

### Added

- `attestation_verify` supports v0.2 envelopes (`hash_profile: jcs-rfc8785-v1`), names unsupported profiles, and reports `metadata_signed`.
- `audit_event_compose` accepts the three `tool_invocation_*` kinds (22 in total).
- Every tool carries read-only and network hints. Tools that read a URL say that results are limited by default.
- Restricted results include fixed codes such as `claim_not_found`, so found and not found can be told apart.

### Changed

- Invalid input that returns `error` now also sets `isError`. Completed checks with a negative result, such as `coppa_violation`, do not.
- All `*_well_known_url` tools require an HTTPS origin without credentials, path or query.
- `validate` fails when any listed path matches no file, rejects unknown options, supports `--help`, accepts a byte order mark, and escapes control characters so document text cannot inject GitHub Actions commands.

### Changed: validation

The `*_validate` tools and the `validate` command claimed to check documents against the v0.1 schemas but were much looser. Documents that passed 0.13 can now fail.

- **Coverage is stated.** Every `*_validate` result has `coverage`. `"published schema"` means the JSON Schema from the public spec repository decided the result. `"partial"` means required fields and selected rules only. The command marks a partial pass with `(partial check)`.
- **Checked against the published JSON Schema:** AEO, Prompt Provenance, Agent Card, AI Evidence and AI Incident Card. All tools that read these documents apply it. For all five, these are now rejected: any version other than `0.1`, malformed URIs and dates, empty required strings, and unknown keys. Also rejected:
  - AEO: unknown entity or verification types, malformed claim ids, and `signature` or `endpoint` audit modes without their required fields.
  - Prompt Provenance: missing `lineage`, `authorship` or `approval`; a malformed id, version or hash; a `parent` without `derivation` and `change_summary`; `deprecated` without a `deprecation` block.
  - Agent Card: missing `capabilities.tools`; unknown role, side-effect, behavior or environment values; `autonomous` without `incident_response_uri`.
  - AI Evidence: a malformed `content_hash`, `confidence` outside 0 to 1, unknown source, selector or retrieval types, and a missing `selector_value`.
  - AI Incident Card: a malformed id and duplicate entries in lists that must be unique.
- **Newly accepted:** AI Incident Cards with `aviation_profile`.
- **Returned in full:** tools that return one of these five documents no longer drop valid fields they did not know.
- **Still partial:** MCP Tool Card, AI Tutor Card, Student AI Disclosure, Classroom AI AUP, Clinical AI Disclosure, AI Procurement Decision Card and AI Claims Decision Card. Two of them gained checks:
  - Classroom AI AUP: `effective_at` and `expires_at` must be ISO date-times with an offset. Expiry is compared with the start as a point in time, so a valid window written with two offsets is no longer refused.
  - AI Claims Decision Card: `prev_card_hash` must be 64 lowercase hex characters, null when `chain_index` is 0 and present otherwise.
- Error lists stop at 100 entries. Documents with more than 5,000 values report the first error only.
- New direct dependencies: `ajv` and `ajv-formats`. Both were already installed through the MCP SDK, at the same versions.

## [0.13.1] - 2026-12-31

Documentation and pinned-version release. Tool behavior is unchanged from 0.13.0.

- README: shortened tool catalog lines end in "..." instead of stopping mid-sentence, and the one-server heading no longer says five.
- README: the first example prompt now works with the default settings, and `aeo_inspect` is shown with the `MCP_ALLOW_REMOTE_DATA=true` setting it needs.
- README: the licence section names only the public specification repositories. The three whose `SPEC.md` header said AGPL-3.0 now say MIT, matching their `LICENSE` files.

## [0.13.0] - 2026-12-14

- Remote tool results now use a restricted summary by default. See the README for read-only inspection and migration. Audit writes always force restricted output.
- Bound string fields in all tool schemas and reject excessive decoded arguments before dispatch.
- Distinguish HTTP status, timeout, blocked destinations, redirects, response limits and parsing errors without returning raw exceptions.

## [0.12.0] - 2026-12-13

- Check the npm CLI archive against its pinned SHA-512 before use in the release workflow.
- Enforce the advertised JSON Schemas before dispatch and validate unsigned Claims Cards before hashing.
- Network-backed MCP results carry a trust label and data envelope or a bounded omission summary. Consumers must read the new envelope.
- Writes require explicit operator opt-in through `AUDIT_STREAM_ALLOW_EMIT=true` and use the fixed source `mcp-kinetic-gain`. Keep per-call approvals enabled in the client.

- Workflows: move every GitHub Action to its current major release, still pinned to a full commit SHA with the exact version in the comment. All of them now run on Node 24, which removes the Node 20 deprecation warning the runner printed for `actions/checkout` v4.
  - `actions/checkout` v4.3.1 (`34e1148`) to v7.0.1 (`3d3c42e5aac5ba805825da76410c181273ba90b1`), in all six workflows. `persist-credentials: false` stays where it was set.
  - `actions/setup-node` v4.4.0 (`49933ea`) to v7.2.0 (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`), in `ci.yml`, `publish.yml` and `registry-publish.yml`. The release jobs (`publish.yml` and `registry-publish.yml`) now set `package-manager-cache: false`, as upstream recommends for privileged workflows: since v5 setup-node restores an npm cache on its own when `package.json` names npm in `packageManager`. This repository has no `packageManager` field today, so nothing changes now; the input keeps a later field from adding a cache to the release path. v7 no longer exports a placeholder `NODE_AUTH_TOKEN` with `registry-url`; npm trusted publishing (OIDC) does not use it, and npm 10.9.9 and 11.6.1 read the public registry (`npm view`, `npm audit signatures`) with the token variable unset.
  - `actions/upload-artifact` v4.6.2 (`ea165f8`) to v7.0.2 (`cf430e030ddbb5b0abf93d22962f4752f3646cd9`), in `publish.yml` and `scorecard.yml`.
  - `actions/download-artifact` v4.3.0 (`d3f86a1`) to v8.0.2 (`9000827ccba6bdab643e8b6fd33ac0654aef8333`), in `publish.yml`. upload-artifact has no v8; download-artifact v8 is the release that reads v7's uploads (including unzipped single-file uploads) and now fails the step on a digest mismatch by default. `publish.yml` downloads by name, so the v5 change to downloads by artifact ID does not apply.
  - `github/codeql-action` (`init`, `analyze`, `upload-sarif`) v4.37.0 (`99df26d`) to v4.39.6 (`819595899d1cfe1cc8699600736abce75d59edb3`), in `codeql.yml` and `scorecard.yml`. The old pin was already on v4, not v3.
  - `ossf/scorecard-action` v2.4.3 (`4eaacf0`) to v2.6.0 (`23f22cd43608bae7a1f1fa2603d7314dee9538a5`), in `scorecard.yml`. `publish_results: false` is unchanged; the new `fail_on_publish_error` input defaults to `false`.
- Release workflows move from Node 20.20.2, end of life since 2026-04-30, to Node 22.24.0 (LTS, 2026-12-07): `publish.yml` pins it in `env.NODE_VERSION` for every job, and `registry-publish.yml` uses the same version. The tarball does not depend on the Node version: `v0.11.0` rebuilt with Node 22.24.0 and npm 10.9.9 packs to sha256 `9627e2f55660581533b6de2e3c180437f9fd42353e5296aeacfe31dfa0ad18c4`, the same bytes npm serves for 0.11.0, which CI built with Node 20.20.2. CI still tests Node 20 and 22, and `engines` stays `>=20`.

- Release workflow: pin one exact Node.js release, `NODE_VERSION: '20.20.2'` in the workflow-level `env`, and use it in every `setup-node` step of `publish.yml` (`verify`, `rebuild`, `publish`, `verify-public`) instead of the floating `'20'`. 20.20.2 is the newest 20.x in `https://nodejs.org/dist/index.json` as of 2026-12-12 (released 2026-03-24, bundled npm 10.8.2); the `v0.11.0` tag run (run 49026682949) resolved `'20'` to the same release. `verify` and `rebuild` print `node --version` and `npm --version` before packing and fail if Node is not the pinned release. Node.js 20 reached end of life on 2026-04-30 (nodejs/Release `schedule.json`), so a later change should move the pin to a supported line after a tag rebuild shows the tarball is unchanged. `registry-publish.yml` and the CI matrix keep their existing major-version settings.
- Release workflow: the `rebuild` job now passes the rebuilt tarball's sha256 and file name to `publish` as job outputs (`needs.rebuild.outputs.sha256`, `needs.rebuild.outputs.tarball`) instead of uploading a `rebuild-sha256` artifact. `rebuild` refuses to set the outputs unless it packed exactly one `mcp-kinetic-gain-*.tgz` with a 64-character lowercase hex sha256. `publish` reads both values through `env`, not by interpolation into the script, requires the same format and the exact expected file name, and compares the sha256 with the verified tarball before the npm state check. `rebuild` now checks that its checkout is `$GITHUB_SHA`.
- Release workflow: add a read-only `rebuild` job (`contents: read`, no environment, no `id-token`) that runs in parallel with `verify` from a fresh checkout of the tag, runs `npm ci --ignore-scripts`, `npm run build` and `npm pack --ignore-scripts`, and uploads only the tarball's sha256. `publish` now needs both jobs and, before the npm state check, fails unless the verified tarball and the rebuilt tarball have the same sha256, so a mismatch can neither publish nor take the already-published skip path. This guards against code that runs during `verify` (install scripts, tests) changing `dist` before the pack. Two clean local builds of `0830309` (Node 24.11.0, npm 11.6.1, Windows), and a third that ran the full verify sequence first, produced the same tarball sha256 `9627e2f55660581533b6de2e3c180437f9fd42353e5296aeacfe31dfa0ad18c4`; the check has not yet run on a tag.
- Release workflow: move post-publish npm verification into a read-only `verify-public` job that polls the exact version record for up to 10 minutes with backoff (5 s doubling to 60 s). It still requires the verified tarball's sha512 integrity and a provenance attestation, and now fails at once when a record names a different package, version or tarball. A timeout can be retried with "Re-run failed jobs" without re-running `npm publish`; the GitHub Release job still waits for verification. In the `v0.11.0` run the previous 60-second window expired before npm served the record.
- Release workflow: before `npm publish`, the publish job reads the exact npm version record. HTTP 404 publishes; a record with this package, version and the verified tarball's sha512 integrity skips the publish with a notice (the case where npm accepted the tarball and the job then failed); any other answer, including a different integrity or an unexpected HTTP status, fails the job. The verify job's unused-version check is unchanged.
- Release workflow: `verify-public` now fetches the attestation bundle from `dist.attestations.url`, decodes the SLSA statement from the DSSE envelope and requires workflow repository `https://github.com/mizcausevic-dev/mcp-kinetic-gain`, path `.github/workflows/publish.yml`, ref `refs/tags/<tag>`, the tag's source commit, and the verified tarball's sha512 as subject. It reads the statement npm stored; it does not re-verify the Sigstore signature.
- Release workflow: the `publish` and `release` jobs run in the `release` GitHub environment, whose deployment policy admits only `v*` tags. Release materials are kept for 30 days instead of 7 so "Re-run failed jobs" can still download them for GitHub's whole re-run window.
- MCP Registry workflow: refuse to run unless dispatched from `main` or a `v*` tag, require a tag to point at a commit on `main` and match `server.json`, and check out without persisted credentials.
- MCP Registry workflow: update the pinned `mcp-publisher` from v1.8.1 to v1.8.26 (linux_amd64 SHA-256 `0236fbded8db89b856ac1497158895350e29343e57d6106647ee30cd570af2e6`). The tarball's Sigstore bundle was verified with cosign v3.1.6 against the upstream `release.yml` workflow identity at `refs/tags/v1.8.26`, and the digest matches the upstream checksums file and the GitHub asset digest. The linux binary's `validate` accepted this repository's `server.json`. v1.8.26 has not yet run a publish here; `mcp-publisher validate` still runs before login and publish.
- Docs: record the 2026-12-12 npm, MCP Registry, tag and GitHub Release state for `0.11.0` in `docs/REGISTRIES.md`.

## [0.11.0] - 2026-12-12

- Migration from 0.10.0: correct AI Tutor Cards that declare an under-13 audience with `coppa_compliant=false` or a minimum age above the maximum age; pass canonical HTTPS hostname origins (no credentials, path, query, fragment or IP literal) to `aeo_well_known_url` and `tutor_card_well_known_url`; use kebab-case `tutor_id` values. Do not match on validation error text, which now comes from Zod 4.
- **Breaking input change:** `tutor_card_validate`, `tutor_card_fetch`, `tutor_card_inspect`, `tutor_card_subject_check` and CLI validation of Tutor Cards now reject an under-13 audience with `coppa_compliant=false` and a reversed age range. In 0.10.0, `tutor_card_validate` returned `valid: true` for the COPPA case with a failing `coppa_check`. `tutor_card_coppa_check` still parses the disclosure without these rules and returns the `coppa_violation` structured error, now worded as needing correction and independent review before procurement.
- **Breaking input change:** `aeo_well_known_url` rejects origins that are not HTTPS hostnames or that carry credentials, a path, a query, a fragment or an IP literal. `tutor_card_well_known_url` also rejects a port, `localhost`, `.local` hosts and a `tutor_id` that is not kebab-case. `aeo_fetch`, `aeo_inspect` and `aeo_get_claim` keep the 0.10.0 URL construction; the guarded fetch still enforces the network destination boundary.
- Move the runtime `zod` dependency from `^3.23.0` to `^4.6.7` and use the two-argument `z.record` form in the bundled schemas. Refresh the lockfile for vulnerable MCP SDK transitive packages (in #56), then update `@hono/node-server` 2.1.5 to 2.1.11, `hono` 4.13.11 to 4.13.26 and `cross-spawn` 7.0.6 to 7.1.2 so `npm audit --audit-level=high` passes again. The lockfile is not part of the npm tarball; installs resolve these within the MCP SDK's declared ranges.
- Shorten the MCP Registry description in `server.json` to fit the Registry's 100-character limit and add a test that keeps it there.
- Docs: add a Mermaid architecture diagram to the README showing the stdio transport, the 75 tool descriptors by family as counted in `src/tools.ts`, the schema and guarded-fetch layers, and the optional token-authenticated live audit-stream path.

## [0.10.0]

- Migration from 0.9.3: replace `occurred_at` with `discovered_at` when calling `defensetech_check_dfars_72h_clock`; configure both `AUDIT_STREAM_URL` and `AUDIT_STREAM_TOKEN` for live audit tools; stop passing unsupported `since_id` to `audit_events_query` and use one filter at a time. No change to the offline audit tools.
- Require the audit-stream service's bearer token for all three live audit tools, refuse remote plaintext or URL-embedded credentials, and suppress untrusted error details. Remove the unsupported `since_id` query option and reject combined kind/source filters rather than returning incomplete results. Live audit use now requires both `AUDIT_STREAM_URL` and `AUDIT_STREAM_TOKEN`; existing URL-only configurations fail closed.
- Reject malformed supplied audit query filters and payloads before network access; validate every rubric row before inferring a Decision Card status so an unknown result cannot produce an approval preview. Require the expected HTTP status and response shape before reporting a live audit call as successful; mark these structured errors as MCP tool errors.
- Separate release verification, OIDC npm publication, and GitHub Release writes into least-privilege jobs. Require the release tag to point to a commit on main and publish the checksummed tarball that passed verification.
- Fail closed when a positive Decision Card is passed to the local policy-bundle preview. Access grants require the live policy engine's trusted buyer attestation, scoped vendor and action, and effective-window checks.
- Reject unknown or incomparable DefenseTech human-user requirements, invalid discovery and filing timestamps, pre-discovery filings, ITAR foreign-person claims without a tokenized license, and non-HTTPS cross-binding references.
- **Breaking input change:** `defensetech_check_dfars_72h_clock` now requires `discovered_at` instead of `occurred_at`. The event invariant requires `event.discovered_at`; an event's `timestamp` does not establish discovery. DFARS 252.204-7012 defines the 72-hour period from discovery: https://www.acquisition.gov/dfars/252.204-7012-safeguarding-covered-defense-information-and-cyber-incident-reporting.
- Replace advisory-affected `fast-glob` with `tinyglobby` for CLI globs and update the MCP SDK and transitive packages. Refresh public tool descriptions to distinguish deterministic checks from legal or access decisions.

## [0.9.3] - 2026-09-29

Published to npm and the official MCP Registry. The GitHub Release includes a
CycloneDX workspace dependency SBOM.

### Fixed

- Block unspecified and other nonpublic IP destinations, revalidate every URL redirect, and cap remote JSON response bodies and redirects.
- Validate Claims Decision Cards against the bundled schema and make CLI validation fail when no files match or a command is mistyped.
- Escape GitHub Actions annotations emitted by the CLI so unusual file names cannot inject workflow commands.
- Bound optional live audit-stream event and response sizes, reject redirects, and mark event emission as a mutating tool.
- Update vulnerable lockfile dependencies and gate future CI/publish runs on the npm audit.
- Pin and verify the MCP Registry publisher binary and verify the exact npm and Registry name/version during manual publication.
- Correct public installation, tool-count, licensing, and registry-status documentation.

## [0.9.2] - 2026-08-24

Security fix commit and tag. This version was not published to npm or the MCP Registry as of the 2026-09-29 review.

### Fixed

- Fixed SSRF and DNS-rebinding exposure in every url/origin-accepting tool
  (20 tools across 8 specs). `fetchJson()` now validates the target before
  fetching and, for hostnames, re-validates again at the moment the socket
  connects rather than trusting an earlier DNS answer, closing a
  check-then-connect gap an attacker's own DNS server could otherwise use.
- Added IPv4-mapped and IPv4-compatible IPv6 address handling to the same
  guard (`::ffff:a.b.c.d` and the deprecated `::a.b.c.d` forms), which
  previously bypassed every blocked-range check entirely.
- Added response size and shape validation to `aeo_fetch`, which previously
  returned whatever a remote host sent back with no validation at all.

## [0.9.1] - 2026-08-04

Version alignment. 0.9.1 is published on npm, so this brings `package.json`,
the lockfile, `server.json` and this changelog onto that same version. **No code
change: `src/` and `tests/` are byte-identical to 0.9.0.**

### Changed

- Version fields aligned to 0.9.1 across `package.json`, `package-lock.json`,
  `server.json` and this changelog, satisfying the release metadata drift guard
  in `tests/tool-count.test.ts`.

### Notes

- Two HIGH advisories (`ip-address` SSRF and trust-boundary bypass, `fast-uri`
  host confusion) were reported against the committed lockfile. They do **not**
  reach consumers: a published library ships no lockfile, so installs resolve
  from the ranges in `package.json`. Verified by installing the package fresh,
  which resolves `ip-address@10.4.0` and `fast-uri@3.1.5` and audits clean at
  every severity.
- The lockfile bump is deliberately left to Dependabot, which was enabled on
  this repository on 2026-08-04. A lockfile regenerated on Windows omits the
  `wasm32-wasi` optional branch that Linux CI expects, which breaks `npm ci`.
  Dependabot generates its lockfiles on Linux and avoids that trap.

## [0.9.0] - 2026-07-04

Adds the AI Claims Decision Card as the twelfth Suite spec and reconciles the
distribution metadata and generated documentation with the 75-tool server.

### Added

- Four deterministic Claims Decision Card tools: `claims_card_validate`,
  `claims_card_inspect`, `claims_card_sign`, and `claims_card_chain`.
- Claims Card schema, CLI auto-detection via `claims_card_version`, handler
  wiring, and validation/signing/chain-integrity tests.

### Changed

- README: replaced the stale partial tool table with the complete generated
  75-tool catalog inside registry scanners' first 8,000-character window.
- Header comments and the startup banner now derive or assert the 75-tool count.
- `server.json`, `package.json`, and the lockfile now match the published npm
  package at v0.9.0.
- Vitest upgraded to 4.1.10 and transitive runtime packages refreshed; npm
  audit reports zero known vulnerabilities.
- CLI help now reports all 12 specs and both decision-card discriminator keys.
- Stripped em dashes from registry-scanned catalog content.

### Notes

- v0.9.0 is already published to npm; this metadata reconciliation does not
  require another npm publish.

## [0.8.0] - 2026-05-31

**DefenseTech 6-pack tooling.** 8 new MCP tools wrapping the DefenseTech audit-stream + 3-axis vault contract + CMMC L2/L3 evidence-bundle semantics so a Claude chat can validate / resolve / classify DefenseTech artifacts directly. **71 tools total** (63 prior + 8 DefenseTech).

### Added

- `defensetech_vault_resolve_3axis` — resolve a (CUI tier, export-control status, foreign-person restriction) tuple against a 3-axis vault contract → most-restrictive intersected policy. The DefenseTech runtime-policy operator.
- `defensetech_audit_event_check_invariants` — run all 3 DefenseTech invariants (CUI distribution-statement + ITAR us-person + DFARS 72-hour wall-clock) against a single audit event.
- `defensetech_check_dfars_72h_clock` — pure clock check: filed_at vs occurred_at vs 72h budget. Returns elapsed_hours, within_window, overrun_hours.
- `defensetech_check_cui_distribution_statement` — DoDI 5230.24 invariant per CUI tier.
- `defensetech_check_itar_us_person` — 22 CFR 120.62 us-person verification + 22 CFR 120.50 deemed-export rule with DDTC license number support.
- `defensetech_incident_classify_event_type` — given a freeform incident description, classify into one of the 22 DefenseTech Incident Card event_types (largest Incident Card profile in the Suite).
- `defensetech_summarize_cmmc_evidence_bundle` — family coverage + outcome distribution + orphan-failure detection + SPRS-when-7019/7020 invariant check.
- `defensetech_vault_contract_cross_binding_check` — syntactic validation of `cross_binding_refs` (DefenseTech-unique REQUIRED schema field).

### Wiring

- New handler module `src/handlers/defensetech.ts` (zero new runtime deps).
- Imports + handler registry entries added to `src/server.ts`.
- 8 tool definitions appended to `src/tools.ts`.
- Server version string bumped 0.6.0 → 0.8.0.

All 126 existing vitest tests still pass. Typecheck clean.

## [0.7.1] - 2026-05-24

**Registry distribution.** Metadata-only release that makes the server
publishable to the MCP registries.

### Added

- `mcpName` field in `package.json` (`io.github.mizcausevic-dev/mcp-kinetic-gain`)
  — the npm-package ownership marker the MCP Registry validates on publish.
- `server.json` (official MCP Registry manifest), `smithery.yaml`, `glama.json`,
  `llms-install.md`, and `docs/REGISTRIES.md` — see the repo root.

No tool or behavior changes from 0.7.0.

## [0.7.0] - 2026-05-20

**Live audit-stream.** Adds `audit_event_emit`, `audit_events_query`, and
`audit_chain_verify_live` so an agent can read and write the hash-chained
audit-stream spine directly (against a running `audit-stream-py` via
`AUDIT_STREAM_URL`), alongside the offline audit tools. 63 tools total.

## [0.6.0] - 2026-05-15

**Implementation-tooling preview** — the unified server now wraps the v0.1.0
Kinetic Gain implementation stack (procurement-decision-api,
policy-as-code-engine, hash-attestation-rs, audit-stream-py,
incident-correlation-rs, aeo-validator-service) at preview scale. Every new
tool is deterministic and read-only — there's no LLM-in-the-loop math and no
HTTP round trip.

### Added — 13 new tools (47 → 60 total across 11 specs + 5 cross-cutting ops)

**Decision Intelligence preview** (mirrors procurement-decision-api +
policy-as-code-engine):

- `decision_card_infer_status` — given a rubric, returns the right
  `decision.status` (any `fail` → `rejected-with-remediation`; any `partial` /
  `pass-with-condition` → `approved-with-conditions`; all `pass` → `approved`;
  empty / all `n/a` → `pending`).
- `decision_card_to_policy_bundle` — Decision Card → PolicyBundle preview
  matching `policy-as-code-engine`'s `POST /bundles/from-decision-card`.
- `decision_card_signature_check` — structural signature audit + canonical
  hash (pair with `attestation_verify` for cryptographic verification).

**Incident remediation** (mirrors incident-correlation-rs single-hop):

- `incident_affected_walk` — flatten an Incident Card's `affected` block into
  `[{ uri, kind }]`. Seed list for full Suite-graph BFS.
- `incident_remediation_plan` — per-URI Action + Urgency. `vendor` /
  `product` → `request_review`; agent / tool / tutor-card → `revalidate`.
  Urgency table follows incident severity.

**Hash attestation** (matches `hash-attestation-rs` wire format):

- `attestation_canonical_hash` — `sha256:<hex>` over canonical JSON of any
  value. Same convention every other implementation repo uses.
- `attestation_verify` — verify an ed25519 envelope (algorithm /
  signed_hash / signature / key_url / signed_at) against a body + public
  key. Public key accepted as 64-char hex or base64.
- `attestation_inspect` — structural validation of an Attestation envelope.

**Audit-stream events** (matches `audit-stream-py` wire format):

- `audit_event_compose` — build a ready-to-POST GovernanceEvent (event_id,
  prev_hash linkage, computed hash). Rejects unknown event kinds.
- `audit_chain_verify` — walk an event array, verify monotonic event_id +
  prev_hash linkage + self-consistency. Returns the same shape as
  audit-stream-py's `GET /verify`.
- `audit_event_inspect` — single-event validation with self-consistency check.

**Cross-spec operations**:

- `suite_doc_detect_spec` — detect spec by `*_version` field across all 11
  Suite specs.
- `suite_doc_drift` — structural diff between two doc versions (matches the
  `DriftReport` shape `aeo-validator-service` emits for watch rechecks).

### Added

- `canonicalJsonSha256` helper in `src/common.ts` — distinct from existing
  `canonicalSha256` (which is text-content / AI Evidence convention). The new
  one is the structural / parsed-value convention used by the implementation
  stack.
- `@noble/ed25519` v2 as a runtime dep for signature verification.

### Quality

- 126 tests passing (96 pre-existing + 30 new across the 13 v0.6 tools).
- TypeScript strict clean.
- CI matrix Node 20 + 22 unchanged.

## [0.5.2] - 2026-05-14

### Added — Spec #11

- **AI Procurement Decision Card** support. The eleventh Kinetic Gain Protocol Suite spec, and the first buyer-side artifact. A Decision Card records the outcome of a procurement review of one or more vendor declarations.
- Four new MCP tools: `decision_card_well_known_url`, `decision_card_fetch`, `decision_card_validate`, `decision_card_inspect`.
- Discriminator: top-level `decision_card_version` field. Well-known path: `/.well-known/decisions/{decision_id}.json`.
- `decisionCardSchema` in `src/schemas.ts` enforces conditional rules via `superRefine`: `status=approved-with-conditions` or `rejected-with-remediation` requires a non-empty `conditions` array; `status=withdrawn` requires a `withdrawal` block; `publication.is_public=true` requires `publication.publication_uri`.
- 10 new tests covering happy path + every conditional rule + URL handling. Total test count: 86 → 96.
- CLI dispatcher and `kg-validate-action@v0.1.1` updated in parallel — Decision Cards are auto-detected and validated by both `mcp-kinetic-gain validate` and the GitHub Action.

### Updated

- Tool count: 43 → 47.
- Spec count: 10 → 11.
- All headline numbers across README + package.json description.

## [0.5.1] - 2026-05-13

### Added
- **CLI mode.** The same binary now doubles as a Suite JSON validator outside any MCP host: `mcp-kinetic-gain validate <paths...>` (also `--help`, `--version`). Auto-detects which of the ten Suite specs each input belongs to via its top-level version field and validates against the bundled zod schemas. GitHub-Actions-aware output (`::error::` annotations when `GITHUB_ACTIONS=true`). Exit codes: `0` pass, `1` fail, `2` no recognized spec, `3` usage error.
- `fast-glob` runtime dependency for glob expansion in the CLI.
- 12 new tests covering CLI dispatch (`--help`, `--version`, unknown flags, fallthrough to MCP) and `validate` behavior (pass, fail, parse error, unrecognized, mixed batches). Total test count: 86.

### Fixed
- Entry-point detection was broken on Windows. The previous `import.meta.url === \`file://\${argv[1]}\`` comparison failed because Node emits `file:///C:/...` (three slashes) for absolute Windows paths, but the constructed string had two. Replaced with `pathToFileURL(argv[1]).href === import.meta.url`, which is robust on both Windows and Unix.
- `fast-glob` patterns on Windows now normalize backslashes to forward slashes defensively (backslashes are glob escape characters in fast-glob's pattern dialect).

### Unchanged
- All 43 MCP tools and their behavior, the schemas, the well-known URLs, the cross-spec tools (`aup_check_compliance`, `incident_index_fetch`). Running `mcp-kinetic-gain` with no arguments still launches the stdio MCP server — existing Claude Desktop / Cursor configs continue to work.

### Published via
- First release through the new tag-driven GitHub Actions auto-publish workflow (`.github/workflows/publish.yml`) — `git tag v0.5.1 && git push --tags` triggered the build → test → publish pipeline. npm provenance attestation included.

## [0.5.0] - 2026-05-13

### Published
- First publish to the npm registry as **unscoped `mcp-kinetic-gain`**. Install with `npm i -g mcp-kinetic-gain` or run with `npx -y mcp-kinetic-gain`.
- 43 tools across all ten Kinetic Gain Protocol Suite specs: AEO Protocol, Prompt Provenance, Agent Cards, AI Evidence Format, MCP Tool Cards, AI Tutor Cards, Student AI Disclosure, Classroom AI AUP, Clinical AI Disclosure, and AI Incident Card.
- Headline cross-spec tools: `aup_check_compliance` (joins a Classroom AI AUP and a Student AI Disclosure into a machine-readable allow/deny call) and `incident_index_fetch` (aggregates a vendor's public `/.well-known/ai-incidents.json` registry).
- 74-test suite covering every tool's happy path plus error paths, including a live local-HTTP synthetic-index test for `incident_index_fetch`.

### License clarification
- The server (this repo): **AGPL-3.0**. Reference implementation. Commercial SaaS hosts must share modifications back.
- The Suite specs themselves: **MIT**. Maximally permissive. The split is deliberate.

## [1.0.0] - 2026-05-12

### Released
- Shipped **mcp-kinetic-gain** as a public artifact for teams dealing with mcp governance.
- Packaged the current implementation, documentation, validation flow, and proof surfaces into a repo that can be reviewed by technical and operating stakeholders.
- Clarified the core problem the project is addressing: tool-surface drift, weak schema review, and fragile governance around agent-connected systems.

### Why this mattered
- Existing approaches in traditional AppSec tools, cloud posture products, and generic observability stacks were useful for parts of the workflow.
- They still left out an operator-visible layer that could explain tool exposure, control posture, and prompt-driven risk in one place.
- This release made the repo read like an operational capability rather than a narrow technical demo.

## [0.1.0] - 2026-03-17

### Shipped
- Cut the first coherent internal version of **mcp-kinetic-gain** with stable domain objects, review surfaces, and decision outputs.
- Established the first reviewable version of the architecture described as: Unified MCP server exposing all 5 Kinetic Gain Protocol Suite specs as tools (18 total across AEO, Prompt Provenance, Agent Cards, AI Evidence, MCP Tool Cards). One Claude Desktop config entry. Companion to kinetic-gain-visualizer.
- Focused the repo around actionability instead of passive reporting.

## [Prototype] - 2025-02-08

### Built
- Built the first runnable prototype for the repo's main workflow and decision model.
- Validated the concept against pressure points such as MCP governance gaps, prompt injection, destructive tool exposure, and weak evidence chains.
- Used the prototype phase to test whether the project could drive action, not just present information.

## [Design Phase] - 2022-11-06

### Designed
- Defined the system around operator-first and decision-legible outputs.
- Chose interfaces and examples that made sense for platform engineering, AI governance, and security teams.
- Avoided reducing the project to a generic dashboard, CRUD app, or fashionable wrapper around the stack.

## [Idea Origin] - 2022-03-06

### Observed
- The original idea surfaced while looking at how teams were handling tool-surface drift, weak schema review, and fragile governance around agent-connected systems.
- The recurring pattern was that teams had data and tools, but still lacked a usable operating layer for the hardest decisions.

## [Background Signals] - 2022-08-09

### Context
- Earlier platform, governance, and operator-tooling work made one pattern hard to ignore: the systems that create the most drag are often the ones with partial controls and weak operational coherence, not the ones with no controls at all.
- That pattern shaped the thinking behind this repo well before the public version existed.
