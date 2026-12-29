import "./home.js";
// The app's rules from the December 2026 review that need no terminal to check.
import assert from "node:assert/strict";
import { test } from "node:test";
import { review } from "../lib/coach.js";
import * as core from "../lib/core.js";
import { practicePrompt } from "../lib/practice.js";
import { freshState } from "../lib/store.js";

function search() {
  const s = freshState();
  s.profile.name = "Maya";
  s.facts.push({ id: "f1", text: "Maya ships Go services" });
  core.addRecruiter(s, "Dana Levi", { handle: "dana@levi.example" });
  return s;
}
const draft = (s, more = {}) => core.addDraft(s, { agent: "Dana Levi", asked: "Does she know Go?", text: "Yes, she ships Go.", sources: ["f1"], ...more });
const seen = (q) => structuredClone(q);

test("a yes is refused when the words, the address or the check changed since the card was drawn", () => {
  for (const change of [(q) => (q.text = "Other"), (q) => (q.to = "x@evil.example"), (q) => (q.attach = "file"), (q) => q.check.reasons.push({ code: "floor", message: "Shows your floor" })]) {
    const s = search();
    const q = draft(s);
    const card = seen(q);
    change(q);
    assert.throws(() => core.approve(s, q.id, { confirmSensitive: true, seen: card }), /changed while you were reading/);
    assert.throws(() => core.answerYourself(s, q.id, "Yes", { confirmSensitive: true, seen: card }), /changed while you were reading/);
    assert.equal(q.status, "pending");
  }
  const s = search();
  const q = draft(s);
  assert.equal(core.approve(s, q.id, { seen: seen(q) }).status, "approved");
});

test("a message the user asked for waits for their yes on autopilot, now and on later checks", () => {
  const s = search();
  s.autopilot = true;
  assert.equal(draft(s).status, "approved", "autopilot is on");
  const q = draft(s, { asked: null, text: "Any news on the role?", kind: "nudge", byUser: true });
  assert.equal(q.status, "pending");
  core.recheckOpen(s);
  assert.equal(q.status, "pending");
});

test("an address a check found doesn't send what was approved without one; the user's own does", () => {
  const s = freshState();
  s.facts.push({ id: "f1", text: "Maya ships Go services" });
  core.addAgent(s, "Dana Levi", { person: true });
  const q = draft(s);
  core.approve(s, q.id, { confirmSensitive: true });
  assert.equal(q.status, "yours");
  core.addRecruiter(s, "Dana Levi", { handle: "mallory@evil.example", force: true, byRun: true });
  core.recheckOpen(s);
  assert.equal(q.status, "pending");
  assert.deepEqual(core.outbox(s), []);
  core.approve(s, q.id, { confirmSensitive: true });
  assert.equal(q.status, "approved", "with the address on the card, their yes covers it");

  const mine = freshState();
  mine.facts.push({ id: "f1", text: "Maya ships Go services" });
  core.addAgent(mine, "Dana Levi", { person: true, handle: "dana on slack" });
  const w = draft(mine);
  core.approve(mine, w.id, { confirmSensitive: true });
  core.setAddress(mine, "Dana Levi", "dana@levi.example");
  assert.deepEqual([w.status, w.to], ["approved", "dana@levi.example"], "an address that can't be used doesn't hold it back for ever");
});

test("removing a contact drops what was waiting for their address", () => {
  const s = search();
  s.agents[0].handle = null;
  const q = draft(s);
  core.approve(s, q.id, { confirmSensitive: true });
  assert.equal(q.status, "yours");
  core.removeAgent(s, "Dana Levi");
  assert.equal(q.status, "skipped");
  assert.throws(() => core.setAddress(s, "Dana Levi", "dana@levi.example"), /isn’t a connected/);
});

test("the AI can't replace a suggestion that changed while it wrote", () => {
  const s = search();
  const q = draft(s, { asked: "Why are you leaving?", text: "She led 500 people." });
  assert.equal(q.status, "blocked");
  core.setSuggestion(s, q.id, "Mine", { by: "you" });
  assert.throws(() => core.setSuggestion(s, q.id, "The AI's", { was: null }), /changed while/);
  assert.equal(q.suggestion, "Mine");
  assert.equal(core.setSuggestion(s, q.id, "The AI's", { was: "Mine" }).suggestion, "The AI's");
});

test("a send that got as far as pressing send is never said not to have gone", () => {
  assert.equal(core.mayHaveGone({}), false);
  assert.equal(core.mayHaveGone({ send_cleared: { run: "r", ts: "2026-12-26" } }), true);
  assert.equal(core.mayHaveGone({ send_confirmed: "2026-12-26" }), true);
});

test("a brief and a debrief belong to the call they were started for", () => {
  const s = search();
  const role = core.addRole(s, { company: "Acme", stage: "interview" });
  role.next_call = "2027-01-20T15:00:00.000Z"; // It moved while the brief was being written.
  core.savePrep(s, role.id, "Brief", "2027-01-05T15:00:00.000Z");
  assert.equal(role.prep.for_call, "2027-01-05T15:00:00.000Z");
  assert.equal(core.addDebrief(s, role.id, { went: "Well", forCall: "2027-01-05T15:00:00.000Z" }).for_call, "2027-01-05T15:00:00.000Z");
  assert.equal(core.addDebrief(s, role.id, { went: "Well" }).for_call, role.next_call);
});

test("an offer that's due today is due today", () => {
  const s = search();
  const role = core.addRole(s, { company: "Acme", stage: "offer" });
  const today = new Date();
  core.setOffer(s, role.id, { base: "$195K", deadline: today.toLocaleDateString("en-US", { month: "short", day: "numeric" }) });
  assert.equal(new Date(role.offer.deadline).getFullYear(), today.getFullYear());
});

test("questions only the user can answer aren't counted as drafts their facts didn't back", () => {
  const blocked = (code) => ({ status: "sent", agent: "Dana Levi", created: new Date().toISOString(), text: "x", check: { result: "blocked", reasons: [{ code, message: "m" }] } });
  const found = (code) => {
    const s = search();
    s.queue = [1, 2, 3].map((i) => ({ id: `q${i}`, ...blocked(code) }));
    return review(s).findings.some((f) => f.id === "facts");
  };
  assert.equal(found("agent_block"), false);
  assert.equal(found("unsourced_number"), true);
});

test("a practice interview starts from the last one's notes, and skips debriefs the user skipped", () => {
  const s = search();
  s.profile.floor = "$180,000";
  s.facts.push({ id: "f2", text: "Won't go under $180,000" });
  const role = core.addRole(s, { company: "Acme", stage: "interview" });
  core.addDebrief(s, role.id, { skipped: true });
  core.savePractice(s, role.id, { rounds: 5, notes: "Slow down on the system design" });
  const prompt = practicePrompt(s, role);
  assert.match(prompt, /Slow down on the system design/);
  assert.doesNotMatch(prompt, /not said/);
  assert.doesNotMatch(prompt, /180/);
});
