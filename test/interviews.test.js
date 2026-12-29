import "./home.js";
// Practice interviews, the debrief after a call, the daily summary, and agents the catalog has paused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gate } from "../lib/agent.js";
import { draftRows } from "../lib/app.js";
import { CATALOG } from "../lib/catalog.js";
import * as core from "../lib/core.js";
import { digest, digestLine, digestText, worthSaying } from "../lib/digest.js";
import { pickAgents } from "../lib/match.js";
import { dailySummary, notifyNew } from "../lib/notify.js";
import { buildRows } from "../lib/picker.js";
import { ROUNDS, aiInterviewer, parsePractice, practicePrompt, practiceTurn } from "../lib/practice.js";
import { prepPrompt } from "../lib/prep.js";
import { checkLanes } from "../lib/schedule.js";
import { freshState } from "../lib/store.js";
import { checkAll, classify, report, targets } from "../scripts/check-agents.mjs";

const HOUR = 60 * 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

function seeker() {
  const s = freshState();
  core.setProfile(s, "name", "Maya Cohen");
  core.setProfile(s, "roles", "Staff Engineer");
  core.setProfile(s, "where", "NYC or remote");
  core.setProfile(s, "floor", "$180K");
  core.addFact(s, "Led a team of 6 engineers at Acme", "resume.pdf");
  core.addAgent(s, "Fonzi");
  return s;
}
/** A role whose call ended `endedAgo` ms ago (calls are taken to last an hour). */
function afterCall(s, endedAgo = HOUR, extra = {}) {
  const role = core.addRole(s, { company: "Northwind", title: "Staff Engineer", agent: "Fonzi", stage: "interview", ...extra });
  role.next_call = ago(endedAgo + HOUR);
  return role;
}
const plain = new Proxy({}, { get: () => (x) => x });

// ---------------------------------------------------------------- practice
test("practice asks one question first, from their facts, and never sees the floor", () => {
  const s = seeker();
  const role = afterCall(s);
  const first = practicePrompt(s, role, []);
  assert.match(first, /Ask the first question, the way the interviewer would, and nothing else/);
  assert.match(first, /Led a team of 6 engineers at Acme/);
  assert.doesNotMatch(first, /180/, "the salary floor stays out");
  assert.match(first, /never invent a credential/);
  assert.match(first, /"done": false/);
  const next = practicePrompt(s, role, [{ who: "sellme", text: "Tell me about a team you led." }, { who: "you", text: "I led six engineers." }]);
  assert.match(next, /A STRONGER ANSWER/);
  assert.match(next, /User: I led six engineers\./);
});

test("practice ends on done or after five answers, whatever the model says", async () => {
  const s = seeker();
  const role = afterCall(s);
  const turns = (n) => Array.from({ length: n }, (_, i) => [{ who: "sellme", text: `Q${i}` }, { who: "you", text: `A${i}` }]).flat();
  assert.match(practicePrompt(s, role, [...turns(1), { who: "sellme", text: "Q" }, { who: "you", text: "done" }]), /The practice is over\. Don't ask another question/);
  assert.match(practicePrompt(s, role, turns(ROUNDS)), /THREE THINGS TO WORK ON/);
  const run = async () => '{"say": "And another question?", "done": false}';
  const tool = { id: "claude" };
  assert.equal((await practiceTurn(s, role, turns(2), { tool, run })).done, false);
  assert.equal((await practiceTurn(s, role, turns(ROUNDS), { tool, run })).done, true, "it can't go on forever");
  assert.deepEqual(parsePractice('noise {"say": "Good.\\\\nNext", "done": true} noise'), { say: "Good.\nNext", done: true });
  assert.ok(parsePractice("not json").refused);
  assert.ok((await practiceTurn(s, role, [], { tool: null })).failed);
});

test("an AI interviewer gets its own coaching, and what practice found goes into the next brief", () => {
  const s = seeker();
  core.addAgent(s, "Mercor");
  const gig = core.addRole(s, { company: "Mercor", agent: "Mercor", stage: "interview" });
  assert.equal(aiInterviewer(gig), true);
  assert.match(practicePrompt(s, gig, []), /run by an AI interviewer, on camera/);
  const role = afterCall(s);
  assert.equal(aiInterviewer(role), false);
  assert.doesNotMatch(practicePrompt(s, role, []), /AI interviewer, on camera/);
  core.savePractice(s, role.id, { rounds: 5, notes: "1. Open with the result, not the backstory." });
  assert.match(prepPrompt(s, role, []), /From their last practice interview[^\n]*\n1\. Open with the result/);
});

// ---------------------------------------------------------------- debrief
test("a call that just ended asks for a debrief, once, and not for a dead or future one", () => {
  const s = seeker();
  const role = afterCall(s);
  const future = core.addRole(s, { company: "Globex", stage: "interview", nextCall: "2030-03-05 10:00" });
  const dead = afterCall(s, HOUR, { company: "Initech", stage: "rejected" });
  const old = afterCall(s, 3 * 24 * HOUR, { company: "Umbrella" });
  assert.deepEqual(core.dueDebriefs(s).map((r) => r.id), [role.id]);
  assert.ok(![future.id, dead.id, old.id].some((id) => core.dueDebriefs(s).some((r) => r.id === id)));
  const row = draftRows(s).find((r) => r.debrief);
  assert.equal(row.id, role.id);
  assert.match(row.line, /Northwind, Staff Engineer/);

  assert.throws(() => core.addDebrief(s, role.id, {}), /at least one thing/);
  core.addDebrief(s, role.id, { asked: "system design for a queue", went: "well, but I rambled on scaling", next: "take-home by Friday" });
  assert.deepEqual(core.dueDebriefs(s), []);
  assert.equal(draftRows(s).some((r) => r.debrief), false);
});

test("a debrief feeds the thank-you and the next brief, in the user's words", () => {
  const s = seeker();
  const role = afterCall(s);
  assert.equal(core.pushList(s).calls_to_follow_up[0].debrief, undefined);
  core.addDebrief(s, role.id, { asked: "system design for a queue", next: "take-home by Friday" });
  assert.equal(core.pushList(s).calls_to_follow_up[0].debrief.next, "take-home by Friday");
  assert.match(prepPrompt(s, role, []), /Earlier rounds with this company, as the user told it[^\n]*\n- \d{4}-\d{2}-\d{2}: they asked system design for a queue; next: take-home by Friday/);
  assert.match(practicePrompt(s, role, []), /asked system design for a queue/);
});

test("skipping a debrief stops the question without leaving words behind, and a run can't write one", () => {
  const s = seeker();
  const role = afterCall(s);
  core.addDebrief(s, role.id, { skipped: true });
  assert.deepEqual(core.dueDebriefs(s), []);
  assert.equal(core.lastDebrief(role), null);
  assert.doesNotMatch(prepPrompt(s, role, []), /Earlier rounds/);
  for (const command of [`sellme debrief ${role.id} --went "great"`, "sellme today"]) {
    assert.equal(gate({ tool_name: "Bash", tool_input: { command } }, s, { run: "r" }).decision, "deny", command);
  }
});

// ---------------------------------------------------------------- the daily summary
function busyDay() {
  const s = seeker();
  const a = core.addDraft(s, { agent: "Fonzi", asked: "Can you work from NYC?", text: "Yes. NYC or remote.", sources: ["profile.where"] });
  core.approve(s, a.id);
  core.markSent(s, a.id);
  const role = core.addRole(s, { company: "Northwind", title: "Staff Engineer", agent: "Fonzi" });
  core.setRole(s, role.id, "interview");
  core.setNextCall(s, role.id, new Date(Date.now() + 20 * HOUR).toISOString());
  core.addBlock(s, { agent: "Fonzi", asked: "What is your secret project called?", reason: "Not in your facts." });
  return s;
}

test("the summary counts what happened since the last one, and its one line names nobody", () => {
  const s = busyDay();
  const d = digest(s);
  assert.deepEqual([d.sent, d.heard, d.new_roles.length, d.interviews, d.calls.length, d.waiting], [1, 2, 1, ["Northwind"], 1, 1]);
  const line = digestLine(d);
  assert.equal(line, "Since yesterday: 1 message sent, 1 new role, 1 interview, 1 call in the next two days. 1 thing is waiting on you.");
  assert.doesNotMatch(line, /Northwind|Fonzi|secret/);
  assert.match(digestText(d, plain), /New: Northwind, Staff Engineer · Fonzi/);
  const later = digest(s, { since: new Date(Date.now() + 1000).toISOString(), now: new Date(Date.now() + 2000) });
  assert.deepEqual([later.sent, later.new_roles.length, later.interviews.length], [0, 0, 0], "what was already summed up isn't counted again");
  assert.equal(worthSaying(digest(freshState())), false);
});

test("the summary goes once a day, from 8 in the morning, as one notification", async () => {
  const s = busyDay();
  const at = (h, day = 9) => new Date(2030, 2, day, h, 0, 0);
  for (const q of s.queue) for (const k of ["created", "sent_at", "received"]) if (q[k]) q[k] = at(6).toISOString();
  for (const r of s.roles) Object.assign(r, { created: at(6).toISOString(), next_call: at(20).toISOString(), moves: r.moves.map((m) => ({ ...m, at: at(6).toISOString() })) });
  assert.equal(dailySummary(s, at(7)), null, "not before 8");
  const sent = [];
  const go = (now) => notifyNew({ read: () => s, write: (fn) => fn(s), send: (t, b) => sent.push(b), now });
  await go(at(9));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^Since yesterday: 1 message sent, .*1 thing is waiting on you\. Type sellme today for the rest\.$/);
  await go(at(10));
  await go(at(15));
  assert.equal(sent.length, 1, "once a day, and what's waiting isn't announced a second time");
  await go(at(9, 10));
  assert.equal(sent.length, 2, "the next morning");
  assert.match(sent[1], /^A quiet day\. 1 thing is waiting/);

  const quiet = freshState();
  const none = [];
  await notifyNew({ read: () => quiet, write: (fn) => fn(quiet), send: (t, b) => none.push(b), now: at(9) });
  assert.deepEqual(none, [], "nothing to say, nothing sent");
  assert.equal(quiet.notify.summary_day, "2030-03-09");
  s.notify.on = false;
  assert.equal(dailySummary(s, at(9, 11)), null);
});

// ---------------------------------------------------------------- agents the catalog has paused
test("a paused agent isn't read, suggested or opened, and its users hear once when it stops and once when it's back", (t) => {
  const s = seeker();
  core.addAgent(s, "Dex");
  CATALOG.dex.paused = "Its site is down";
  t.after(() => delete CATALOG.dex.paused);

  const lanes = checkLanes(s, { platform: "linux" });
  assert.ok(!lanes.some((l) => l.prompt.includes("Dex")), "its lane doesn't run");
  assert.deepEqual(checkLanes(s, { platform: "linux", start: "Dex" }), []);
  assert.ok(lanes.some((l) => l.prompt.includes("Fonzi")), "the others still do");

  assert.deepEqual(core.notePaused(s), ["Dex"]);
  assert.deepEqual(core.notePaused(s), [], "said once");
  assert.equal(s.alerts.length, 1);
  assert.match(s.alerts[0].text, /Its site is down\. SELLME has stopped reading and writing to Dex/);
  assert.equal(core.draftOpening(s, "Dex"), null);
  assert.match(buildRows(s).find((r) => r.name === "Dex").detail, /paused: its site is down/);

  const other = freshState();
  core.setProfile(other, "roles", "Staff Engineer");
  assert.equal(pickAgents(other, { platform: "darwin" }).rest.find((r) => r.name === "Dex").why_not, "Paused: Its site is down");

  delete CATALOG.dex.paused;
  assert.deepEqual(core.notePaused(s), ["Dex"]);
  assert.match(s.notes.at(-1).text, /Dex works again/);
  assert.ok(checkLanes(s, { platform: "linux" }).some((l) => l.prompt.includes("Dex")));
});

test("the daily agent check tells a sign-in wall from a dead site, and tries a failure twice", async () => {
  assert.equal(classify({ status: 200 }), "ok");
  assert.equal(classify({ status: 401 }), "blocked");
  assert.equal(classify({ status: 403 }), "blocked");
  assert.equal(classify({ status: 404 }), "down");
  assert.equal(classify({ status: 503 }), "down");
  assert.equal(classify({ error: "ENOTFOUND" }), "down");

  const catalog = { a: { name: "A", signin: "https://a.example", mcp: { url: "https://a.example/mcp" } }, b: { name: "B", signin: "https://b.example" }, c: { name: "C", signin: "https://c.example", paused: "down" } };
  assert.deepEqual(targets(catalog).map((x) => `${x.agent} ${x.what}`), ["A page", "A server", "B page"], "a paused one isn't checked");
  const calls = {};
  const fetchFn = async (url) => {
    calls[url] = (calls[url] ?? 0) + 1;
    if (url === "https://a.example/mcp") return { status: 401 };
    if (url === "https://b.example") {
      if (calls[url] === 1) throw Object.assign(new Error("x"), { cause: { code: "ECONNRESET" } });
      return { status: 200 };
    }
    return { status: 200 };
  };
  const rows = await checkAll({ catalog, fetchFn });
  assert.deepEqual(rows.map((r) => r.result), ["ok", "blocked", "ok"], "one blip isn't an alarm");
  assert.equal(calls["https://b.example"], 2);
  assert.match(report(rows), /Every agent answers/);
  const dead = await checkAll({ catalog, fetchFn: async () => ({ status: 404 }) });
  assert.match(report(dead), /3 not answering: A, B\.\n.*paused: "why"/);
});
