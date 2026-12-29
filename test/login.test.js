import "./home.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SIGNED_OUT, claudeLogin, runAgent } from "../lib/agent.js";
import * as core from "../lib/core.js";
import { scheduledRun } from "../lib/schedule.js";
import { load, withState } from "../lib/store.js";

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/sellme.js");

/** A throwaway home, with a stand-in claude that says what `auth status` prints. */
async function sandbox(status, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sellme-login-"));
  const saved = { HOME: process.env.HOME, SELLME_HOME: process.env.SELLME_HOME, PATH: process.env.PATH };
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(path.join(dir, "bin", "claude"), `#!/bin/sh\necho '${JSON.stringify(status)}'\n`, { mode: 0o755 });
  Object.assign(process.env, { HOME: dir, SELLME_HOME: path.join(dir, ".sellme"), PATH: `${path.join(dir, "bin")}:/usr/bin:/bin` });
  fs.mkdirSync(process.env.SELLME_HOME, { recursive: true });
  try {
    return await fn(dir);
  } finally {
    Object.assign(process.env, saved);
    if (saved.SELLME_HOME === undefined) delete process.env.SELLME_HOME;
  }
}
const said = (stdout) => {
  const calls = [];
  const spawnFn = (file, args) => (calls.push(args), { status: 0, stdout });
  return { calls, spawnFn };
};

// These run first: a yes is remembered for five minutes in this process.
test("signed out is said plainly, every time it's asked", () => sandbox({}, () => {
  const out = said(JSON.stringify({ loggedIn: false, authMethod: "none" }));
  assert.deepEqual(claudeLogin(process.env, { spawnFn: out.spawnFn }), { ok: false, why: SIGNED_OUT });
  claudeLogin(process.env, { spawnFn: out.spawnFn });
  assert.equal(out.calls.length, 2, "a no isn't remembered: they may sign in a minute later");
  assert.deepEqual(out.calls[0].slice(-3), ["auth", "status", "--json"]);
}));

test("a Claude Code that can't say lets the run go ahead, as before", () => sandbox({}, () => {
  for (const stdout of ["error: unknown command 'auth'", "", JSON.stringify({ something: "else" })]) {
    assert.deepEqual(claudeLogin(process.env, { spawnFn: said(stdout).spawnFn }), { ok: true, unknown: true }, stdout);
  }
}));

test("a signed-out run stops before Claude Code starts", () => sandbox({}, async () => {
  let started = 0;
  const r = await runAgent("x", { spawnFn: () => started++, login: () => ({ ok: false, why: SIGNED_OUT }), chrome: false });
  assert.equal(started, 0);
  assert.equal(r.failed, SIGNED_OUT);
}));

test("a check while signed out runs nothing, not even the canary, and the user hears why once", () => sandbox({}, async () => {
  withState((s) => core.addAgent(s, "Fonzi"));
  let runs = 0;
  let proofs = 0;
  const runner = async () => (runs++, { ok: true, output: "done" });
  const prove = async () => (proofs++, { ok: true });
  for (let i = 0; i < 2; i += 1) {
    const r = await scheduledRun({ runner, prove, platform: "linux", login: () => ({ ok: false, why: SIGNED_OUT }) });
    assert.deepEqual({ ...r, why: undefined }, { skipped: "signed out", ok: false, why: undefined });
    assert.match(r.why, /signed out/i, "the app shows it");
  }
  assert.equal(runs + proofs, 0);
  const alerts = () => load().alerts.filter((a) => a.title === "Claude Code is signed out");
  assert.equal(alerts().length, 1, "one alert, not one an hour");
  assert.match(alerts()[0].text, /claude auth login/);
  assert.equal(load().schedule_last.ok, false);
  await scheduledRun({ runner, prove, platform: "linux", login: () => ({ ok: true }) });
  assert.equal(proofs, 1);
  assert.equal(alerts().length, 0, "the alert goes once they're back");
}));

test("sellme doctor says whether Claude Code is signed in", () => sandbox({ loggedIn: false }, () => {
  const r = spawnSync(process.execPath, [BIN, "doctor"], { env: { ...process.env, NO_COLOR: "1" }, encoding: "utf8" });
  assert.match(r.stdout, /✗ Claude Code is signed out\. Open a terminal and run: claude auth login/);
  const json = JSON.parse(spawnSync(process.execPath, [BIN, "doctor", "--json"], { env: process.env, encoding: "utf8" }).stdout);
  assert.equal(json.claude_signed_in, false);
}));

test("a yes is remembered for a few minutes, so a check's lanes don't each ask", () => sandbox({}, () => {
  const out = said(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }));
  const now = Date.now();
  assert.deepEqual(claudeLogin(process.env, { spawnFn: out.spawnFn, now }), { ok: true });
  claudeLogin(process.env, { spawnFn: out.spawnFn, now: now + 60_000 });
  assert.equal(out.calls.length, 1);
  claudeLogin(process.env, { spawnFn: out.spawnFn, now: now + 6 * 60_000 });
  assert.equal(out.calls.length, 2, "and asked again after");
}));
