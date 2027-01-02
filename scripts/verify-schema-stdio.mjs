#!/usr/bin/env node
// End-to-end source check against the compiled stdio executable. Synthetic
// inputs only; this never requests a network fetch or writes an audit event.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The same checks for a client that opens with initialize, and for one that only speaks 2026-07-28. */
async function check(version, mode) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(project, "dist/server.js")],
    cwd: project,
    env: getDefaultEnvironment(),
    stderr: "pipe",
  });
  const client = new Client({ name: "schema-stdio-check", version: "1.0.0" }, { capabilities: {}, versionNegotiation: { mode } });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => { stderr += String(chunk); });
  const deadline = setTimeout(() => {
    process.stderr.write("schema stdio check exceeded 20 seconds\n");
    void transport.close().finally(() => process.exit(1));
  }, 20_000);

  try {
    await client.connect(transport);
    assert.equal(client.getNegotiatedProtocolVersion(), version);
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
    return listed.tools;
  } finally {
    clearTimeout(deadline);
    await client.close();
  }
}

const tools = await check("2025-11-25", "legacy");
assert.deepEqual(await check("2026-07-28", { pin: "2026-07-28" }), tools);

const server = resolve(project, "dist/server.js");
/** Send raw requests in order and keep stdin open until each one has its reply. */
async function exchange(requests, env = {}) {
  const child = spawn(process.execPath, [server], { env: { ...getDefaultEnvironment(), ...env }, stdio: ["pipe", "pipe", "ignore"] });
  const timer = setTimeout(() => child.kill(), 15_000);
  const replies = [];
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    for (const request of requests) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: replies.length + 1, ...request })}\n`);
      const { value, done } = await lines.next();
      assert.ok(!done, `no reply to ${request.method}`);
      replies.push(JSON.parse(value));
    }
    return replies;
  } finally {
    clearTimeout(timer);
    child.stdin.end();
  }
}
const meta = (version) => ({ _meta: {
  "io.modelcontextprotocol/protocolVersion": version,
  "io.modelcontextprotocol/clientInfo": { name: "raw-check", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
} });
const initialize = { method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "raw-check", version: "1.0.0" } } };

// A client may ask for the new protocol first, then fall back on the same process.
const [discovered, fallback] = await exchange([{ method: "server/discover", params: meta("2026-07-28") }, initialize]);
assert.deepEqual(discovered.result.supportedVersions, ["2026-07-28"]);
assert.equal(fallback.result.protocolVersion, "2025-11-25");
const [refused] = await exchange([{ method: "tools/list", params: meta("2099-01-01") }]);
assert.equal(refused.error.code, -32022);

// MCP_TOOLSETS limits what both protocols list and run, and a wrong name stops the server.
const hidden = { name: "audit_event_compose", arguments: {} };
for (const requests of [
  [initialize, { method: "tools/list" }, { method: "tools/call", params: hidden }],
  [{ method: "server/discover", params: meta("2026-07-28") }, { method: "tools/list", params: meta("2026-07-28") }, { method: "tools/call", params: { ...hidden, ...meta("2026-07-28") } }],
]) {
  const [, list, call] = await exchange(requests, { MCP_TOOLSETS: "aeo,agent_card" });
  assert.equal(list.result.tools.length, 8);
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /^audit_event_compose is turned off/);
}
const start = (MCP_TOOLSETS) => spawnSync(process.execPath, [server], {
  env: { ...getDefaultEnvironment(), MCP_TOOLSETS }, encoding: "utf8", timeout: 15_000, input: "",
});
assert.match(start("aeo,agent_card").stderr, /\(8 of 75 tools\)/);
const wrong = start("aeo,nope");
assert.equal(wrong.status, 1);
assert.equal(wrong.stdout, "");
assert.match(wrong.stderr, /MCP_TOOLSETS has unknown names: "nope"/);
assert.equal(start(",").status, 1);
const help = spawnSync(process.execPath, [server, "--help"], { encoding: "utf8" }).stdout;
for (const { name } of tools) {
  assert.ok(/Toolsets: (.*)/.exec(help)[1].split(", ").some((set) => name.startsWith(`${set}_`)), `--help has no toolset for ${name}`);
}
process.stdout.write("stdio check, protocols 2025-11-25 and 2026-07-28: same 75 tools, 1 valid call, 5 denied calls, no canary in errors; fallback works, unknown version refused; toolsets: 8 listed, others off, wrong name refused\n");
