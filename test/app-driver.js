// Drives the real app in a terminal, for app.test.js and app-safety.test.js.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freshState } from "../lib/store.js";

const BIN = new URL("../bin/sellme.js", import.meta.url).pathname;
export const NO_PTY = process.platform === "win32" && "no pty on Windows";
export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The app in a real terminal (Python's pty module, on every Mac and Linux machine that runs the tests), on a made-up search. */
export function openApp(change = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sellme-app-"));
  const s = freshState();
  s.profile = { name: "Maya Test", roles: ["Engineer"], floor: 100000, where: "Remote", never_mention: [] };
  s.facts = [{ id: "f1", text: "Built things", source: "resume" }];
  s.roles = [{ id: "r1", company: "Acme", title: null, agent: null, stage: "talking", next_call: null, updated: new Date().toISOString() }];
  change(s);
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(s));
  // No claude on PATH, so no check starts: the screens draw on their own, the way they do between checks.
  const env = { ...process.env, SELLME_HOME: dir, HOME: dir, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, TERM: "xterm-256color", COLUMNS: "100", LINES: "30" };
  const child = spawn("python3", ["-I", "-c", "import pty, sys; pty.spawn(sys.argv[1:])", process.execPath, BIN, "review"], { env });
  const app = { dir, out: "" };
  child.stdout.on("data", (d) => (app.out += d));
  child.stderr.on("data", (d) => (app.out += d));
  const closed = new Promise((resolve) => child.on("close", resolve));
  app.type = (keys) => child.stdin.write(keys);
  /** Waits until the screen has shown this (or it crashed), however slow the machine, rather than for a fixed time. */
  app.until = async (text, from = 0) => {
    for (let waited = 0; waited < 15_000 && !app.out.slice(from).includes(text) && !/Error/.test(app.out); waited += 100) await pause(100);
    await pause(300); // Let it finish drawing and start reading keys.
  };
  app.saved = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
  /** Changes the saved search from outside, as a background check would. */
  app.elsewhere = (fn) => {
    const now = app.saved();
    fn(now);
    fs.writeFileSync(path.join(dir, "state.json.new"), JSON.stringify(now));
    fs.renameSync(path.join(dir, "state.json.new"), path.join(dir, "state.json"));
  };
  app.closed = closed;
  app.close = async () => {
    if (child.exitCode !== null) return fs.rmSync(dir, { recursive: true, force: true });
    child.stdin.write("\x1b");
    if ((await Promise.race([closed, pause(4000).then(() => "timeout")])) === "timeout") child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return app;
}
