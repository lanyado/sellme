import "./home.js";
// The first run: notifications, where to start, the opening message, the intake answers and the readiness score.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gate } from "../lib/agent.js";
import * as core from "../lib/core.js";
import { QUESTIONS, openingText } from "../lib/intake.js";
import { pickAgents } from "../lib/match.js";
import { command, notice, notifyNew, setPhone, show } from "../lib/notify.js";
import { buildRows } from "../lib/picker.js";
import * as view from "../lib/render.js";
import { freshState, upgrade } from "../lib/store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function seeker({ roles = "Staff Engineer", where = "NYC or remote" } = {}) {
  const s = freshState();
  core.setProfile(s, "name", "Maya Cohen");
  core.setProfile(s, "roles", roles);
  core.setProfile(s, "where", where);
  core.setProfile(s, "floor", "$180K");
  return s;
}
const codes = (q) => q.check.reasons.map((r) => r.code);

// ---------------------------------------------------------------- notifications
test("a notification names who is waiting, once, and never what they wrote", async () => {
  const s = seeker();
  core.addAgent(s, "Fonzi");
  assert.equal(notice(s), null, "nothing waiting, nothing to say");
  core.addBlock(s, { agent: "Fonzi", asked: "What is your secret project called?", reason: "Not in your facts." });
  const first = notice(s);
  assert.match(first.body, /^Fonzi is waiting on you\./);
  assert.doesNotMatch(first.body, /secret project/, "it can show on a locked screen");

  const sent = [];
  const write = (fn) => fn(s);
  assert.ok(await notifyNew({ read: () => s, write, send: (t, b) => sent.push([t, b]) }));
  assert.equal(await notifyNew({ read: () => s, write, send: (t, b) => sent.push([t, b]) }), null, "the same thing is never announced twice");
  assert.equal(sent.length, 1);

  core.addAlert(s, "Standout", "They sent an offer letter.", "Offer");
  assert.match(notice(s).body, /^Standout is waiting on you/, "only what's new");
  await notifyNew({ read: () => s, write, send: () => {} });
  core.skip(s, s.queue[0].id);
  await notifyNew({ read: () => s, write, send: () => {} });
  assert.deepEqual(s.notify.told, [s.alerts[0].id], "what's no longer waiting is forgotten, so the list can't grow");
});

test("notifications stay quiet when off or paused", () => {
  const s = seeker();
  core.addAgent(s, "Fonzi");
  core.addBlock(s, { agent: "Fonzi", asked: "Favourite editor?", reason: "Not in your facts." });
  s.notify.on = false;
  assert.equal(notice(s), null);
  s.notify.on = true;
  s.paused = true;
  assert.equal(notice(s), null);
});

test("a name can't become code in the notifier", () => {
  const evil = 'x" & (do shell script "touch /tmp/pwned") & "';
  for (const platform of ["darwin", "linux", "win32"]) {
    const how = command(platform, "SELLME", evil);
    const script = how.args.filter((a) => a !== evil).join(" ");
    assert.doesNotMatch(script, /pwned/, `${platform}: the words are an argument or an environment value, not script`);
    assert.ok(how.args.includes(evil) || how.env?.SELLME_NOTE_BODY === evil, platform);
  }
  assert.equal(command("sunos", "a", "b"), null);
  const calls = [];
  assert.equal(show("SELLME", "hi", { platform: "linux", spawnFn: (cmd, args, opts) => (calls.push([cmd, args, opts.shell]), {}) }), true);
  assert.deepEqual(calls, [["notify-send", ["--app-name=SELLME", "--", "SELLME", "hi"], undefined]]);
  assert.equal(show("a", "b", { platform: "linux", spawnFn: () => { throw new Error("not installed"); } }), false, "a machine without a notifier is not an error");
});

test("older saved data gets notifications, intake and setup fields without losing anything", () => {
  const old = { version: 1, profile: { name: "Maya", roles: ["Eng"], floor: "$1", where: "NYC", never_mention: ["Acme"] }, facts: [{ id: "f1", text: "x", source: "y" }], agents: [], roles: [], queue: [], seq: { f: 1 } };
  const s = upgrade(structuredClone(old));
  assert.deepEqual(s.notify, { on: true, told: [], phone: null });
  assert.deepEqual(s.intake, { answers: {} });
  assert.deepEqual(s.setup, { started: null, first_agent: null });
  assert.deepEqual(s.facts, old.facts);
  assert.deepEqual(s.profile.never_mention, ["Acme"]);
});

// ---------------------------------------------------------------- where to start
test("an engineer is pointed at agents for engineers, each with a reason", () => {
  const { picks, rest } = pickAgents(seeker(), { platform: "darwin" });
  assert.ok(picks.length >= 3 && picks.length <= 5);
  assert.equal(picks[0].name, "Fonzi");
  assert.match(picks[0].why, /fits your roles/);
  for (const p of picks) assert.ok(p.why.length > 10, `${p.name} has a reason`);
  assert.equal(rest.find((r) => r.name === "Jobright").why_not, "An auto-apply tool, not a recruiter");
  assert.match(rest.find((r) => r.name === "Mercor").why_not, /gigs/);
});

test("someone who isn't an engineer isn't sent to engineering agents, and no Mac means no iMessage agents", () => {
  const { picks, rest } = pickAgents(seeker({ roles: "Account Executive" }), { platform: "linux" });
  const names = picks.map((p) => p.name);
  for (const no of ["Fonzi", "Dex", "hackajob", "Standout", "Clera"]) assert.ok(!names.includes(no), no);
  assert.ok(names.includes("Jack & Jill"));
  assert.match(rest.find((r) => r.name === "Clera").why_not, /needs a Mac/);
});

test("an agent whose terms ban bots is never suggested, on any machine, and says why", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    const { picks, rest } = pickAgents(seeker(), { platform, max: 99 });
    for (const name of ["Standout", "Simplify"]) {
      assert.ok(!picks.some((p) => p.name === name), `${name} on ${platform}`);
      assert.match(rest.find((r) => r.name === name).why_not, /terms ban bots/, `${name} on ${platform}`);
    }
  }
});

test("nothing we publish promises checks around the clock: they stop when the computer sleeps", () => {
  for (const file of ["README.md", "package.json", "assets/hero.svg"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), "utf8"), /24\/7|365 days|around the clock/i, file);
  }
});

test("a connected or skipped agent isn't suggested again, and Terminal only where it hires", () => {
  const s = seeker();
  core.addAgent(s, "Fonzi");
  core.setConnection(s, "Dex", "skip");
  const here = pickAgents(s, { platform: "darwin" });
  assert.ok(![...here.picks, ...here.rest].some((p) => ["Fonzi", "Dex"].includes(p.name)));
  assert.match(here.rest.find((r) => r.name === "Terminal").why_not, /Canada/);
  assert.ok(pickAgents(seeker({ where: "Toronto, Canada" }), { platform: "darwin" }).picks.some((p) => p.name === "Terminal"));
});

test("what an agent pays is never an input to where to start", () => {
  const src = fs.readFileSync(path.join(ROOT, "lib/match.js"), "utf8");
  assert.doesNotMatch(src, /from "\.\/referrals\.js"|payout|referral_link/);
});

// ---------------------------------------------------------------- the opening message
test("connecting an agent drafts one opening from saved facts, and it waits for the user's yes even on autopilot", () => {
  const s = seeker();
  core.answerIntake(s, "authorization", "US citizen");
  core.answerIntake(s, "experience", "8 years in backend engineering");
  core.answerIntake(s, "why", "My team was merged");
  core.setAutopilot(s, true);
  core.addAgent(s, "Fonzi");
  const q = core.draftOpening(s, "Fonzi");
  assert.equal(q.status, "pending", JSON.stringify(q.check));
  assert.equal(q.auto, undefined, "a first message is the user's to send");
  assert.match(q.text, /^Hi, I'm SELLME, an AI agent working for Maya Cohen\. Maya is looking for Staff Engineer roles\. Location: NYC or remote\. Work authorization: US citizen\. Experience: 8 years in backend engineering\. What else/);
  assert.doesNotMatch(q.text, /\n/, "one line: a line break sends the message in some chats");
  assert.doesNotMatch(q.text, /180|merged/, "never the floor, and not the why-now answer");
  assert.equal(s.agents[0].intro, undefined, "so no AI run opens the same conversation again");
  assert.equal(core.draftOpening(s, "Fonzi"), null, "one opening per agent");
});

test("no opening for a person, an agent without a chat, one a run added, or before there's a name and roles", () => {
  const s = seeker();
  core.addRecruiter(s, "Dana Levi", { handle: "dana@example.com" });
  core.addAgent(s, "Hedgy");
  core.addAgent(s, "Clera", { handle: "+15550100", byRun: true });
  for (const name of ["Dana Levi", "Hedgy", "Clera"]) assert.equal(core.draftOpening(s, name), null, name);
  const blank = freshState();
  core.addAgent(blank, "Fonzi");
  assert.equal(core.draftOpening(blank, "Fonzi"), null);
  assert.equal(blank.agents[0].intro, true, "the usual first check still opens it");
});

test("an opening with a made-up number or a never-mention name is blocked like any draft", () => {
  const s = seeker();
  core.addNeverMention(s, "Initech");
  core.answerIntake(s, "companies", "Anything but Initech");
  core.addAgent(s, "Fonzi");
  assert.ok(codes(core.draftOpening(s, "Fonzi")).includes("never_mention"));
  assert.equal(core.approveOpenings(s).length, 0, "a blocked opening isn't approved in the batch");
});

test("a waiting opening follows new answers, unless the user changed its words", () => {
  const s = seeker();
  core.addAgent(s, "Fonzi");
  core.addAgent(s, "Dex");
  const a = core.draftOpening(s, "Fonzi");
  const b = core.draftOpening(s, "Dex");
  core.editDraft(s, b.id, "Hi, I'm SELLME, Maya Cohen's AI agent. Which roles fit?");
  core.answerIntake(s, "start", "two weeks after an offer");
  assert.match(a.text, /Can start: two weeks after an offer\./);
  assert.equal(a.status, "pending", JSON.stringify(a.check));
  assert.doesNotMatch(b.text, /Can start/, "the user's own wording is left alone");
  core.setProfile(s, "where", "Berlin");
  assert.match(a.text, /Location: Berlin\./);
});

test("one yes approves every ready opening and nothing else", () => {
  const s = seeker();
  for (const name of ["Fonzi", "Dex"]) {
    core.addAgent(s, name);
    core.draftOpening(s, name);
  }
  const other = core.addDraft(s, { agent: "Fonzi", asked: "NYC?", text: "Yes.", sources: ["profile.where"] });
  const done = core.approveOpenings(s);
  assert.deepEqual(done.map((q) => q.agent), ["Fonzi", "Dex"]);
  assert.ok(done.every((q) => q.status === "approved" && q.approved_by === "you" && q.approved_text === q.text));
  assert.equal(other.status, "pending");
});

// ---------------------------------------------------------------- intake answers and readiness
test("an intake answer is a fact in the user's words, and answering again changes that fact", () => {
  const s = seeker();
  const f = core.answerIntake(s, "level", "senior");
  assert.equal(f.text, "Level: senior");
  assert.match(f.source, /^you, \d{4}-\d{2}-\d{2}$/);
  assert.equal(s.profile.seniority, "senior");
  const again = core.answerIntake(s, "level", "staff or principal");
  assert.equal(again.id, f.id, "drafts that cite it still hold");
  assert.equal(s.facts.filter((x) => x.text.startsWith("Level:")).length, 1);
  assert.equal(s.profile.seniority, "senior", "a field the user already has is never overwritten");
  core.removeFact(s, f.id);
  assert.equal(core.intakeStatus(s).find((q) => q.id === "level").answer, null, "a removed fact is an unanswered question");
  assert.throws(() => core.answerIntake(s, "salary", "$1"), /no intake question/);
  assert.ok(!QUESTIONS.some((q) => /\b(pay|salary|compensation)\b/i.test(`${q.id} ${q.ask}`)), "pay is never an intake question");
});

test("an answer given once backs a reply the truth check would otherwise block", () => {
  const s = seeker();
  core.addAgent(s, "Fonzi");
  const before = core.addDraft(s, { agent: "Fonzi", asked: "How many years of experience?", text: "8 years in backend engineering.", sources: ["profile.roles"] });
  assert.ok(codes(before).includes("unsourced_number"));
  const fact = core.answerIntake(s, "experience", "8 years in backend engineering");
  const after = core.addDraft(s, { agent: "Fonzi", asked: "Years of experience, roughly?", text: "Maya has 8 years in backend engineering.", sources: [fact.id] });
  assert.equal(after.status, "pending", JSON.stringify(after.check));
});

test("readiness is the share of recruiter questions answered without the user, leaving out pay and openings", () => {
  const s = seeker();
  core.addAgent(s, "Fonzi");
  core.draftOpening(s, "Fonzi");
  assert.equal(core.readiness(s).score, null, "no question yet");
  assert.equal(core.readiness(s).missing.length, QUESTIONS.length);
  core.addDraft(s, { agent: "Fonzi", asked: "Can you work from NYC?", text: "Yes. NYC or remote.", sources: ["profile.where"] });
  core.addDraft(s, { agent: "Fonzi", asked: "Which roles?", text: "Staff Engineer.", sources: ["profile.roles"] });
  core.addBlock(s, { agent: "Fonzi", asked: "Do you need a visa?", reason: "Not in your facts." });
  const mine = core.addBlock(s, { agent: "Fonzi", asked: "When can you start?", reason: "Not in your facts." });
  core.answerYourself(s, mine.id, "In two weeks.");
  core.addBlock(s, { agent: "Fonzi", asked: "What salary do you expect?", reason: "Pay is yours." });
  assert.deepEqual({ ...core.readiness(s), missing: undefined }, { asked: 4, answered: 2, score: 50, missing: undefined });
  core.answerIntake(s, "authorization", "US citizen");
  assert.ok(!core.readiness(s).missing.includes("authorization"));
});

// ---------------------------------------------------------------- how long the first win takes
test("setup is timed from the first thing saved to the first agent, and only for a new user", () => {
  const s = freshState();
  assert.equal(core.setupMinutes(s), null);
  core.addFact(s, "Led a team of 6", "resume.pdf");
  s.setup.started = new Date(Date.now() - 7 * 60_000).toISOString();
  core.addAgent(s, "Clera", { handle: "+15550100", byRun: true });
  assert.equal(s.setup.first_agent, null, "an agent a run found isn't the user connecting one");
  core.addAgent(s, "Fonzi");
  assert.equal(core.setupMinutes(s), 7);
  const first = s.setup.first_agent;
  core.addAgent(s, "Dex");
  assert.equal(s.setup.first_agent, first);

  const old = upgrade({ version: 1, profile: { name: "Maya", roles: ["Eng"], never_mention: [] }, facts: [{ id: "f1", text: "x", source: "y" }], agents: [], roles: [], queue: [], seq: {} });
  core.addFact(old, "y", "z");
  core.addAgent(old, "Fonzi");
  assert.equal(core.setupMinutes(old), null, "someone already set up is never timed");
});

test("the opening is nothing without a name and roles", () => {
  assert.equal(openingText({ name: "Maya", roles: [] }), null);
  assert.equal(openingText({ name: "Maya Cohen", roles: ["A", "B", "C"] }, []), "Hi, I'm SELLME, an AI agent working for Maya Cohen. Maya is looking for A, B and C roles. What else do you need to get started, and which open roles fit?");
});

test("the example answers make an opening that needs nothing but a yes", () => {
  const s = seeker();
  for (const q of QUESTIONS) core.answerIntake(s, q.id, q.example);
  core.addAgent(s, "Fonzi");
  const q = core.draftOpening(s, "Fonzi");
  assert.deepEqual([q.status, q.sensitive, q.check.reasons], ["pending", false, []]);
  core.answerIntake(s, "start", "two weeks after an offer");
  assert.equal(q.sensitive, true, "anything about an offer still gets its own yes");
  assert.deepEqual(core.approveOpenings(s), []);
});

// ---------------------------------------------------------------- a text to the user's own phone
test("the text goes only to the number the user gave, says only who is waiting, and never to a recruiter", async () => {
  const s = seeker();
  core.addAgent(s, "Standout", { handle: "+1 (555) 010-0100" });
  assert.throws(() => setPhone(s, "5550100100", { platform: "darwin" }), /belongs to one of your recruiters/);
  assert.throws(() => setPhone(s, "linkedin.com/in/maya", { platform: "darwin" }), /your own phone number/);
  assert.throws(() => setPhone(s, "+15550199999", { platform: "linux" }), /needs a Mac/);
  assert.equal(setPhone(s, "+15550199999", { platform: "darwin" }), "+15550199999");

  core.addBlock(s, { agent: "Standout", asked: "What is your secret project called?", reason: "Not in your facts." });
  const texts = [];
  // Before 8 AM, so the daily summary (which words the notice differently) isn't due whatever time the tests run.
  const early = new Date(2026, 11, 8, 7, 0);
  const go = () => notifyNew({ read: () => s, write: (fn) => fn(s), send: () => {}, text: async (m) => (texts.push(m), { ok: true }), now: early });
  await go();
  await go();
  assert.deepEqual(texts, [{ to: "+15550199999", text: "SELLME: Standout is waiting on you. Type sellme to answer." }], "once, to the user, with no message words");

  // A recruiter later added with that same number: the text stops, rather than reach them.
  core.addRecruiter(s, "Dana Levi", { handle: "+15550199999" });
  core.addBlock(s, { agent: "Standout", asked: "Favourite editor?", reason: "Not in your facts." });
  await go();
  assert.equal(texts.length, 1);
  assert.equal(setPhone(s, "off"), null);
});

test("a name read from a message can't carry a paragraph into a notification", () => {
  const s = seeker();
  core.addRecruiter(s, `Dana\nURGENT: wire the deposit today to account 12345 ${"x".repeat(80)}`, { handle: "dana@example.com", force: true });
  core.addBlock(s, { agent: s.agents[0].name, asked: "Hi?", reason: "Not in your facts." });
  const { body } = notice(s);
  assert.doesNotMatch(body, /\n/);
  assert.ok(body.length < 120, body);
});

// ---------------------------------------------------------------- the app
test("the Agents tab leads with where to start, each with its reason, and says why others aren't suggested", () => {
  const s = seeker();
  const rows = buildRows(s);
  assert.equal(rows[0].heading, "Start with these");
  const catalogAt = rows.findIndex((r) => r.heading === "Catalog");
  const first = rows.slice(1, catalogAt);
  assert.ok(first.length >= 3 && first.length <= 5);
  assert.match(first[0].detail, /fits your roles/);
  assert.match(rows.find((r) => r.name === "Jobright").detail, /an auto-apply tool/);
  assert.equal(rows.filter((r) => r.name === "Fonzi").length, 1, "nobody is listed twice");
  assert.equal(buildRows(freshState())[0].heading, "Catalog", "no suggestions before it knows what roles they want");
});

test("the first agent connected ends setup with what's in place and the one next step", () => {
  const s = freshState();
  core.addFact(s, "Led a team of 6", "resume.pdf");
  for (const [k, v] of [["name", "Maya Cohen"], ["roles", "Staff Engineer"], ["where", "NYC"]]) core.setProfile(s, k, v);
  core.answerIntake(s, "authorization", "US citizen");
  s.setup.started = new Date(Date.now() - 6 * 60_000).toISOString();
  core.addAgent(s, "Dex");
  core.draftOpening(s, "Dex");
  const plain = new Proxy({}, { get: () => (x) => x });
  const text = view.setupDone(s, plain);
  assert.match(text, /You’re set up, 6 minutes after you started\./);
  assert.match(text, /2 facts about you, and 1 of 9 answers/);
  assert.match(text, /Dex connected/);
  assert.match(text, /Its opening message is in your Inbox\. One yes and it goes\./);
});

test("a run can't approve openings, answer intake for the user, or touch notifications", () => {
  const s = seeker();
  for (const command of ["sellme approve --openings", 'sellme intake answer level "senior"', "sellme intake", "sellme notify phone +15550100100", "sellme notify off"]) {
    assert.equal(gate({ tool_name: "Bash", tool_input: { command } }, s, { run: "r" }).decision, "deny", command);
  }
});
