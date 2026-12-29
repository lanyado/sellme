import "./home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setProfile } from "../lib/core.js";
import { VERSION, freshState, load, parseFloor, upgrade, withState } from "../lib/store.js";
import { check, revealsFloor } from "../lib/truth.js";

// A state.json as version 1 wrote it, with a field no code knows about, which must survive too.
const V1 = () => ({
  version: 1,
  profile: { name: "Maya", roles: ["Staff Engineer"], floor: "$180K", where: "NYC or remote", never_mention: ["Initech"], resume_file: "/r.pdf" },
  facts: [{ id: "f1", text: "Led a team of 6 engineers", source: "resume.pdf" }],
  agents: [{ name: "Fonzi", auto: true }],
  roles: [
    { id: "r1", company: "Acme", title: "Staff Engineer", agent: "Fonzi", stage: "interview", next_call: null, call_via: null, updated: "2026-11-01" },
    { id: "r2", company: "Acme", title: "Principal Engineer", agent: "Fonzi", stage: "new", updated: "2026-11-02" },
  ],
  queue: [{ id: "q1", agent: "Fonzi", text: "Hi", approved_text: "Hi", status: "approved", check: { result: "ok", reasons: [] } }],
  notes: [],
  alerts: [],
  ledger: [],
  connections: {},
  paused: false,
  autopilot: false,
  hired: null,
  seq: { q: 1, r: 2 },
  something_new_from_a_fork: { keep: "me" },
});

function sandbox(saved) {
  process.env.SELLME_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "sellme-store-"));
  if (saved) fs.writeFileSync(path.join(process.env.SELLME_HOME, "state.json"), JSON.stringify(saved));
  return path.join(process.env.SELLME_HOME, "state.json");
}

/** Every value in `before`, at every depth, is still in `after` unchanged. */
function keepsEverything(before, after, at = "state") {
  if (before === null || typeof before !== "object") return assert.deepEqual(after, before, at);
  assert.equal(typeof after, "object", at);
  for (const [k, v] of Object.entries(before)) {
    if (at === "state" && k === "version") continue;
    keepsEverything(v, after?.[k], `${at}.${k}`);
  }
}

test("a version 1 file loads as version 2 and loses nothing", () => {
  sandbox(V1());
  const s = load();
  assert.equal(s.version, VERSION);
  keepsEverything(V1(), s);
  assert.equal(s.profile.floor, "$180K", "the truth check reads the floor as text");
  assert.equal(s.profile.where, "NYC or remote");
});

test("the upgrade adds the version 2 fields", () => {
  sandbox(V1());
  const s = load();
  assert.deepEqual(s.profile.pay_floor, { amount: 180000, currency: "USD", period: "year" });
  assert.deepEqual(s.profile.work_auth, []);
  assert.deepEqual(s.profile.languages, []);
  assert.equal(s.profile.seniority, null);
  assert.deepEqual(Object.keys(s.profile.location).sort(), ["places", "remote", "timezone"]);
  assert.deepEqual(s.messages, []);
  assert.deepEqual(s.availability.holds, []);
  assert.equal(s.consent.daily_limit, 10);
  // Two roles at one company stay apart: the key has the title in it.
  assert.deepEqual(s.roles.map((r) => r.key), ["fonzi|acme|staff engineer", "fonzi|acme|principal engineer"]);
  assert.equal(s.roles[0].fit, null);
  assert.deepEqual([s.queue[0].reply_to, s.queue[0].slot, s.queue[0].approved_by, s.queue[0].language], [null, null, null, null]);
});

test("consent comes from the seeker's own autopilot, and never lets a time or a match go by itself", () => {
  sandbox(V1());
  const off = load().consent;
  assert.equal(off.reply.mode, "ask", "autopilot off must not become free replies");
  sandbox({ ...V1(), autopilot: true });
  const on = load().consent;
  assert.equal(on.reply.mode, "free");
  for (const c of [off, on]) {
    assert.equal(c.scheduling.mode, "ask");
    assert.equal(c.accept.mode, "ask");
  }
});

test("saving an upgraded file writes version 2 with everything still in it", () => {
  const file = sandbox(V1());
  withState(() => {});
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.version, 2);
  keepsEverything(V1(), saved);
  assert.equal(saved.consent.reply.mode, "ask");
});

test("upgrading twice changes nothing, and never overwrites what's there", () => {
  sandbox(V1());
  const once = load();
  once.consent.scheduling.mode = "rules";
  once.profile.pay_floor = { amount: 200000, currency: "EUR", period: "year" };
  once.roles[0].key = "kept";
  const twice = upgrade(structuredClone(once));
  assert.deepEqual(twice, once);
});

test("fresh state is version 2 and matches an upgraded one", () => {
  const s = freshState();
  assert.equal(s.version, VERSION);
  assert.deepEqual(s, upgrade(structuredClone(s)));
  assert.equal(s.autopilot, false, "autopilot starts off");
  assert.equal(s.consent.reply.mode, "ask", "follows autopilot");
  sandbox();
  assert.deepEqual(load(), s);
});

test("a v1 profile missing fields still loads", () => {
  sandbox({ version: 1, profile: { name: "Ari" }, roles: [{ id: "r1", company: "Acme" }], queue: [] });
  const s = load();
  assert.deepEqual(s.profile.never_mention, []);
  assert.equal(s.profile.pay_floor, null);
  assert.equal(s.roles[0].key, "|acme|");
});

test("parseFloor reads a floor only when it reads one way", () => {
  const ok = {
    "$180K": [180000, "USD", "year"],
    "$180,000": [180000, "USD", "year"],
    "€85,000": [85000, "EUR", "year"],
    "85k EUR": [85000, "EUR", "year"],
    "£60/hr": [60, "GBP", "hour"],
    "$120 per hour": [120, "USD", "hour"],
    "₹25,00,000": [2500000, "INR", "year"],
    "₪30,000 a month": [30000, "ILS", "month"],
    "$600/day": [600, "USD", "day"],
    "US$150k": [150000, "USD", "year"],
    "$180K+": [180000, "USD", "year"],
  };
  for (const [text, want] of Object.entries(ok)) {
    const got = parseFloor(text);
    assert.deepEqual(got, { amount: want[0], currency: want[1], period: want[2] }, text);
  }
  for (const text of [null, "", "180K", "300", "$300", "$180-200K", "C$150k", "A$150k", "$150k EUR", "competitive"]) {
    assert.equal(parseFloor(text), null, String(text));
  }
});

test("setting the floor keeps the parsed copy in step", () => {
  const s = freshState();
  setProfile(s, "floor", "€90K");
  assert.deepEqual(s.profile.pay_floor, { amount: 90000, currency: "EUR", period: "year" });
  setProfile(s, "floor", "depends on the role");
  assert.equal(s.profile.floor, "depends on the role");
  assert.equal(s.profile.pay_floor, null, "an old parsed floor must not outlive the one they typed");
});

test("after the upgrade the truth check still catches the floor", () => {
  sandbox(V1());
  const s = load();
  assert.equal(revealsFloor(s, "I'm looking for $180K."), true);
  const v = check(s, { text: "Maya is looking for $180K.", asked: "What's her number?", sources: ["profile.floor"] });
  assert.notEqual(v.result, "ok");
});

test("autopilot starts off for a new user and stays as an existing user left it", () => {
  sandbox();
  assert.equal(load().autopilot, false);
  sandbox({ ...V1(), autopilot: true });
  assert.equal(load().autopilot, true, "the upgrade never changes their choice");
  sandbox({ version: 1, profile: { name: "Ari" }, roles: [], queue: [] });
  assert.equal(load().autopilot, false, "never chosen reads as off");
});
