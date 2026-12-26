// One program at a time, across processes: a scheduled check, and LinkedIn's one session. A lock is a file with its
// owner's mark. The owner keeps it fresh for as long as it works, so a slow run never loses it halfway, and only the
// owner lets it go. The state's own lock (lib/store.js) is apart: it's held for a moment, by code that can't wait.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FRESHEN_MS = 30_000;
// Long enough for a busy computer. The owner freshens it far more often than this.
const STALE_MS = 10 * 60_000;

const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM"; // Somebody else's, but running.
  }
};

/** Who holds it, or null when it's free: {pid, ts}, where ts is when they took it. A half-written one is held. */
export function lockHolder(file, { stale = STALE_MS } = {}) {
  let age;
  try {
    age = Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (age > stale) return null;
  let held = null;
  try {
    held = JSON.parse(read(file));
  } catch {
    // Its owner is writing it right now.
  }
  if (!Number.isInteger(held?.pid)) return { pid: null, ts: Date.now() - age };
  return alive(held.pid) ? held : null;
}

/** @returns a function that lets it go, or null when somebody holds it */
export function takeLock(file, { stale = STALE_MS } = {}) {
  const mine = JSON.stringify({ pid: process.pid, ts: Date.now(), owner: randomUUID() });
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  for (let tries = 0; ; tries++) {
    try {
      fs.writeFileSync(file, mine, { flag: "wx", mode: 0o600 });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    const left = read(file);
    if (tries >= 3 || lockHolder(file, { stale })) return null;
    if (left !== null && read(file) === left) fs.rmSync(file, { force: true }); // Not one somebody has just taken in its place.
  }
  const timer = setInterval(() => {
    if (read(file) !== mine) return;
    try {
      fs.utimesSync(file, new Date(), new Date());
    } catch {
      // Gone since.
    }
  }, FRESHEN_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    if (read(file) === mine) fs.rmSync(file, { force: true });
  };
}
