import "./home.js";
// The demo, the weekly review, the offer brief, and the half of the shared scoreboard that needs no service.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { canRun, gate, sendOutbox } from "../lib/agent.js";
import { roleActions } from "../lib/app.js";
import { coachText, review } from "../lib/coach.js";
import { runStep } from "../lib/connect.js";
import * as core from "../lib/core.js";
import { demoHome, endDemo, seed, startDemo } from "../lib/demo.js";
import { dailySummary } from "../lib/notify.js";
import { offerBrief, offerLines, offerText, parseBase } from "../lib/offer.js";
import { prepPrompt } from "../lib/prep.js";
import { setSchedule } from "../lib/schedule.js";
import { MIN_PEOPLE, aggregate, boardMarkdown, sharePayload, validShare } from "../lib/scoreboard.js";
import { sendImessage } from "../lib/send.js";
import { freshState, load } from "../lib/store.js";
import { main } from "../lib/cli.js";

const DAY = 24 * 60 * 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const plain = new Proxy({}, { get: () => (x) => x });

function seeker() {
  const s = freshState();
  core.setProfile(s, "name", "Maya Cohen");
  core.setProfile(s, "roles", "Staff Engineer");
  core.setProfile(s, "floor", "$180K");
  core.addFact(s, "Led a team of 6 engineers at Acme", "resume.pdf");
  core.addAgent(s, "Fonzi");
  return s;
}

/** Runs `fn` with SELLME pointed at a throwaway folder, then puts the environment back. */
async function inHome(env, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sellme-coach-"));
  const before = { SELLME_HOME: process.env.SELLME_HOME, SELLME_DEMO: process.env.SELLME_DEMO, HOME: process.env.HOME };
  Object.assign(process.env, { SELLME_HOME: dir, ...env });
  try {
    return await fn(dir);
  } finally {
    for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function output(argv) {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    await main(argv);
  } finally {
    console.log = log;
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- demo
test("the demo's sample search shows every kind of thing the app handles", () => {
  const s = seed(freshState());
  const results = s.queue.map((q) => q.check?.reasons?.[0]?.code ?? q.status);
  assert.ok(s.queue.some((q) => q.status === "sent"), "something already sent");
  assert.ok(s.queue.some((q) => q.status === "pending" && q.check.result === "ok"), "a draft ready for a yes");
  assert.ok(results.includes("unsourced_number"), "the truth check stopping a number the resume doesn't back");
  assert.ok(results.includes("pay_or_offer"), "a pay question that waits for the user");
  assert.ok(results.includes("agent_block"), "a question only the user can answer");
  assert.equal(core.userAlerts(s).length, 1);
  assert.equal(core.dueDebriefs(s).length, 1, "a call that just ended");
  assert.ok(s.roles.some((r) => r.offer) && s.roles.some((r) => r.prep), "an offer and a saved brief");
  assert.ok(!s.agents.some((a) => /@(?!example\.com)/.test(a.handle ?? "")), "no address that could be real");
});

test("while the demo is on nothing is sent, run, scheduled or connected", async () => {
  await inHome({ SELLME_DEMO: "1" }, async () => {
    assert.equal(canRun(), false, "no check can start");
    assert.deepEqual(await sendImessage({ to: "+15550100", text: "hi" }), { ok: false, why: "This is the demo, so nothing is sent" });
    assert.throws(() => setSchedule("hourly"), /demo/);
    assert.equal((await runStep({ cmd: "definitely-not-a-program", args: [] })).ok, false);
    // Approving and sending still feels real: the draft moves to sent, and nothing left the machine.
    const { withState } = await import("../lib/store.js");
    const id = withState((s) => {
      seed(s);
      const ready = s.queue.find((q) => q.status === "pending" && q.check.result === "ok");
      core.approve(s, ready.id);
      return ready.id;
    });
    assert.deepEqual(await sendOutbox(id), { sent: true, to: "Standout" });
    assert.equal(load().queue.find((q) => q.id === id).status, "sent");
    const held = load().queue.find((q) => q.status === "blocked");
    assert.equal((await sendOutbox(held.id)).sent, false, "even in the demo, only an approved draft is sent");
  });
});

test("the demo lives in its own folder and never touches the real one", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "sellme-home-"));
  const real = path.join(fakeHome, ".sellme");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "state.json"), '{"mine":true}');
  const homedir = os.homedir;
  os.homedir = () => fakeHome;
  try {
    await inHome({}, async () => {
      const dir = startDemo();
      assert.equal(dir, path.join(fakeHome, ".sellme-demo"));
      assert.equal(dir, demoHome());
      assert.equal(process.env.SELLME_DEMO, "1");
      assert.equal(load().profile.name, "Maya Cohen");
      endDemo();
      assert.equal(fs.existsSync(dir), false, "gone when the demo ends");
      assert.equal(fs.readFileSync(path.join(real, "state.json"), "utf8"), '{"mine":true}', "the real data is as it was");
      // Pointed anywhere else, ending the demo deletes nothing.
      process.env.SELLME_HOME = real;
      endDemo();
      assert.ok(fs.existsSync(path.join(real, "state.json")));
    });
  } finally {
    os.homedir = homedir;
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("without a terminal the demo says where to run it and starts nothing", async () => {
  await inHome({}, async (dir) => {
    assert.match(await output(["demo"]), /sellme demo/);
    assert.equal(process.env.SELLME_DEMO, undefined);
    assert.equal(fs.existsSync(path.join(dir, "state.json")), false);
  });
});

// ---------------------------------------------------------------- weekly review
test("the weekly review names what the numbers say to change", () => {
  const s = seeker();
  core.addAgent(s, "Standout", { handle: "+15550100" });
  for (const company of ["A1 Corp", "Bravo Ltd", "Corvus", "Delta Works", "Echo Labs"]) core.addRole(s, { company, agent: "Fonzi", stage: "talking" });
  s.roles[0].updated = ago(20 * DAY);
  const old = core.addBlock(s, { agent: "Fonzi", asked: "Would you relocate?", reason: "Your facts don't say." });
  old.created = ago(3 * DAY);
  const r = review(s);
  const ids = r.findings.map((f) => f.id);
  assert.deepEqual(ids, ["waiting", "stale", "no-interviews", "few-agents", "intake", "schedule"]);
  assert.match(r.findings.find((f) => f.id === "stale").what, /A1 Corp/);
  assert.doesNotMatch(coachText(r, plain), /180/, "the floor is never part of it");
});

test("interviews without an offer point at practice, and a search in good shape gets no advice", () => {
  const s = seeker();
  core.addAgent(s, "Standout", { handle: "+15550100" });
  core.addAgent(s, "Jack & Jill");
  for (const company of ["A1 Corp", "Bravo Ltd", "Corvus"]) core.setRole(s, core.addRole(s, { company, agent: "Fonzi", stage: "talking" }).id, "interview");
  for (const q of ["authorization", "setup", "start", "type", "level", "experience", "companies"]) core.answerIntake(s, q, "yes");
  s.schedule = { every: "hourly" };
  assert.deepEqual(review(s).findings.map((f) => f.id), ["no-offers"]);
  core.setRole(s, s.roles[0].id, "offer");
  const calm = review(s);
  assert.deepEqual(calm.findings, []);
  assert.match(coachText(calm, plain), /Nothing stands out/);
});

test("Monday's daily summary says the weekly review is ready, and only on Monday", () => {
  const s = seeker();
  const monday = new Date(2026, 11, 7, 9, 0);
  const tuesday = new Date(2026, 11, 8, 9, 0);
  assert.match(dailySummary(s, monday).body, /weekly review is ready: sellme coach/);
  assert.equal(dailySummary(s, tuesday).body, null, "a quiet Tuesday still says nothing");
});

// ---------------------------------------------------------------- offer brief
test("an offer's base reads one way or not at all", () => {
  assert.deepEqual(parseBase("$195K"), { amount: 195000, currency: "USD", period: "year" });
  assert.deepEqual(parseBase("195,000"), { amount: 195000, currency: null, period: "year" });
  assert.deepEqual(parseBase("195k"), { amount: 195000, currency: null, period: "year" });
  for (const unclear of ["180-200K", "C$195K", "195", "a lot", ""]) assert.equal(parseBase(unclear), null, unclear);
});

test("the offer brief compares with the user's minimum without ever printing it", () => {
  const s = seeker();
  const role = core.addRole(s, { company: "Vandelay", agent: "Fonzi", stage: "interview" });
  core.addRole(s, { company: "Northwind", stage: "interview" });
  core.setOffer(s, role.id, { base: "$170K", bonus: "10% target", deadline: new Date(Date.now() + 2 * DAY).toISOString() });
  assert.equal(role.stage, "offer", "an offer on the table moves the role there");
  const low = offerBrief(s, role);
  assert.equal(low.against_minimum, "below");
  assert.deepEqual(low.unknown, ["equity", "start"]);
  assert.deepEqual(low.in_play, [{ company: "Northwind", stage: "interview" }]);
  assert.equal(low.days_left, 2);
  const text = offerText(low, plain);
  assert.match(text, /under the minimum you set/);
  assert.doesNotMatch(text + JSON.stringify(low), /180/, "the minimum itself is nowhere in it");
  core.setOffer(s, role.id, { base: "$180K" });
  assert.equal(offerBrief(s, role).against_minimum, "at");
  assert.equal(role.offer.bonus, "10% target", "changing one term keeps the others");
  core.setOffer(s, role.id, { base: "€200K" });
  assert.equal(offerBrief(s, role).against_minimum, null, "another currency isn't compared");
  assert.throws(() => core.setOffer(s, role.id, { base: "plenty" }), /can’t read that base/);
  assert.throws(() => core.setOffer(s, role.id, {}), /at least the base/);
  assert.equal(offerBrief(s, s.roles[1]), null);
});

test("the prep prompt gets the company's terms and never the user's minimum", () => {
  const s = seeker();
  const role = core.addRole(s, { company: "Vandelay", stage: "offer" });
  assert.doesNotMatch(prepPrompt(s, role), /offer they made/);
  core.setOffer(s, role.id, { base: "$195K", equity: "0.15%" });
  const prompt = prepPrompt(s, role);
  assert.match(prompt, /Base: USD 195,000/);
  assert.match(prompt, /never suggest a figure/);
  assert.doesNotMatch(prompt, /180/);
  assert.equal(offerLines({}).length, 0);
});

test("only the user can type in an offer, and the app offers it from the interview stage on", () => {
  const s = seeker();
  for (const command of ['sellme offer r1 --base "$500K"', "sellme offer r1", "sellme coach", "sellme demo"]) assert.equal(gate({ tool_name: "Bash", tool_input: { command } }, s, { run: "r" }).decision, "deny", command);
  const keys = (stage, offer) => roleActions({ stage, offer }).map((a) => a.key);
  assert.ok(keys("interview").includes("o") && keys("offer", { base: {} }).includes("o"));
  assert.ok(!keys("talking").includes("o") && !keys("rejected").includes("o"));
});

test("sellme offer saves the terms, shows the brief, and logs no figure", async () => {
  await inHome({}, async (dir) => {
    await output(["profile", "set", "floor", "$180K"]);
    await output(["role", "add", "--company", "Vandelay", "--stage", "interview"]);
    assert.match(await output(["offer"]), /No offer yet/);
    const shown = await output(["offer", "r1", "--base", "$195K", "--equity", "0.15% over 4 years"]);
    assert.match(shown, /USD 195,000/);
    assert.match(shown, /above the minimum you set/);
    assert.match(await output(["offer"]), /r1 {2}Vandelay/);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "log.jsonl"), "utf8"), /195/);
    await assert.rejects(output(["offer", "r9"]), /no role r9/);
  });
});

// ---------------------------------------------------------------- scoreboard
test("what a user would share is counts for known agents and nothing that points at them", () => {
  const s = seed(freshState());
  const share = sharePayload(s);
  assert.deepEqual(Object.keys(share), ["v", "agents"]);
  assert.deepEqual(share.agents.map((a) => a.agent).sort(), ["Fonzi", "Jack & Jill", "Standout"]);
  const wire = JSON.stringify(share);
  for (const secret of ["Maya", "Dana", "Levi", "Northwind", "Vandelay", "180", "195", "example.com", "5550100", "r1", "q1", "202"]) assert.ok(!wire.includes(secret), secret);
  assert.ok(validShare(share));
  assert.ok(validShare(JSON.parse(wire)));
});

test("a share with anything extra, unknown or impossible is dropped whole", () => {
  const row = { agent: "Fonzi", matches: 2, talking: 1, interviews: 1, offers: 0, sent: 3, replies: 2, usually_hours: 5 };
  assert.ok(validShare({ v: 1, agents: [row] }));
  for (const bad of [
    { v: 1, agents: [row], name: "Maya" },
    { v: 1, agents: [{ ...row, company: "Northwind" }] },
    { v: 1, agents: [{ ...row, agent: "Dana Levi" }] },
    { v: 1, agents: [{ ...row, agent: "fonzi" }] },
    { v: 1, agents: [{ ...row, interviews: 9 }] },
    { v: 1, agents: [{ ...row, matches: 100000 }] },
    { v: 1, agents: [row, row] },
    { v: 2, agents: [row] },
    null,
  ]) assert.equal(validShare(bad), false, JSON.stringify(bad));
});

test("the board shows an agent only once enough people have reported on it", () => {
  const share = (agent, interviews) => ({ v: 1, agents: [{ agent, matches: 4, talking: 2, interviews, offers: 0, sent: 4, replies: 2, usually_hours: null }] });
  const shares = [...Array.from({ length: MIN_PEOPLE }, () => share("Fonzi", 1)), ...Array.from({ length: MIN_PEOPLE }, () => share("Standout", 2)), ...Array.from({ length: MIN_PEOPLE - 1 }, () => share("Jack & Jill", 4)), { v: 1, agents: [], name: "junk" }];
  const board = aggregate(shares);
  assert.equal(board.people, 3 * MIN_PEOPLE - 1);
  assert.deepEqual(board.rows.map((r) => r.agent), ["Standout", "Fonzi"], "best interview rate first");
  assert.equal(board.hidden, 1, "one person short, so it stays off the board");
  assert.equal(board.rows[0].interview_rate, 0.5);
  const md = boardMarkdown(board);
  assert.match(md, /\| Standout \| 5 \| 20 \| 10 \| 0 \| 50% \| 50% \|/);
  assert.doesNotMatch(md, /Jack/);
});

test("sellme score --share prints the counts and says nothing was sent", async () => {
  await inHome({}, async () => {
    const { withState } = await import("../lib/store.js");
    withState((s) => seed(s));
    const shown = await output(["score", "--share"]);
    assert.match(shown, /"agent": "Fonzi"/);
    assert.match(shown, /Nothing was sent/);
    assert.doesNotMatch(shown, /Maya|Northwind|Dana/);
  });
});
