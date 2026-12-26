// Puts the skill into each AI tool on this machine, and makes plain `sellme` work in a terminal.
// Touches only what Sellme created, plus one marked line in a shell profile if it has no other way.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { home } from "./store.js";

const MARKER = ".sellme-installed";
export const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function hosts() {
  const h = os.homedir();
  return [
    { id: "claude", name: "Claude Code", root: path.join(h, ".claude") },
    { id: "codex", name: "Codex", root: process.env.CODEX_HOME || path.join(h, ".codex") },
    { id: "cursor", name: "Cursor", root: path.join(h, ".cursor") },
    { id: "opencode", name: "OpenCode", root: path.join(h, ".config", "opencode") },
  ].map((t) => ({ ...t, found: fs.existsSync(t.root), dest: path.join(t.root, "skills", "sellme") }));
}

export const shimPath = () => path.join(home(), "bin", "sellme");
const runtimePath = () => path.join(home(), "runtime");

export function runningFromRuntime() {
  try {
    return fs.realpathSync(PKG_ROOT) === fs.realpathSync(runtimePath());
  } catch {
    return false;
  }
}

const userError = (message) => Object.assign(new Error(message), { userFacing: true });

/** SELLME_HOME can point anywhere, so a folder called runtime there may be somebody else's. */
function runtimeIsOurs() {
  try {
    return JSON.parse(fs.readFileSync(path.join(runtimePath(), "package.json"), "utf8")).name === "sellme";
  } catch {
    return false;
  }
}

/** Copies next to where it goes, then swaps it in: a copy that fails leaves the old one working. */
function replaceDir(dest, fillIn) {
  const next = `${dest}.new-${process.pid}`;
  fs.rmSync(next, { recursive: true, force: true });
  try {
    fs.mkdirSync(next, { recursive: true, mode: 0o700 });
    fillIn(next);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(next, dest);
  } finally {
    fs.rmSync(next, { recursive: true, force: true });
  }
}

function installRuntime() {
  if (!runningFromRuntime()) {
    if (fs.existsSync(runtimePath()) && fs.readdirSync(runtimePath()).length && !runtimeIsOurs()) throw userError(`${runtimePath()} has something in it that isn’t Sellme’s. Move it, then install again.`);
    replaceDir(runtimePath(), (dir) => {
      // The skill too, so `sellme install` works from the copy as well.
      for (const item of ["package.json", "bin", "lib", "skill"]) fs.cpSync(path.join(PKG_ROOT, item), path.join(dir, item), { recursive: true });
    });
  }
  fs.mkdirSync(path.dirname(shimPath()), { recursive: true, mode: 0o700 });
  const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  const entry = path.join(runtimePath(), "bin", "sellme.js");
  // AI desktop apps often run with a shorter PATH than a terminal, so remember which Node installed this.
  // That Node can go away after an upgrade, so fall back to whichever one is on PATH.
  const node = quote(process.execPath);
  fs.writeFileSync(
    shimPath(),
    `#!/bin/sh\nSELLME_HOME=${quote(home())}\nexport SELLME_HOME\nif [ -x ${node} ]; then exec ${node} ${quote(entry)} "$@"; fi\nexec node ${quote(entry)} "$@"\n`,
    { mode: 0o755 },
  );
  if (process.platform === "win32") fs.writeFileSync(`${shimPath()}.cmd`, shimCmd(process.execPath, entry, home()));
}

/** The same thing for Windows' own terminals. Git Bash, where AI tools run commands, uses the one above. */
export const shimCmd = (node, entry, sellmeHome) => `@echo off\r\nset "SELLME_HOME=${sellmeHome}"\r\nif exist "${node}" ("${node}" "${entry}" %*) else (node "${entry}" %*)\r\n`;

const PROFILE_MARK = "# Added by Sellme";
const profilePath = (h, shell) => {
  const name = path.basename(shell ?? "");
  if (name === "zsh") return path.join(h, ".zshrc");
  if (name === "bash") return path.join(h, process.platform === "darwin" ? ".bash_profile" : ".bashrc");
  return null;
};

/**
 * A link in a folder of the user's own that's already on PATH works straight away. Failing that, one
 * marked line in their shell profile. A custom SELLME_HOME is a test or a second copy, so it's left out.
 * @returns {{how: "linked"|"profile"|"manual"|"skipped", where?: string}}
 */
export function setUpCommand({ envPath = process.env.PATH, shell = process.env.SHELL } = {}) {
  const h = os.homedir();
  if (path.resolve(home()) !== path.join(h, ".sellme")) return { how: "skipped" };
  if (process.platform === "win32") return { how: String(envPath ?? "").split(path.delimiter).includes(path.dirname(shimPath())) ? "linked" : "manual", where: shimPath() }; // Links need admin rights there.
  const onPathDirs = String(envPath ?? "").split(path.delimiter);
  if (onPathDirs.includes(path.dirname(shimPath()))) return { how: "linked", where: shimPath() };
  for (const dir of [path.join(h, ".local", "bin"), path.join(h, "bin")]) {
    if (!onPathDirs.includes(dir)) continue;
    const link = path.join(dir, "sellme");
    try {
      if (fs.lstatSync(link).isSymbolicLink() && fs.readlinkSync(link) === shimPath()) return { how: "linked", where: link };
      return { how: "manual" }; // Another `sellme` lives here. It isn't ours to replace.
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(shimPath(), link);
    return { how: "linked", where: link };
  }
  const profile = profilePath(h, shell);
  if (!profile) return { how: "manual" };
  const line = `export PATH="$HOME/.sellme/bin:$PATH" ${PROFILE_MARK}`;
  const current = fs.existsSync(profile) ? fs.readFileSync(profile, "utf8") : "";
  if (!current.includes(line)) fs.appendFileSync(profile, `${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`);
  return { how: "profile", where: profile };
}

/** Takes back only what setUpCommand added. */
function removeCommand() {
  const h = os.homedir();
  for (const dir of [path.join(h, ".local", "bin"), path.join(h, "bin")]) {
    const link = path.join(dir, "sellme");
    try {
      if (fs.lstatSync(link).isSymbolicLink() && fs.readlinkSync(link) === shimPath()) fs.rmSync(link);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  for (const name of [".zshrc", ".bashrc", ".bash_profile"]) {
    const profile = path.join(h, name);
    if (!fs.existsSync(profile)) continue;
    const text = fs.readFileSync(profile, "utf8");
    const kept = text.split("\n").filter((l) => !l.endsWith(PROFILE_MARK));
    if (kept.length !== text.split("\n").length) fs.writeFileSync(profile, kept.join("\n"));
  }
}

/** How the skill's instructions call the helper. A path with a space would otherwise split in two. */
export const helperCommand = (shim = shimPath(), platform = process.platform) => {
  // AI tools run commands in Git Bash on Windows, where a backslash would vanish.
  const plain = platform === "win32" ? shim.replace(/\\/g, "/") : shim;
  return /\s/.test(plain) ? `"${plain}"` : plain;
};

function installSkill(dest) {
  if (!fs.existsSync(path.join(PKG_ROOT, "skill"))) throw userError("This copy of Sellme came without its skill. Install with: npx sellme@latest");
  const fill = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) fill(p);
      else if (e.name.endsWith(".md")) fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll("{{SELLME}}", helperCommand()));
    }
  };
  replaceDir(dest, (dir) => {
    fs.cpSync(path.join(PKG_ROOT, "skill"), dir, { recursive: true });
    fill(dir);
    fs.writeFileSync(path.join(dir, MARKER), "Installed by Sellme. Safe to remove with: npx sellme uninstall\n");
  });
}

/** @returns {{installed: object[], foreign: object[], missing: object[]}} */
export function install({ only, force = false } = {}) {
  const all = hosts();
  if (only && !all.some((t) => t.id === only)) throw userError(`Unknown tool “${only}”. Use: ${all.map((t) => t.id).join(", ")}.`);
  const targets = only ? all.filter((t) => t.id === only) : all.filter((t) => t.found);
  const result = { installed: [], foreign: [], missing: all.filter((t) => !t.found) };
  if (!targets.length) return result;
  installRuntime();
  result.command = setUpCommand();
  for (const t of targets) {
    const ours = fs.existsSync(path.join(t.dest, MARKER));
    if (fs.existsSync(t.dest) && !ours && !force) {
      result.foreign.push(t); // Someone else's skill has this name. Don't overwrite it.
      continue;
    }
    fs.mkdirSync(path.dirname(t.dest), { recursive: true });
    installSkill(t.dest);
    result.installed.push(t);
  }
  return result;
}

// Every file SELLME writes in its folder. test/hardening.test.js fails when code writes one that isn't here.
const OURS = [
  "state.json", "state.lock", "log.jsonl", "brag.svg", "schedule.log", "schedule.lock", "scheduled-run.cmd", "linkedin.lock", "canary.json",
  "run.activity", "run.browser.json", "run.settings.json", "run.persona.md", "memory.db", "memory.db-wal", "memory.db-shm", "memory.db-journal",
];
const OURS_NAMED = [/^state\.json\.\d+\.tmp$/, /^run\.(?:mcp|browser)\.[\w-]+\.json$/, /^run\.wrapup\.[\w-]+$/, /^canary\.canary-[\w-]+\.\w+$/];
export const isOurs = (name) => OURS.includes(name) || OURS_NAMED.some((re) => re.test(name));

/**
 * Deletes only what Sellme created, by name. SELLME_HOME can point anywhere, even at a home folder,
 * so a purge must never delete the folder's whole contents.
 * @returns {string[]} what's left in the folder because Sellme didn't make it
 */
function purgeData() {
  let entries;
  try {
    entries = fs.readdirSync(home());
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  for (const name of entries.filter(isOurs)) fs.rmSync(path.join(home(), name), { force: true });
  const kept = entries.filter((name) => !isOurs(name));
  if (!kept.length) fs.rmdirSync(home());
  return kept;
}

/** @returns {{removed: object[], kept: string[]}} */
export function uninstall({ purge = false } = {}) {
  const removed = [];
  for (const t of hosts()) {
    if (fs.existsSync(path.join(t.dest, MARKER))) {
      fs.rmSync(t.dest, { recursive: true, force: true });
      removed.push(t);
    }
  }
  removeCommand();
  if (runtimeIsOurs()) fs.rmSync(runtimePath(), { recursive: true, force: true });
  for (const shim of [shimPath(), `${shimPath()}.cmd`]) fs.rmSync(shim, { force: true });
  try {
    fs.rmdirSync(path.dirname(shimPath())); // Only when empty: it may hold the user's own programs.
  } catch (err) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(err.code)) throw err;
  }
  return { removed, kept: purge ? purgeData() : [] };
}

export function installedHosts() {
  return hosts().filter((t) => fs.existsSync(path.join(t.dest, MARKER)));
}
