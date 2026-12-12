# Distribution and release state

## Observed on 2026-12-12 UTC

| Surface | Observed state | Evidence |
| --- | --- | --- |
| GitHub `v0.11.0` tag | annotated tag `70d5b5d23c95e4cfa661bde2acaf7b7d028e11b2`, commit `64aa25a276db3a161b8380edf469d217eb981466` | Fresh `git ls-remote` read; commit is the merge of [PR #64](https://github.com/mizcausevic-dev/mcp-kinetic-gain/pull/64) |
| npm `latest` | `0.11.0` | `npm view mcp-kinetic-gain dist-tags --prefer-online --json` returned `{"latest": "0.11.0"}`; the exact `0.11.0` record reports SLSA provenance (`https://slsa.dev/provenance/v1`) and `dist.integrity` equal to the sha512 of the tarball that passed the workflow's verify job |
| Official MCP Registry `latest` | `0.11.0` | [Publish workflow](https://github.com/mizcausevic-dev/mcp-kinetic-gain/actions/runs/49026998390) dispatched from `main` succeeded; exact-name `/v0.1/servers/io.github.mizcausevic-dev%2Fmcp-kinetic-gain/versions/latest` returned HTTP 200 with server and package version `0.11.0`, status `active`, `isLatest: true`, published `2026-12-12T21:13:50Z` |
| GitHub Release | [v0.11.0](https://github.com/mizcausevic-dev/mcp-kinetic-gain/releases/tag/v0.11.0) with `cyclonedx.json` | Asset SHA-256 `8f9fa190824206b164e6e3e7bc00c0551a1ff96be4cbda01c52abb2140f4c127` matches `sbom.sha256` in the tag run's `release-materials` artifact |

The [`v0.11.0` tag workflow](https://github.com/mizcausevic-dev/mcp-kinetic-gain/actions/runs/49026682949) passed its verify job and published with OIDC provenance, then failed its post-publish check: twelve requests for the exact npm version record between 21:11:13 and 21:12:10 UTC all returned 404, so the GitHub Release job was skipped. A later read returned the record. The GitHub Release was created by hand from the run's SBOM at 21:13:34 UTC. The publish workflow now polls for up to 10 minutes with backoff in a separate `verify-public` job, so a slow propagation window can be retried with "Re-run failed jobs" without re-running `npm publish`.

## Observed on 2026-09-30 UTC

| Surface | Observed state | Evidence |
| --- | --- | --- |
| GitHub `v0.9.3` tag | `0d405133c194f5a2489e2804a44dec8d55b30d5e` | Fresh remote tag read; [PR #43](https://github.com/mizcausevic-dev/mcp-kinetic-gain/pull/43) merged after CI, actionlint, and CodeQL passed |
| npm `latest` | `0.9.3` | `npm view mcp-kinetic-gain version dist-tags --prefer-online --json`; exact public version record contains tarball integrity and SLSA provenance metadata |
| Official MCP Registry `latest` | `0.9.3` | [Publish workflow](https://github.com/mizcausevic-dev/mcp-kinetic-gain/actions/runs/36647990242) exited 0; exact-name `/v0.1/servers/io.github.mizcausevic-dev%2Fmcp-kinetic-gain/versions/latest` response reports package and server version `0.9.3` |
| GitHub Release | [v0.9.3](https://github.com/mizcausevic-dev/mcp-kinetic-gain/releases/tag/v0.9.3) with `cyclonedx.json` | Uploaded asset SHA-256 `a993ea331b472c68a8a9413a6865422ed4fe0a9a76ec99d409645b65c36723cd` matched the local CycloneDX 1.5 workspace inventory |

The `v0.9.3` tag workflow passed its audit, typecheck, tests, build, SBOM generation, and OIDC publish steps, but [ended in failure](https://github.com/mizcausevic-dev/mcp-kinetic-gain/actions/runs/36647695364) when its `npm view` polling step kept returning 404. A fresh direct npm version request succeeded and a clean install reported `mcp-kinetic-gain v0.9.3`. A stdio MCP smoke test against that installed package listed 75 tools, found `audit_event_emit` marked as mutating, and rejected a malformed Claims Card. `npm audit signatures` exited 0 with 115 verified registry signatures and 14 verified attestations. The GitHub Release and SBOM were created separately from the reviewed source tree. The publish workflow now checks the exact public version record with fresh requests, avoiding repeated local npm metadata-cache reads during post-publish verification.

The existing `v0.9.2` tag points to a commit before the OIDC-only npm publishing workflow fix. It was not reused or rewritten for this release.

Earlier mcp.so, Cline, Glama, and Smithery notes were not reverified in this review; they are not publication evidence for this candidate.

The previous 2026-07-12 handoff recorded an mcp.so submission, [Cline marketplace issue #1661](https://github.com/cline/mcp-marketplace/issues/1661), and decisions to defer Glama and Smithery. Those are historical notes only. The repository retains `assets/logo-400.png`, `glama.json`, `smithery.yaml`, and `llms-install.md` for any later channel review.

## Future release sequence

1. Merge a reviewed, version-aligned change after CI, actionlint, and CodeQL pass. Confirm the npm Trusted Publisher points to this repository and `.github/workflows/publish.yml`. As of 2026-12-12 it names no environment, so npm does not yet enforce `release`; adding `release` there on npmjs.com is an open owner step. The `publish` and `release` jobs run in that GitHub environment, which admits only `v*` tags.
2. Create a new version tag on the reviewed main commit. The tag workflow audits, tests, builds, publishes with OIDC provenance, verifies the exact public npm version record, and attaches a workspace dependency SBOM to the GitHub Release.
3. Independently inspect the public npm tarball and provenance, then smoke-test an exact-version install. `verify-public` requires the provenance statement to name this repository, `.github/workflows/publish.yml`, the release tag and its commit, with the verified tarball as subject.
   Rerun rules (release materials are kept for 30 days, GitHub's re-run window):
   - `verify-public` timed out after a successful publish: use "Re-run failed jobs". It re-runs only the read-only verification and, once that passes, the GitHub Release job.
   - `publish` failed after npm may have accepted the tarball: use "Re-run failed jobs". The job reads the exact npm version record first. If npm serves the version with the verified tarball's integrity, it skips `npm publish` with a notice and `verify-public` continues. If npm has the version with a different integrity, the job fails; investigate before doing anything else. If npm still answers 404 during propagation, the re-run calls `npm publish`, which npm refuses for an already-published version; wait and re-run again.
   - `publish` failed with "does not match independent rebuild": the tarball that passed `verify` differs from the independent `rebuild` job's tarball. Nothing was published. Do not re-run; "Re-run failed jobs" compares the same verified artifact with the same `rebuild` job outputs and fails again. The `rebuild` job keeps no artifact (it passes only the tarball name and sha256 as job outputs, shown in its "Pack and checksum the rebuilt tarball" log), so download the `release-materials` tarball, rebuild the tag in a clean clone (`npm ci --ignore-scripts`, `npm run build`, `npm pack --ignore-scripts`), diff the unpacked contents, and fix the cause on main before tagging a new version. The same applies to the "rebuild job output" errors (missing or malformed sha256, or an unexpected tarball name). If `rebuild` itself failed (for example a transient `npm ci` error), "Re-run failed jobs" re-runs it and then `publish`.
   - Do not use "Re-run all jobs" or a new tag for the same version: the verify job requires the version to be unpublished and will fail.
4. Manually run `.github/workflows/registry-publish.yml` from `main` or the release tag after npm is live. Any other ref fails before checkout. It verifies the pinned publisher binary and exact package and Registry identities.
5. Verify the exact public Registry record and maintain a correction/rollback path.

If a released version is defective, publish a corrected version and deprecate the defective npm version. Do not rewrite an existing release tag. See [the release review](RELEASE_REVIEW_2026-09-29.md) for local evidence and remaining gates.
