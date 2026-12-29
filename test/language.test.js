import "./home.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { gate } from "../lib/agent.js";
import * as core from "../lib/core.js";
import { readsAsEnglish } from "../lib/language.js";
import { replyRules, rewritePrompt, suggestPrompt } from "../lib/rewrite.js";
import { freshState } from "../lib/store.js";

function state() {
  const s = freshState();
  s.profile = { ...s.profile, name: "Maya", roles: ["Staff Engineer"], where: "NYC or remote" };
  s.profile.location.timezone = "Europe/Berlin";
  core.addAgent(s, "Fonzi");
  core.setAutopilot(s, true);
  return s;
}
const codes = (q) => q.check.reasons.map((r) => r.code);

test("English reads as English, names and short questions included", () => {
  for (const t of ["Yes, NYC or remote.", "Thanks!", "", "NYC?", "Hi José, thanks for reaching out.", "Happy to chat Tuesday, March 5 at 10:00 GMT+1.", "Where are you based?"]) {
    assert.equal(readsAsEnglish(t), true, t);
  }
});

test("other languages don't, however short", () => {
  for (const t of [
    "Ja, Dienstag passt.",
    "Dienstag passt",
    "Passt mir gut, perfekt.", // no word from either list, and too long to wave through
    "Können Sie Dienstag um 14 Uhr?",
    "Oui, mardi à 10h me convient.",
    "Sí, el martes a las 10 me va bien.",
    "Sim, amanhã está ótimo.",
    "Va bene giovedì.",
    "כן, יום שלישי מתאים",
    "Да, во вторник удобно",
    "火曜日で大丈夫です",
  ]) {
    assert.equal(readsAsEnglish(t), false, t);
  }
});

test("autopilot sends only when both their message and the reply are English", () => {
  const s = state();
  const ok = core.addDraft(s, { agent: "Fonzi", asked: "Are you open to NYC?", text: "Yes, NYC or remote.", sources: ["profile.where"] });
  assert.equal(ok.status, "approved", "the English baseline still goes");
  // A time asked in German that the English checks can't see: a plain yes would agree to it.
  const theirs = core.addDraft(s, { agent: "Fonzi", asked: "Können Sie Dienstag um 14 Uhr?", text: "Yes, that works for Maya.", sources: ["profile.name"] });
  assert.equal(theirs.status, "pending");
  assert.ok(codes(theirs).includes("language"));
  const ours = core.addDraft(s, { agent: "Fonzi", asked: "Where can you work?", text: "Ja, New York oder remote.", sources: ["profile.where"], language: "de" });
  assert.equal(ours.status, "pending");
  assert.ok(codes(ours).includes("language"));
  assert.deepEqual(core.outbox(s).map((q) => q.id), [ok.id]);
});

test("a draft records its language", () => {
  const s = state();
  assert.equal(core.addDraft(s, { agent: "Fonzi", asked: "NYC?", text: "Yes, NYC or remote.", sources: ["profile.where"] }).language, "en");
  assert.equal(core.addDraft(s, { agent: "Fonzi", asked: "NYC?", text: "Ja, New York.", sources: ["profile.where"], language: "de" }).language, "de");
  assert.equal(core.addDraft(s, { agent: "Fonzi", asked: "NYC?", text: "Oui, New York.", sources: ["profile.where"] }).language, null);
  assert.throws(() => core.addDraft(s, { agent: "Fonzi", text: "Hi", language: "German!" }), /language code/);
});

test("the user sets their languages and time zone; a run can't", () => {
  const s = state();
  core.setProfile(s, "languages", "de, EN, de");
  assert.deepEqual(s.profile.languages, ["de", "en"]);
  core.setProfile(s, "timezone", "America/New_York");
  assert.equal(s.profile.location.timezone, "America/New_York");
  assert.throws(() => core.setProfile(s, "languages", "english"), /language code/);
  assert.throws(() => core.setProfile(s, "timezone", "Mars/Base"), /time zone/);
  for (const command of ["sellme profile set timezone UTC", "sellme profile set languages de"]) {
    assert.equal(gate({ tool_name: "Bash", tool_input: { command } }, s, { run: "r" }).decision, "deny", command);
  }
});

test("the AI is told which language to write in and how to write a time", () => {
  const s = state();
  const [lang, time] = replyRules(s);
  assert.match(lang, /write in English/);
  assert.match(time, /Europe\/Berlin/);
  assert.match(time, /GMT\+\d/);
  assert.match(time, /never 3\/5/);
  core.setProfile(s, "languages", "de,en");
  assert.match(replyRules(s)[0], /one the user speaks \(de, en\); otherwise in de/);
  s.profile.location.timezone = null;
  assert.match(replyRules(s)[1], /isn't set, so don't name a day or time/);
  const q = { id: "q1", agent: "Fonzi", asked: "When?", text: "Soon.", check: { reasons: [] } };
  for (const prompt of [suggestPrompt(s, q), rewritePrompt(s, q)]) {
    assert.match(prompt, /- Language:/);
    assert.match(prompt, /- Times:/);
  }
});
