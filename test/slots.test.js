import "./home.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { gate } from "../lib/agent.js";
import * as core from "../lib/core.js";
import { parseDays, schedulingRefusal, textMatchesSlot } from "../lib/slots.js";
import { freshState } from "../lib/store.js";

// Tuesday 5 March 2030, 10:00 to 10:30 in Berlin (UTC+1 then). Far ahead, so it's always in the future.
const TZ = "Europe/Berlin";
const SLOT = { start: "2030-03-05T09:00:00.000Z", end: "2030-03-05T09:30:00.000Z" };
const RAW = "2030-03-05T10:00+01:00/2030-03-05T10:30+01:00";

function state({ mode = "rules", windows = true } = {}) {
  const s = freshState();
  s.profile.name = "Maya";
  s.profile.location.timezone = TZ;
  core.addAgent(s, "Fonzi");
  core.addAgent(s, "Standout", { handle: "+15550100" });
  core.setAutopilot(s, true); // So it's the booking setting that decides, not autopilot.
  if (windows) core.addWindow(s, "mon-fri", "09:00-17:00");
  core.setScheduling(s, mode);
  return s;
}
const offer = (s, d = {}) => core.addDraft(s, { agent: "Fonzi", kind: "slot", text: "Tuesday, March 5 at 10:00 works for me.", slot: RAW, ...d });
const codes = (q) => q.check.reasons.map((r) => r.code);

test("the words must say exactly the slot, and nothing else", () => {
  const yes = [
    "Tuesday, March 5 at 10:00 works for me.",
    "How about Tue 5 Mar, 10:00-10:30 (GMT+1)?",
    "2030-03-05 at 10am suits me.",
    "Tuesday the 5th of March, 10:00 to 10:30, 2030.",
  ];
  for (const t of yes) assert.equal(textMatchesSlot(t, SLOT, TZ), true, t);
  const no = [
    "Tuesday at 10am or 2pm", // a second time
    "Wednesday March 6 at 10:00", // another day
    "Tuesday at 11:00",
    "10am works", // no day
    "Tomorrow at 10am",
    "3/5 at 10am", // reads two ways
    "Tuesday March 5 at 10am ET", // another zone
    "Tuesday March 5, 2031 at 10am",
    "Tuesday, March 5 at 10:00, or Thursday",
    "Tuesday at noon",
    "",
  ];
  for (const t of no) assert.equal(textMatchesSlot(t, SLOT, TZ), false, t);
});

test("ask, the default, never offers a time by itself", () => {
  const s = freshState();
  s.profile.location.timezone = TZ;
  core.addAgent(s, "Fonzi");
  core.setAutopilot(s, true);
  assert.equal(s.consent.scheduling.mode, "ask");
  const q = offer(s);
  assert.equal(q.status, "pending");
  assert.deepEqual(codes(q), ["scheduling"]);
  assert.deepEqual(core.outbox(s), []);
});

test("rules offers one exact time inside the user's hours by itself", () => {
  const s = state();
  const q = offer(s);
  assert.equal(q.status, "approved");
  assert.equal(q.auto, true);
  assert.equal(q.approved_by, "rules");
  assert.deepEqual(q.slot, { ...SLOT, timezone: null });
});

test("rules still waits on anything it can't check", () => {
  const s = state();
  assert.deepEqual(codes(offer(s, { text: "Tuesday at 2pm works." })), ["slot_mismatch"]);
  assert.deepEqual(codes(offer(s, { text: "Tuesday March 5, 10:00 then?", slot: undefined })), ["scheduling"], "no slot to check");
  const reply = core.addDraft(s, { agent: "Fonzi", asked: "When can Maya talk?", text: "Maya can do Thu 4 PM.", sources: ["profile.name"] });
  assert.equal(reply.status, "pending", "a reply naming a time has no slot to check");
  assert.ok(codes(reply).includes("scheduling"));
  const early = "2030-03-05T07:00+01:00/2030-03-05T07:30+01:00";
  assert.deepEqual(codes(offer(s, { slot: early, text: "Tuesday, March 5 at 7:00 works." })), ["outside_hours"]);
  const weekend = "2030-03-09T10:00+01:00/2030-03-09T10:30+01:00";
  assert.deepEqual(codes(offer(s, { slot: weekend, text: "Saturday, March 9 at 10:00 works." })), ["outside_hours"]);
  assert.deepEqual(core.outbox(s), []);
});

test("rules waits without a time zone, or without any hours set", () => {
  const s = state({ windows: false });
  assert.deepEqual(codes(offer(s)), ["outside_hours"]);
  const t = state();
  t.profile.location.timezone = null;
  t.availability.timezone = null;
  assert.match(offer(t).check.reasons[0].message, /time zone/);
});

test("a time that is gone, or isn't one call, waits", () => {
  const s = state();
  const q = { kind: "slot", text: "Tuesday, March 5 at 10:00", slot: { start: "2020-03-03T09:00:00Z", end: "2020-03-03T09:30:00Z" } };
  assert.match(schedulingRefusal(s, q)[0].message, /passed/);
  const long = { ...q, slot: { start: SLOT.start, end: "2030-03-05T15:00:00Z" } };
  assert.match(schedulingRefusal(s, long)[0].message, /one call/);
});

test("two agents can't both get the same time, buffer included", () => {
  const s = state();
  assert.equal(offer(s).status, "approved");
  const near = "2030-03-05T10:40+01:00/2030-03-05T11:10+01:00"; // 10 minutes after, under the 15 kept clear
  const q = core.addDraft(s, { agent: "Standout", kind: "slot", text: "Tuesday, March 5 at 10:40 works.", slot: near });
  assert.equal(q.status, "pending");
  assert.deepEqual(codes(q), ["clash"]);
  assert.match(q.check.reasons[0].message, /Fonzi/);
});

test("a call already on a role is busy time too", () => {
  const s = state();
  s.roles.push({ id: "r1", company: "Acme", agent: "Standout", stage: "interview", next_call: "2030-03-05T09:15:00Z" });
  assert.deepEqual(codes(offer(s)), ["clash"]);
});

test("the daily cap counts what's already that day", () => {
  const s = state();
  core.setAvailability(s, "max", "1");
  assert.equal(offer(s).status, "approved");
  const later = "2030-03-05T15:00+01:00/2030-03-05T15:30+01:00";
  const q = core.addDraft(s, { agent: "Standout", kind: "slot", text: "Tuesday, March 5 at 15:00 works.", slot: later });
  assert.deepEqual(codes(q), ["day_full"]);
});

test("in ask mode a clash shows on the card", () => {
  const s = state();
  offer(s);
  core.setScheduling(s, "ask");
  core.approve(s, "q1");
  const q = core.addDraft(s, { agent: "Standout", kind: "slot", text: "Tuesday, March 5 at 10:00 works.", slot: RAW });
  assert.deepEqual(codes(q), ["scheduling", "clash"]);
});

test("an agent set to ask first is asked, whatever the scheduling mode", () => {
  const s = state();
  core.setAuto(s, "Fonzi", false);
  assert.equal(offer(s).status, "pending");
});

test("taking back the rules takes back what they approved but hasn't gone", () => {
  for (const change of [(s) => core.setScheduling(s, "ask"), (s) => core.setAvailability(s, "clear"), (s) => core.addWindow(s, "sat", "10:00-12:00") && core.setAvailability(s, "max", "0")]) {
    const s = state();
    const q = offer(s);
    assert.equal(q.status, "approved");
    change(s);
    assert.equal(q.status, "pending", "it waits for the user again");
    assert.equal(q.approved_by, null);
    assert.deepEqual(core.outbox(s), []);
  }
});

test("a settings change that still allows it approves it again", () => {
  const s = state();
  const q = offer(s);
  core.setAvailability(s, "buffer", "5");
  assert.equal(q.status, "approved");
});

test("the user's own yes is recorded as theirs", () => {
  const s = state({ mode: "ask" });
  const q = offer(s);
  core.approve(s, q.id);
  assert.equal(q.approved_by, "you");
});

test("a slot needs an exact time with its offset, on a slot draft", () => {
  const s = state();
  assert.throws(() => offer(s, { slot: "2030-03-05T10:00/2030-03-05T10:30" }), /offset/);
  assert.throws(() => offer(s, { slot: "2030-03-05T10:30+01:00/2030-03-05T10:00+01:00" }), /end after/);
  assert.throws(() => offer(s, { kind: "reply" }), /--kind slot/);
  assert.throws(() => offer(s, { timezone: "Mars/Base" }), /time zone/);
  assert.throws(() => core.setScheduling(s, "free"), /calendar/);
  assert.throws(() => core.addWindow(s, "someday", "10:00-12:00"), /Days/);
  assert.throws(() => core.addWindow(s, "mon", "16:00-10:00"), /Hours/);
});

test("days read the way people write them", () => {
  assert.deepEqual(parseDays("mon-fri"), ["mon", "tue", "wed", "thu", "fri"]);
  assert.deepEqual(parseDays("weekdays"), ["mon", "tue", "wed", "thu", "fri"]);
  assert.deepEqual(parseDays("fri-mon"), ["fri", "sat", "sun", "mon"]);
  assert.deepEqual(parseDays("Mon, Wednesday"), ["mon", "wed"]);
  assert.equal(parseDays("blursday"), null);
});

test("a run can't change when it may book", () => {
  const s = state();
  for (const command of ["sellme booking rules", "sellme booking window mon-sun 00:00-23:59", "sellme booking clear", "sellme booking max 20"]) {
    assert.equal(gate({ tool_name: "Bash", tool_input: { command } }, s, { run: "r" }).decision, "deny", command);
  }
});
