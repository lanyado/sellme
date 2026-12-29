// Local state: one JSON file and an append-only log, private to this user.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class UserError extends Error {
  constructor(message) {
    super(message);
    this.userFacing = true;
  }
}

export const home = () => process.env.SELLME_HOME || path.join(os.homedir(), ".sellme");
/** `sellme demo`: sample data in its own folder. Nothing may be sent, scheduled, run or connected while this is on. */
export const isDemo = () => process.env.SELLME_DEMO === "1";
const statePath = () => path.join(home(), "state.json");
const logPath = () => path.join(home(), "log.jsonl");
const lockPath = () => path.join(home(), "state.lock");

const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 30000;

// Version 2 only adds fields (docs/contracts.md). Version 1 strings like profile.floor stay as they were: the truth
// check reads them, and an older file must never lose what the user wrote.
export const VERSION = 2;

export function freshState() {
  return upgrade({
    version: VERSION,
    profile: { name: null, roles: [], floor: null, where: null, never_mention: [] },
    facts: [],
    agents: [],
    roles: [],
    queue: [],
    notes: [],
    alerts: [],
    ledger: [],
    connections: {},
    paused: false,
    // Off until the user turns it on, or lets it answer a topic after approving it word for word (EARN_AT in core.js).
    autopilot: false,
    hired: null,
    last_brief: null,
    last_run: null,
    schedule: null,
    schedule_last: null,
    seq: {},
  });
}

const machineTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

const SYMBOLS = { $: "USD", "€": "EUR", "£": "GBP", "₹": "INR", "₪": "ILS" };
const CODES = /\b(USD|EUR|GBP|INR|ILS|CAD|AUD|CHF|SEK|NOK|DKK|PLN|SGD)\b/i;

/**
 * The floor as { amount, currency, period }, only when it reads one way: "$180K", "€85,000", "£60/hr".
 * A range, a bare number or a guessable currency gives null.
 */
export function parseFloor(text) {
  const t = String(text ?? "").trim();
  const figures = t.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  if (figures.length !== 1) return null;
  // "C$" or "A$" is not USD.
  if (/[a-z]\$/i.test(t) && !/\bUS\$/i.test(t)) return null;
  const code = t.match(CODES)?.[1]?.toUpperCase();
  const symbols = [...new Set([...t].filter((ch) => ch in SYMBOLS).map((ch) => SYMBOLS[ch]))];
  if (symbols.length > 1 || (code && symbols.length && !symbols.includes(code))) return null;
  const currency = code ?? symbols[0];
  if (!currency) return null;
  const [, n, scale] = t.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b/i);
  const amount = Math.round(Number(n.replace(/,/g, "")) * ({ k: 1e3, m: 1e6 }[scale?.toLowerCase()] ?? 1));
  const period = /(?:\/|\bper\b|\ban?\b)\s*(?:hour|hr|h)\b|\bhourly\b/i.test(t)
    ? "hour"
    : /(?:\/|\bper\b|\ba\b)\s*(?:day|d)\b|\bdaily\b/i.test(t)
      ? "day"
      : /(?:\/|\bper\b|\ba\b)\s*(?:month|mo)\b|\bmonthly\b/i.test(t)
        ? "month"
        : "year";
  // "$300" a year is surely "$300K", but that's a guess, so ask.
  if (!(amount > 0) || (period === "year" && amount < 1000)) return null;
  return { amount, currency, period };
}

const roleKey = (r) => [r.agent, r.company, r.title].map((x) => String(x ?? "").trim().toLowerCase()).join("|");

const fill = (obj, defaults) => {
  for (const [k, v] of Object.entries(defaults)) if (obj[k] === undefined) obj[k] = typeof v === "function" ? v() : v;
  return obj;
};

/**
 * Brings saved state up to VERSION by adding what's missing. It never removes, renames or overwrites a field, and
 * running it twice changes nothing, so it runs on every load.
 */
export function upgrade(state) {
  if (!state.profile || typeof state.profile !== "object") state.profile = {};
  fill(state.profile, {
    name: null,
    roles: () => [],
    floor: null,
    where: null,
    never_mention: () => [],
    seniority: null,
    location: () => ({ places: [], remote: null, timezone: machineTimezone() }),
    work_auth: () => [],
    languages: () => [],
    pay_floor: () => parseFloor(state.profile.floor),
  });
  // Autopilot only ever answered by itself; it never booked a time or said yes to a match.
  fill(state, {
    consent: () => ({
      reply: { mode: state.autopilot === false ? "ask" : "free" },
      scheduling: { mode: "ask" },
      accept: { mode: "ask", rules: { min_fit: null, only_agents: null } },
      daily_limit: 10,
    }),
    availability: () => ({ timezone: null, windows: [], buffer_min: 15, max_per_day: 3, calendars: [], holds: [] }),
    messages: () => [],
    // The questions every agent asks, answered once (intake.js). Each answer is a fact; this says which.
    intake: () => ({ answers: {} }),
    // Desktop notifications after a background check, and what the user was already told about (notify.js).
    notify: () => ({ on: true, told: [], phone: null }),
    // When setup began and when the first agent was connected, so we can see how long a new user waits for a win.
    setup: () => ({ started: null, first_agent: null }),
    // Referral links SELLME showed or opened, by agent, so a sign-up is recorded in code and not left to memory.
    referral_offers: () => ({}),
  });
  for (const r of state.roles ?? []) {
    fill(r, { key: () => roleKey(r), url: null, location: null, remote: null, pay: null, seniority: null, fit: null, decision: null });
  }
  for (const q of state.queue ?? []) fill(q, { reply_to: null, approved_by: null, slot: null, language: null });
  state.version = VERSION;
  return state;
}

function ensureHome() {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  fs.chmodSync(home(), 0o700);
}

export function load() {
  let raw;
  try {
    raw = fs.readFileSync(statePath(), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return freshState();
    throw err;
  }
  // Never overwrite a file we can't read: it holds the user's search.
  const unreadable = new UserError(`Can't read ${statePath()}. Fix or move that file, then try again.`);
  let saved;
  try {
    saved = JSON.parse(raw, noEscapes);
  } catch {
    throw unreadable;
  }
  if (saved === null || typeof saved !== "object" || Array.isArray(saved)) throw unreadable;
  if (saved.version > VERSION) throw new UserError("Your data was saved by a newer Sellme. Update first: npx sellme@latest");
  const fresh = freshState();
  // Fields fresh state gets from upgrade() are left out, so they come from what the user saved (consent from their autopilot).
  for (const k of ["consent", "availability", "messages", "profile"]) delete fresh[k];
  return upgrade({ ...fresh, ...saved });
}

// Escape codes in a recruiter's message could repaint the card the user says yes to, or write their clipboard, and
// marks that turn text around could show an address backwards. No message needs either, so none is kept.
const ESCAPES = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
// Characters nobody can see can spell out a whole hidden message inside one the user says yes to. Only the two an emoji
// is built with stay, and only inside one.
const UNSEEN = /(?<!\p{Extended_Pictographic}|[\d#*](?=\ufe0f\u20e3))\ufe0f|(?<!\p{Extended_Pictographic}\ufe0f?|\p{Emoji_Modifier})\u200d|\u200d(?!\p{Extended_Pictographic})|(?![\u200d\ufe0f])[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;
/** The text with only what a reader can see. */
export const visible = (text) => String(text).replace(ESCAPES, "").replace(UNSEEN, "");
/** The same for words SELLME's AI wrote, with odd or doubled spaces made plain ones: those can carry a message too. */
export const plainSpaces = (text) => visible(text).replace(/[\u2028\u2029]/g, "\n").replace(/[\p{Zs}\t\u2800]+/gu, " ").replace(/ +$/gm, "").replace(/\n{3,}/g, "\n\n");
const noEscapes = (_, v) => (typeof v === "string" ? visible(v) : v);

function save(state) {
  ensureHome();
  const tmp = `${statePath()}.${process.pid}.tmp`;
  // On disk before it takes the old one's place, so a power cut leaves one or the other, never an empty file.
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(state, noEscapes, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, statePath());
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const lockOwner = () => {
  try {
    return fs.readFileSync(lockPath(), "utf8");
  } catch {
    return null;
  }
};

/** Only its own lock: one held so long that somebody took it over belongs to them now. */
function releaseLock(mine) {
  if (lockOwner() === mine) fs.rmSync(lockPath(), { force: true });
}

/** @returns this holder's mark, to let go with */
function acquireLock() {
  ensureHome();
  const mine = `${process.pid} ${crypto.randomUUID()}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(lockPath(), mine, { flag: "wx", mode: 0o600 });
      return mine;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const held = lockOwner();
        if (Date.now() - fs.statSync(lockPath()).mtimeMs > LOCK_STALE_MS) {
          releaseLock(held); // Not a lock somebody else has just taken in its place.
          continue;
        }
      } catch {
        continue; // The other process just let go.
      }
      if (Date.now() > deadline) {
        throw new UserError("Another Sellme run is using your data. Try again in a moment.");
      }
      sleep(50);
    }
  }
}

/** Load, change and save the state as one step, so a scheduled run can't clobber the user. */
export function withState(fn) {
  const mine = acquireLock();
  try {
    const state = load();
    const result = fn(state);
    save(state);
    return result;
  } finally {
    releaseLock(mine);
  }
}

export function nextId(state, prefix) {
  state.seq[prefix] = (state.seq[prefix] || 0) + 1;
  return `${prefix}${state.seq[prefix]}`;
}

export function audit(event) {
  ensureHome();
  fs.appendFileSync(logPath(), `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`, { mode: 0o600 });
}
