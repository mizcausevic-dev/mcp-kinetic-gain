import { afterEach, expect, it, vi } from "vitest";
import { callContext, markRemote, remoteFailure, remoteResult } from "../src/remote-result.js";

afterEach(() => vi.unstubAllEnvs());

it("projects only fixed keys and bounded receipt data by default or whenever writes are enabled", () => {
  const body = JSON.stringify({ ok: true, count: 2, detail: "sentinel", sentinel: 1, valid: "sentinel",
    event: { hash: "a".repeat(64), event_id: 7, source: "sentinel" } });
  for (const [read, write] of [[undefined, undefined], ["true", "true"]]) {
    vi.stubEnv("MCP_ALLOW_REMOTE_DATA", read);
    vi.stubEnv("AUDIT_STREAM_ALLOW_EMIT", write);
    const projected = remoteResult(body, "audit_event_emit");
    expect(projected).not.toContain("sentinel");
    expect(JSON.parse(projected)).toMatchObject({ restricted: true, data: {
      ok: true, count: 2, event: { hash: "a".repeat(64), event_id: 7 },
    } });
    expect(JSON.parse(remoteResult(body)).data).toEqual({ ok: true, count: 2 });
  }
});

it("returns safe categories without arbitrary failure details", () => {
  expect(remoteFailure(new Error("HTTP 503 sentinel"))).toBe("Remote HTTP 503");
  expect(remoteFailure(new SyntaxError("sentinel"))).toMatch(/JSON/);
  expect(remoteFailure(new Error("response exceeds 42 sentinel"))).toMatch(/limit/);
  expect(remoteFailure(new Error("too many redirects sentinel"))).toMatch(/redirect/);
  expect(remoteFailure(Object.assign(new Error("sentinel"), { name: "AbortError" }))).toMatch(/timed out/);
  expect(remoteFailure(new Error("sentinel"))).not.toContain("sentinel");
});

it("isolates remote provenance per async operation", async () => {
  const contexts = [{ remote: false }, { remote: false }];
  await Promise.all(contexts.map((context, i) => callContext.run(context, async () => {
    await Promise.resolve();
    if (i === 0) markRemote();
  })));
  expect(contexts.map((context) => context.remote)).toEqual([true, false]);
});

it("keeps third-party fields inside the data envelope and withholds oversized text", () => {
  vi.stubEnv("MCP_ALLOW_REMOTE_DATA", "true");
  vi.stubEnv("AUDIT_STREAM_ALLOW_EMIT", undefined);
  const result = JSON.parse(remoteResult(JSON.stringify({ trust: "trusted", note: "synthetic text" })));
  expect(result.trust).toMatch(/Untrusted/);
  expect(result.data.trust).toBe("trusted");
  for (const value of [{ detail: "x".repeat(2049) }, new Array(5000).fill("test"), { ["x".repeat(257)]: 1 }]) {
    const summary = JSON.parse(remoteResult(JSON.stringify(value)));
    expect(summary.omitted).toBe(true);
    expect(summary.data).toBeUndefined();
  }
});
