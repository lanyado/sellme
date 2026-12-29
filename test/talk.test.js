import "./home.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as core from "../lib/core.js";
import { TABS, footerLine } from "../lib/app.js";
import { clearChat, needsLookup, onRecord, parseTalk, saveChat, talkPrompt, talkTurn } from "../lib/talk.js";
import { freshState } from "../lib/store.js";

function search() {
  const s = { ...freshState(), autopilot: false };
  s.profile = { name: "Maya", roles: ["FDE"], where: "NYC", floor: "$987K", never_mention: [] };
  core.addFact(s, "Led a team of 6", "resume");
  core.addAgent(s, "Dex", { channel: "mcp" });
  const r = core.addRole(s, { company: "Northwind", title: "FDE", stage: "interview", nextCall: "2030-01-07T15:00:00Z" });
  core.addRole(s, { company: "Quietco" });
  core.addRole(s, { company: "Gone", stage: "rejected" });
  s.notes.push({ id: "n1", agent: "Dex", text: "Northwind moved you to the panel", ts: "2026-11-08T10:00:00Z" });
  s.notes.push({ id: "n2", agent: "Dex", text: "The base tops out at your $987K floor", ts: "2026-11-08T11:00:00Z" });
  return { s, r };
}

test("the chat is given what's on record for the name asked about, and only the shape of the rest", () => {
  const { s } = search();
  core.addDraft(s, { agent: "Dex", asked: "Team?", text: "Maya led a team of 6.", sources: ["f1"] });
  const prompt = talkPrompt(s, [{ who: "you", text: "what is the status with Northwind?" }]);
  assert.match(prompt, /f1: Led a team of 6/);
  assert.match(prompt, /On record[^]*- Northwind, FDE: interview, next call/);
  assert.match(prompt, /moved you to the panel/, "that company's notes are on record");
  assert.match(prompt, /1 interviews, 0 talking, 1 new matches, 1 closed/);
  assert.match(prompt, /1 drafts waiting/);
  assert.doesNotMatch(prompt, /Quietco/, "no list of other roles to recite");
  assert.doesNotMatch(prompt, /987K/);
  assert.match(prompt, /Never list their other processes/);
  assert.match(prompt, /Never guess a status/);
  assert.match(prompt, /it goes to their Inbox as its own draft[\s\S]*Nothing else is sent from here/);
  assert.doesNotMatch(prompt, /Look it up before you answer/, "the plain tool isn't told to search");
  const looked = talkPrompt(s, [{ who: "you", text: "what is the status with HP?" }], { research: true });
  assert.match(looked, /nothing found under that name/, "no HP on record says so, instead of letting it guess");
  assert.match(looked, /Hewlett Packard/);
  assert.match(looked, /Not being in the pipeline isn't an answer/);
  assert.match(looked, /Never send, post, book or change anything/);
});

test("names are found whole and short ones too, and filler words match nothing", () => {
  const { s } = search();
  core.addRole(s, { company: "HP Inc", stage: "interview" });
  core.addRole(s, { company: "Status Quo Labs", stage: "talking" });
  s.notes.push({ id: "n9", agent: "Email", text: "HP booked your panel for Thursday", ts: "2026-11-08T12:00:00Z" });
  s.notes.push({ id: "n8", agent: "Email", text: "Chp reached out", ts: "2026-11-08T12:00:00Z" });
  const lines = onRecord(s, "what is the status with HP?");
  assert.ok(lines.some((l) => /HP Inc: interview/.test(l)));
  assert.ok(lines.some((l) => /HP booked your panel/.test(l)));
  assert.ok(!lines.some((l) => /Status Quo|Chp/.test(l)), "'status' is filler, and HP isn't inside another word");
  assert.deepEqual(onRecord(s, "what should I do today?"), []);
});

test("an answer comes back with what to remember, and the chat is kept for next time", async () => {
  const { s } = search();
  const out = await talkTurn(s, [{ who: "you", text: "What now? I like remote Fridays" }], { tool: { id: "claude" }, run: async () => '{"say": "Prep for Northwind.\\\\nThen nudge Dex.", "remember": ["Prefers remote Fridays"]}' });
  assert.deepEqual(out, { say: "Prep for Northwind.\nThen nudge Dex.", copy: null, remember: ["Prefers remote Fridays"], drafts: [] });
  assert.match(parseTalk("nope").refused, /form I could read/);
  const asked = parseTalk('{"say": "Done, it\'s in Drafts.", "drafts": [{"to": "Dex", "text": "Thanks for today. I really enjoyed it.", "kind": "thanks", "company": "Northwind"}, {"to": "Nobody Known", "text": "Hi"}]}', s);
  assert.deepEqual(asked.drafts, [{ to: "Dex", text: "Thanks for today. I really enjoyed it.", sources: [], kind: "thanks", company: "Northwind" }], "a message the user asked for, to their own contacts only");
  assert.match((await talkTurn(s, [], { tool: null })).failed, /No AI tool/);
  const history = Array.from({ length: 50 }, (_, i) => ({ who: i % 2 ? "sellme" : "you", text: `m${i}` }));
  saveChat(s, [...history, { who: "sellme", text: "Stopped.", note: true }]);
  assert.equal(s.chat.length, 40);
  assert.equal(s.chat.at(-1).text, "m49", "notes to the user aren't kept");
});

test("/copy gets just the answer to paste, not SELLME's lead-in, and it's still there next time", () => {
  const { s } = search();
  const answer = "An agentic supplier communication system for global manufacturers handling billions in POs. An eval loop took accuracy from 60% to 98%.";
  const reply = parseTalk(JSON.stringify({ say: `Here's a 136-character answer:\n${answer}`, copy: answer }), s);
  assert.equal(reply.copy, answer);
  assert.match(talkPrompt(s, []), /"copy": "the exact text to paste, or null"/);
  const prompt = talkPrompt(s, []);
  assert.doesNotMatch(prompt, /sent or changed from here/, "what they tell it is saved, so it never says it can't change things");
  assert.match(prompt, /every draft uses it from then on/);
  assert.match(prompt, /starts with \/remember/);
  assert.equal(parseTalk('{"say": "Northwind is next."}', s).copy, null, "a plain answer has nothing set apart, so /copy takes all of it");
  assert.equal(parseTalk('{"say": "Hi", "copy": "  "}', s).copy, null);
  saveChat(s, [{ who: "you", text: "What are you proud of?" }, { who: "sellme", text: reply.say, copy: reply.copy }]);
  assert.equal(s.chat.at(-1).copy, answer);
  assert.equal("copy" in s.chat[0], false);
});

test("the tabs go Inbox, Pipeline, Chat, Agents, Schedule", () => {
  assert.deepEqual(TABS, ["Inbox", "Pipeline", "Chat", "Agents", "Schedule"]);
  assert.ok(footerLine("Inbox", 100).length < 100);
});

test("what's on record answers at once, and a real look-up happens only when nothing is on record or the user asks", () => {
  const { s } = search();
  assert.equal(needsLookup(s, "what is the status with Northwind?"), false);
  assert.equal(needsLookup(s, "what is the status with HP?"), true, "nothing on record");
  assert.equal(needsLookup(s, "look deeper at Northwind"), true);
  assert.equal(needsLookup(s, "did Northwind email me?"), true);
  assert.equal(needsLookup(s, "how does autopilot work?"), false, "a question about SELLME itself needs no search");
  assert.match(talkPrompt(s, [{ who: "you", text: "what does check: another agent mean?" }]), /only you know.*question only they can answer[\s\S]*Their settings now: checks/);
  assert.match(talkPrompt(s, [{ who: "you", text: "status with Northwind?" }]), /say "look deeper"/);
  assert.doesNotMatch(talkPrompt(s, [{ who: "you", text: "status with Northwind?" }], { research: true }), /say "look deeper"/);
  const looked = talkPrompt(s, [{ who: "you", text: "status with HP?" }], { research: true });
  assert.match(looked, /search every source at once, in parallel/);
  assert.match(looked, /Never open a browser/);
});

test("a look-up is quick and quiet: a fast model, only read tools, no Chrome, and a time limit", async () => {
  const { LOOKUP, LOOKUP_TIMEOUT_MS, agentArgs, researchTalk, researchPrep } = await import("../lib/agent.js");
  const { s } = search();
  let seen;
  await researchTalk(s, [{ who: "you", text: "status with HP?" }], { runner: async (_, opts) => ((seen = opts), { ok: true, output: '{"say":"HP said no."}' }) });
  assert.equal(seen.fast, LOOKUP);
  assert.equal(seen.timeout, LOOKUP_TIMEOUT_MS);
  assert.ok(seen.timeout <= 2 * 60_000);
  const mcp = LOOKUP.tools.filter((t) => t.startsWith("mcp__"));
  assert.ok(mcp.length >= 10);
  for (const tool of LOOKUP.tools) {
    const name = tool.split("__").at(-1);
    assert.doesNotMatch(tool, /send|reply|create|update|delete|draft|label|trash|forward|chrome/i, `${tool} only reads`);
    assert.match(name, /^(tool_|[a-z]+-)?(get|list|search|fuzzy|fetch|Web)/i, `${name} is a read`);
  }
  const args = agentArgs("x", { settings: "s.json", persona: "p.md", fast: LOOKUP });
  assert.deepEqual([args[args.indexOf("--model") + 1], args[args.indexOf("--tools") + 1]], ["sonnet", "WebSearch,WebFetch"]);
  assert.ok(!args.includes("--chrome"), "a look-up never starts the browser");
  assert.ok(args[args.indexOf("--allowedTools") + 1].includes("mcp__claude_ai_Gmail__search_threads"), "Gmail can be searched");
  let prepSeen;
  await researchPrep(s, s.roles[0], [], { runner: async (_, opts) => ((prepSeen = opts), { ok: true, output: '{"say":"Brief"}' }) });
  assert.equal(prepSeen.chrome, false, "prep's look-ups don't open the browser either");
});

test("/clear archives the conversation for the memory, empties the chat, and the floor stays out", async () => {
  const { documents } = await import("../lib/memory.js");
  const s = freshState();
  s.profile = { name: "Maya", roles: ["engineer"], where: "NYC", floor: "$987K base", never_mention: [] };
  clearChat(s, [{ who: "you", text: "I prefer remote roles" }, { who: "sellme", text: "Noted.", note: true }, { who: "sellme", text: "Remote it is." }]);
  assert.deepEqual(s.chat, []);
  assert.equal(s.chat_archive[0].messages.length, 2); // notes aren't kept
  assert.match(documents(s).chats[0].content, /User: I prefer remote roles SELLME: Remote it is\./);
  clearChat(s, []); // an empty chat archives nothing
  assert.equal(s.chat_archive.length, 1);
  clearChat(s, [{ who: "you", text: "my floor is 987K" }]);
  assert.equal(documents(s).chats.length, 1);
});

test("typing / in Chat suggests its commands, narrowing as it's typed", async () => {
  const { CHAT_COMMANDS, readChat, slashMatches } = await import("../lib/app.js");
  const { palette } = await import("../lib/render.js");
  assert.deepEqual(slashMatches("/").map((x) => x.name), CHAT_COMMANDS.map((x) => x.name));
  assert.deepEqual(slashMatches("/c").map((x) => x.name), ["/clear", "/check", "/copy"]);
  assert.deepEqual(slashMatches("/CH").map((x) => x.name), ["/check"]);
  assert.deepEqual(slashMatches("/nope"), []);
  assert.equal(slashMatches("hi /clear"), null, "only at the start");
  assert.equal(slashMatches("/clear now"), null, "one word only");
  let screen = "";
  const typeFn = async (_, { paint, suggest }) => {
    paint(0, suggest("/ch"));
    return "/ch";
  };
  assert.equal(await readChat(["hello"], palette(null), { typeFn, drawFn: (s) => (screen = s), commands: CHAT_COMMANDS }), "/ch");
  assert.match(screen, /\/check +Check every agent now\ntab to complete/);
  assert.doesNotMatch(screen, /\/clear/);
});


test("the running check and the keys sit on the same bottom rows whatever is above them", async () => {
  const { pinBottom } = await import("../lib/app.js");
  const short = pinBottom(["tabs", "a"], ["live", "keys"], 20);
  const long = pinBottom(["tabs", "a", "b", "c", "d"], ["live", "keys"], 20);
  assert.equal(short.length, long.length);
  assert.deepEqual(short.slice(-2), ["live", "keys"]);
  assert.equal(pinBottom(["tabs"], ["keys"], 20).length, short.length);
});

test("while SELLME works, the talk scrolls and its working line stays at the bottom", async () => {
  const { workScreen } = await import("../lib/app.js");
  const lines = Array.from({ length: 80 }, (_, i) => `line ${i}`);
  const newest = workScreen({ lines, end: ["thinking"] }, 0);
  assert.match(newest.text, /line 79\n[\s\S]*thinking$/);
  const up = workScreen({ lines, end: ["thinking"] }, 10);
  assert.doesNotMatch(up.text, /line 79\n/);
  assert.match(up.text, /thinking$/, "the working line stays put");
  const top = workScreen({ lines, end: ["thinking"] }, 10_000);
  assert.match(top.text, /^\nline 0\n/, "it stops at the top");
  assert.ok(top.back < 80);
  assert.equal(workScreen({ lines, end: ["thinking"] }, -5).back, 0, "and at the newest line");
});
