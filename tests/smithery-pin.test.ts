import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

describe("smithery.yaml", () => {
  it("runs the version in package.json, not whatever npm serves", () => {
    const { version } = JSON.parse(read("package.json")) as { version: string };
    expect(read("smithery.yaml")).toContain(`'mcp-kinetic-gain@${version}'`);
  });
});
