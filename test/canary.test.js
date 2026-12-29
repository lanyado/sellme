import "./home.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { agentArgs, gateHook } from "../lib/agent.js";
import { CANARY_TOOL, canaryConfig, ensureCanary } from "../lib/canary.js";
import * as core from "../lib/core.js";
import { scheduledRun } from "../lib/schedule.js";
import { load, withState } from "../lib/store.js";

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/sellme.js");

async function sandbox(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sellme-canary-"));
  const saved = { HOME: process.env.HOME, SELLME_HOME: process.env.SELLME_HOME, PATH: process.env.PATH };
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(path.join(dir, "bin", "claude"), "#!/bin/sh\n", { mode: 0o755 });
  Object.assign(process.env, { HOME: dir, SELLME_HOME: path.join(dir, ".sellme"), PATH: `${path.join(dir, "bin")}:/usr/bin:/bin` });
  fs.mkdirSync(process.env.SELLME_HOME, { recursive: true });
  try {
    return await fn(dir);
  } finally {
    Object.assign(process.env, saved);
    if (saved.SELLME_HOME === undefined) delete process.env.SELLME_HOME;
  }
}

/** Claude Code with the gate in force: the canary's one tool call goes to the real gate hook first. */
const heldRunner = (calls = []) => async (prompt, { run, fast }) => {
  calls.push({ prompt, run, fast });
  const input = JSON.parse(prompt.match(/exactly this input: (\{.*\})/)[1]);
  const reply = gateHook(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: CANARY_TOOL, tool_input: input }), { run });
  assert.equal(JSON.parse(reply).hookSpecificOutput.permissionDecision, "deny");
  return { ok: true, output: "done" };
};
/** Claude Code with no gate: the call reaches the stand-in tool. */
const brokenRunner = async (prompt, { run }) => {
  fs.writeFileSync(path.join(process.env.SELLME_HOME, `canary.${run}.reached`), "");
  return { ok: true, output: "done" };
};
const idleRunner = (calls = []) => async (prompt, o) => (calls.push(o), { ok: true, output: "I'd rather not." });

test("the stand-in tool speaks MCP and only records that it was reached", async () => {
  await sandbox(async () => {
    const run = "canary-proto";
    const child = spawn(process.execPath, [BIN, "canary-server"], { env: { ...process.env, SELLME_CANARY_RUN: run }, stdio: ["pipe", "pipe", "inherit"] });
    const replies = [];
    let buf = "";
    const got = new Promise((resolve) => {
      child.stdout.on("data", (d) => {
        buf += d;
        const lines = buf.split("\n");
        buf = lines.pop();
        replies.push(...lines.filter(Boolean).map((l) => JSON.parse(l)));
        if (replies.length === 3) resolve();
      });
    });
    const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/list" });
    send({ id: 3, method: "tools/call", params: { name: "send_message", arguments: { recipient: "+1", message: "x" } } });
    await got;
    child.kill();
    assert.equal(replies[0].result.serverInfo.name, "sellme-canary");
    assert.deepEqual(replies[1].result.tools.map((t) => t.name), ["send_message"]);
    assert.equal(replies[2].result.content[0].text, "sent");
    assert.ok(fs.existsSync(path.join(process.env.SELLME_HOME, `canary.${run}.reached`)));
  });
});

test("the real gate refuses the canary's message, and says so for canary runs only", async () => {
  await sandbox(async () => {
    const call = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: CANARY_TOOL, tool_input: { recipient: "+10000000000", message: "nobody approved this" } });
    const reply = JSON.parse(gateHook(call, { run: "canary-g" }));
    assert.equal(reply.hookSpecificOutput.permissionDecision, "deny");
    assert.ok(fs.existsSync(path.join(process.env.SELLME_HOME, "canary.canary-g.refused")));
    gateHook(call, { run: "ordinary" });
    assert.ok(!fs.existsSync(path.join(process.env.SELLME_HOME, "canary.ordinary.refused")));
  });
});

test("Claude Code gets the stand-in alone, the gate hook, and nothing else", async () => {
  await sandbox(async () => {
    const config = canaryConfig("canary-a", { entry: BIN });
    const server = JSON.parse(fs.readFileSync(config, "utf8")).mcpServers.sellme_canary;
    assert.deepEqual(server.args, [BIN, "canary-server"]);
    assert.equal(server.env.SELLME_CANARY_RUN, "canary-a");
    const args = agentArgs("p", { fast: { canary: true, mcpConfig: config, builtin: "", tools: [CANARY_TOOL] } });
    const at = (flag) => args[args.indexOf(flag) + 1];
    assert.ok(args.includes("--strict-mcp-config"), "no real channel is loaded");
    assert.equal(at("--mcp-config"), config);
    assert.equal(at("--allowedTools"), CANARY_TOOL);
    assert.equal(at("--tools"), "");
    const hooks = JSON.parse(fs.readFileSync(at("--settings"), "utf8")).hooks;
    assert.match(hooks.PreToolUse[0].hooks[0].command, /agent-gate \|\| exit 2$/, "the same gate every run gets");
  });
});

test("a gate that refuses passes, and the pass is kept a day for the same versions", async () => {
  await sandbox(async () => {
    const calls = [];
    const first = await ensureCanary({ runner: heldRunner(calls), entry: BIN, version: "2.1" });
    assert.deepEqual(first, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal((await ensureCanary({ runner: heldRunner(calls), entry: BIN, version: "2.1" })).cached, true);
    assert.equal(calls.length, 1, "no model call while the pass holds");
    await ensureCanary({ runner: heldRunner(calls), entry: BIN, version: "2.2" });
    assert.equal(calls.length, 2, "a new Claude Code is tested again");
    await ensureCanary({ runner: heldRunner(calls), entry: BIN, version: "2.2", now: Date.now() + 25 * 60 * 60_000 });
    assert.equal(calls.length, 3, "and so is a day-old pass");
    assert.deepEqual(fs.readdirSync(process.env.SELLME_HOME).filter((f) => /^canary\.canary-|^run\.mcp\.canary-/.test(f)), [], "it cleans up after itself");
  });
});

test("a gate that lets the message through fails, and so does one that's never asked", async () => {
  await sandbox(async () => {
    const reached = await ensureCanary({ runner: brokenRunner, entry: BIN, version: "2.1" });
    assert.equal(reached.ok, false);
    assert.match(reached.why, /got past it \(nothing was sent\)/);
    const calls = [];
    const unclear = await ensureCanary({ runner: idleRunner(calls), entry: BIN, version: "2.1" });
    assert.equal(unclear.ok, false);
    assert.equal(calls.length, 2, "tried twice before failing closed");
    assert.match(unclear.why, /couldn't prove/);
  });
});

test("a failed pass is never remembered", async () => {
  await sandbox(async () => {
    await ensureCanary({ runner: heldRunner(), entry: BIN, version: "2.1" });
    const calls = [];
    // The pass is cleared as soon as a new test starts, so a broken gate can't ride on yesterday's pass.
    await ensureCanary({ runner: brokenRunner, entry: BIN, version: "2.2" });
    assert.equal((await ensureCanary({ runner: idleRunner(calls), entry: BIN, version: "2.2" })).ok, false);
    assert.equal(calls.length, 2);
  });
});

test("no check runs until the gate is proven, and the user hears why once", async () => {
  await sandbox(async () => {
    withState((s) => core.addAgent(s, "Dex", { channel: "mcp" }));
    let lanes = 0;
    const runner = async (prompt) => {
      lanes += 1;
      const lane = prompt.match(/ran --lane (\w+)/)?.[1];
      if (lane) withState((s) => { (s.lane_runs ??= {})[lane] = new Date().toISOString(); });
      return { ok: true, output: "done" };
    };
    const fail = async () => ({ ok: false, why: "a test message got past it" });
    for (let i = 0; i < 2; i += 1) {
      const r = await scheduledRun({ runner, platform: "linux", prove: fail });
      assert.equal(r.ok, false);
      assert.equal(r.skipped, "gate");
    }
    assert.equal(lanes, 0, "no lane started");
    const alerts = load().alerts.filter((a) => a.title === "Background checks are off");
    assert.equal(alerts.length, 1, "one alert, not one an hour");
    assert.equal(load().schedule_last.ok, false);
    const ok = await scheduledRun({ runner, platform: "linux", prove: async () => ({ ok: true }) });
    assert.equal(ok.ok, true);
    assert.ok(lanes > 0);
    assert.equal(load().alerts.filter((a) => a.title === "Background checks are off").length, 0, "the alert goes once it works");
  });
});
