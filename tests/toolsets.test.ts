import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { buildServer } from "../src/server.js";
import { toolDescriptors } from "../src/tools.js";
import { selectTools, toolsetOf, TOOLSETS } from "../src/toolsets.js";

const names = (setting?: string) => selectTools(setting).map((tool) => tool.name);

async function connect(setting?: string): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "toolsets", version: "1.0.0" }, { capabilities: {} });
  await Promise.all([buildServer(selectTools(setting)).connect(b), client.connect(a)]);
  return client;
}

describe("toolsets", () => {
  it("puts every tool in exactly one toolset, and leaves no toolset empty", () => {
    for (const { name } of toolDescriptors) {
      expect(TOOLSETS.filter((set) => name.startsWith(`${set}_`)), name).toHaveLength(1);
    }
    for (const set of TOOLSETS) expect(names(set).length, set).toBeGreaterThan(0);
  });

  it.each([undefined, "", "all", "aeo,all", "ALL"])("offers every tool for %j", (setting) => {
    expect(names(setting)).toEqual(toolDescriptors.map((tool) => tool.name));
  });

  it("selects by name, in any order, case or spacing, with - or _", () => {
    const expected = names("aeo,agent_card");
    expect(expected).toHaveLength(8);
    expect(new Set(expected.map(toolsetOf))).toEqual(new Set(["aeo", "agent_card"]));
    for (const setting of [" Agent-Card , AEO ", "agent_card,aeo,aeo,"]) expect(names(setting)).toEqual(expected);
  });

  it.each(["aeo,nope", "aeo agent_card", "a", "agent", "aeo_fetch"])("rejects %j", (setting) => {
    expect(() => selectTools(setting)).toThrow(/MCP_TOOLSETS has unknown names: .*defensetech/);
  });

  it.each([" ", ",", " , ,"])("rejects %j, which names nothing", (setting) => {
    expect(() => selectTools(setting)).toThrow(/names no toolset/);
  });

  it("lists and runs only the selected tools", async () => {
    const client = await connect("aeo");
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(names("aeo"));
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    expect((await call("aeo_well_known_url", { origin: "https://example.com" })).isError).not.toBe(true);
    const off = await call("audit_event_emit", { kind: "other" });
    expect(off.isError).toBe(true);
    expect(JSON.stringify(off.content)).toContain("audit_event_emit is turned off");
    expect(JSON.stringify((await call("nope", {})).content)).toContain("unknown tool: nope");
    await client.close();
  });

  it("sends instructions that name a real tool and fit the client limit", async () => {
    const client = await connect();
    const text = client.getInstructions() ?? "";
    expect(text.length).toBeGreaterThan(100);
    expect(text.length).toBeLessThan(2048);
    expect(names()).toContain(/suite_doc_\w+/.exec(text)?.[0]);
    await client.close();
  });

  it("matches the README table and size claim", () => {
    const readme = readFileSync("README.md", "utf8");
    const section = readme.slice(readme.indexOf("### Offer fewer tools"), readme.indexOf("## CLI mode"));
    const rows = [...section.matchAll(/\| `(\w+)` \| (\d+) (?=\|)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(rows.sort()).toEqual(TOOLSETS.map((set) => `${set} ${names(set).length}`).sort());
    expect(names(/"MCP_TOOLSETS": "([^"]+)"/.exec(section)?.[1])).toEqual(names("aeo,agent_card"));
    const size = (setting?: string) => JSON.stringify(selectTools(setting)).length.toLocaleString("en-US");
    expect(readme).toContain(`take ${size()} characters`);
    expect(readme).toContain(`in ${size("aeo,agent_card")} characters`);
  });
});
