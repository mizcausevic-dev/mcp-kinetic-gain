#!/usr/bin/env node
// End-to-end source check against the compiled stdio executable. Synthetic
// inputs only; this never requests a network fetch or writes an audit event.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(project, "dist/server.js")],
  cwd: project,
  env: getDefaultEnvironment(),
  stderr: "pipe",
});
const client = new Client({ name: "schema-stdio-check", version: "1.0.0" }, { capabilities: {} });
let stderr = "";
transport.stderr?.on("data", (chunk) => { stderr += String(chunk); });
const deadline = setTimeout(() => {
  process.stderr.write("schema stdio check exceeded 20 seconds\n");
  void transport.close().finally(() => process.exit(1));
}, 20_000);

try {
  await client.connect(transport);
  const listed = await client.listTools();
  assert.equal(listed.tools.length, 75);

  const good = await client.callTool({
    name: "aeo_well_known_url",
    arguments: { origin: "https://example.com" },
  });
  assert.notEqual(good.isError, true);
  assert.equal(JSON.parse(good.content[0].text).url, "https://example.com/.well-known/aeo.json");

  for (const arguments_ of [
    { origin: "https://example.com", unexpected: "synthetic-canary" },
    { origin: 42 },
    {},
  ]) {
    const bad = await client.callTool({ name: "aeo_well_known_url", arguments: arguments_ });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /^invalid arguments for aeo_well_known_url:/);
    assert.ok(!JSON.stringify(bad).includes("synthetic-canary"));
  }

  const undeclaredUrl = await client.callTool({
    name: "tutor_card_validate",
    arguments: { url: "https://127.0.0.1.invalid/should-not-fetch" },
  });
  assert.equal(undeclaredUrl.isError, true);
  assert.match(undeclaredUrl.content[0].text, /^invalid arguments for tutor_card_validate:/);

  const inherited = await client.callTool({ name: "toString", arguments: {} });
  assert.equal(inherited.isError, true);
  assert.equal(inherited.content[0].text, "unknown tool: toString");
  assert.ok(!stderr.includes("synthetic-canary"));

  // MCP_TOOLSETS reaches the running server, and a wrong name stops it.
  const start = (MCP_TOOLSETS) => spawnSync(process.execPath, [resolve(project, "dist/server.js")], {
    env: { ...getDefaultEnvironment(), MCP_TOOLSETS }, encoding: "utf8", timeout: 15_000,
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
  });
  const some = start("aeo,agent_card");
  assert.equal(some.status, 0);
  assert.equal(JSON.parse(some.stdout).result.tools.length, 8);
  assert.match(some.stderr, /\(8 of 75 tools\)/);
  const wrong = start("aeo,nope");
  assert.equal(wrong.status, 1);
  assert.equal(wrong.stdout, "");
  assert.match(wrong.stderr, /MCP_TOOLSETS has unknown names: "nope"/);
  assert.equal(start(",").status, 1);
  const help = spawnSync(process.execPath, [resolve(project, "dist/server.js"), "--help"], { encoding: "utf8" }).stdout;
  for (const { name } of listed.tools) {
    assert.ok(/Toolsets: (.*)/.exec(help)[1].split(", ").some((set) => name.startsWith(`${set}_`)), `--help has no toolset for ${name}`);
  }
  process.stdout.write("stdio schema gate: 75 listed, 1 valid call, 5 denied calls, no canary in errors; toolsets: 8 listed, wrong name refused\n");
} finally {
  clearTimeout(deadline);
  await client.close();
}
