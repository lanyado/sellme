import "./home.js";
// Opens the real app in a terminal and uses it, so what only shows up on a real screen breaks here, not for the user.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_PTY, openApp, pause } from "./app-driver.js";

test("the app opens and every tab draws without crashing", { skip: NO_PTY }, async () => {
  const app = openApp();
  await app.until("[Inbox]");
  for (const tab of ["Pipeline", "Chat", "Agents", "Schedule"]) {
    app.type("\x1b[C"); // → to the next tab.
    await app.until(`[${tab}]`);
  }
  await app.close();
  assert.doesNotMatch(app.out, /Error|at file:\/\//, app.out.slice(-1500));
  for (const tab of ["Inbox", "Pipeline", "Chat", "Agents", "Schedule"]) assert.ok(app.out.includes(`[${tab}]`), `${tab} tab drew:\n${app.out.slice(-1500)}`);
});

test("pasting several lines into Chat keeps them all in the message, and only enter sends it", { skip: NO_PTY }, async () => {
  const app = openApp();
  await app.until("[Inbox]");
  app.type("\x1b[C");
  await app.until("[Pipeline]");
  app.type("\x1b[C");
  await app.until("[Chat]");
  await app.until("You:");
  app.type("\x1b[200~first line\rsecond line\rthird\x1b[201~"); // How a terminal sends a paste once the app asks it to mark them.
  await app.until("third");
  await pause(500);
  const before = app.saved().chat ?? [];
  assert.equal(before.length, 0, "the paste didn't send anything");
  assert.match(app.out, /first line ⏎ second line ⏎ third/, "every pasted line is in the input");
  app.type("\r");
  await app.until("No AI tool"); // No claude here, so SELLME can't answer, but the message is in the chat.
  const sent = app.saved().chat ?? [];
  await app.close();
  assert.equal(sent[0]?.text, "first line\nsecond line\nthird", app.out.slice(-1500));
});

test("/remember saves what follows as a fact, even with no AI tool to answer", { skip: NO_PTY }, async () => {
  const app = openApp();
  await app.until("[Inbox]");
  app.type("\x1b[C");
  await app.until("[Pipeline]");
  app.type("\x1b[C");
  await app.until("You:");
  app.type("/remember\r");
  await app.until("Type what to remember after it");
  app.type("/remember My email is now maya@example.com\r");
  await app.until("Saved as a fact");
  const facts = app.saved().facts.map((f) => f.text);
  await app.close();
  assert.ok(facts.includes("My email is now maya@example.com"), `${facts}\n${app.out.slice(-1500)}`);
});

test("setup isn't a dead end when nothing here can read the resume: you type your facts instead", { skip: NO_PTY }, async () => {
  const app = openApp((s) => {
    s.facts = [];
    s.profile = { name: null, roles: [], floor: null, where: null, never_mention: [] };
  });
  await app.until("Your resume.");
  app.type("facts\r");
  await app.until("Fact 1");
  app.type("\r"); // Nothing typed yet, so there's nothing to go on with.
  await app.until("at least one");
  app.type("Led a team of 6 at Acme\r");
  await app.until("Fact 2");
  app.type("8 years of Go\r");
  await app.until("Fact 3");
  app.type("\r");
  await app.until("Your name");
  const { facts } = app.saved();
  await app.close();
  assert.deepEqual(facts.map((f) => [f.text, f.source]), [["Led a team of 6 at Acme", "you, in setup"], ["8 years of Go", "you, in setup"]], app.out.slice(-1500));
  assert.doesNotMatch(app.out, /2 facts from your resume/, "they didn't come from a resume");
});

test("a resume that can't be read says how to carry on without it", { skip: NO_PTY }, async () => {
  const app = openApp((s) => (s.facts = []));
  await app.until("Your resume.");
  app.type("/nowhere/resume.pdf\r");
  await app.until("No AI tool here to read it");
  const shown = app.out.slice(app.out.indexOf("No AI tool here to read it"));
  await app.close();
  assert.match(shown, /type facts/i, shown.slice(-1500));
});
