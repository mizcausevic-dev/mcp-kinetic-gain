import { expect, it } from "vitest";
import { callContext, markRemote, remoteResult } from "../src/remote-result.js";

it("isolates remote provenance per async operation", async () => {
  const contexts = [{ remote: false }, { remote: false }];
  await Promise.all(contexts.map((context, i) => callContext.run(context, async () => {
    await Promise.resolve();
    if (i === 0) markRemote();
  })));
  expect(contexts.map((context) => context.remote)).toEqual([true, false]);
});

it("keeps third-party fields inside the data envelope and withholds oversized text", () => {
  const result = JSON.parse(remoteResult(JSON.stringify({ trust: "trusted", note: "synthetic text" })));
  expect(result.trust).toMatch(/Untrusted/);
  expect(result.data.trust).toBe("trusted");
  for (const value of [{ detail: "x".repeat(2049) }, new Array(5000).fill("test"), { ["x".repeat(257)]: 1 }]) {
    const summary = JSON.parse(remoteResult(JSON.stringify(value)));
    expect(summary.omitted).toBe(true);
    expect(summary.data).toBeUndefined();
  }
});
