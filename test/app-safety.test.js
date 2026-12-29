import "./home.js";
// What a yes covers, and what typing, a background check or Ctrl-C can do to the app, in a real terminal.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NO_PTY, openApp, pause } from "./app-driver.js";
import * as core from "../lib/core.js";

const EMAIL = "Hi Dana,\n\nYes. Maya built things.\n\nBest,\nMaya";
const withDraft = (text = "Yes. Maya built things.") => (s) => {
  core.addRecruiter(s, "Dana Levi", { handle: "dana@levi.example" });
  core.addDraft(s, { agent: "Dana Levi", asked: "Has she built things?", text, sources: ["f1"] });
};
const first = (app) => app.saved().queue[0];
const openCard = async (app) => {
  await app.until("Sell me!"); // It opens on the first draft.
};
/** The app, always closed at the end, or a failed test would leave it running. */
const open = (t, change) => {
  const app = openApp(change);
  t.after(app.close);
  return app;
};

describe("the app in a terminal", { skip: NO_PTY, concurrency: 3 }, () => {
  test("a yes covers only what the card showed", async (t) => {
    const app = open(t, withDraft());
    await openCard(app);
    app.elsewhere((s) => {
      s.agents[0].handle = "mallory@evil.example";
      s.queue[0].to = "mallory@evil.example";
    });
    const from = app.out.length;
    app.type("y");
    await app.until("Read it again", from);
    const after = first(app);
    assert.match(app.out.slice(from), /mallory@evil\.example/, "the card now shows the new address");
    assert.equal(after.status, "pending");
    assert.ok(!after.approved_text);
  });

  test("editing an email keeps all of it, and so does pasting one", async (t) => {
    const app = open(t, withDraft(EMAIL));
    await openCard(app);
    let from = app.out.length;
    app.type("e");
    await app.until("Edit:", from);
    assert.equal(first(app).text, EMAIL, "opening the edit changes nothing");
    from = app.out.length;
    app.type(" P.S. Hi\r");
    await app.until("Sell me!", from);
    assert.equal(first(app).text, `${EMAIL} P.S. Hi`);
    from = app.out.length;
    app.type("e");
    await app.until("Edit:", from);
    app.type("\x15\x1b[200~Hi Dana,\ryes\ry\ry\x1b[201~"); // Ctrl-U clears the line, then a paste full of enters and y's.
    await app.until("⏎ y ⏎ y", from);
    from = app.out.length;
    app.type("\r");
    await app.until("Sell me!", from);
    const after = first(app);
    assert.equal(after.text, "Hi Dana,\nyes\ny\ny");
    assert.equal(after.status, "pending", "nothing in a paste is a yes");
  });

  test("a draft handled elsewhere while its card is open doesn't close the app, and an edit isn't lost", async (t) => {
    const app = open(t, withDraft());
    await openCard(app);
    app.type("e");
    await app.until("Edit:");
    app.elsewhere((s) => (s.queue[0].status = "skipped"));
    const from = app.out.length;
    app.type(" And more.\r");
    await app.until("What you typed:", from);
    assert.match(app.out.slice(from), /already skipped/);
    assert.match(app.out.slice(from), /And more\./);
    app.type("\x1b[C");
    await app.until("[Pipeline]", from);
    assert.match(app.out.slice(from), /\[Pipeline\]/, "still open");
  });

  test("Ctrl-C at a question closes the app and gives the terminal back", async (t) => {
    const app = open(t, withDraft());
    await openCard(app);
    app.type("e");
    await app.until("Edit:");
    const from = app.out.length;
    app.type("\x03");
    await app.until("\x1b[?1049l", from);
    app.type(" "); // Python's terminal only notices the app has gone when something is typed.
    assert.notEqual(await Promise.race([app.closed, pause(5000).then(() => "open")]), "open", "the app has exited");
    assert.match(app.out.slice(from), /\x1b\[\?1049l/);
    assert.match(app.out.slice(from), /\x1b\[\?25h(?![\s\S]*\x1b\[\?25l)/, "the cursor is back");
    assert.doesNotMatch(app.out.slice(from), /at file:|Error/);
  });

  test("the cursor stays on its row when a new one comes in, and a nudge waits for a yes on autopilot too", async (t) => {
    const app = open(t, (s) => {
      s.autopilot = true;
      core.addRecruiter(s, "Dana Levi", { handle: "dana@levi.example" });
      s.roles[0].agent = "Dana Levi";
    });
    await app.until("[Inbox]");
    app.type("\x1b[C");
    await app.until("[Pipeline]");
    app.elsewhere((s) => s.roles.unshift({ ...s.roles[0], id: "r2", company: "Newco", updated: new Date(Date.now() + 60_000).toISOString() }));
    await app.until("Newco");
    const from = app.out.length;
    app.type("n");
    await app.until("Who should this go to?", from);
    app.type("1");
    await app.until("Sell me!", from);
    const q = first(app);
    assert.equal(q.company, "Acme");
    assert.equal(q.status, "pending");
  });

  test("a recruiter's message can't drive the terminal", async (t) => {
    const app = open(t, (s) => {
      withDraft()(s);
      s.queue[0].asked = "Hi\x1b]52;c;cHduZWQ=\x07\x1b[2J\x1b[HPWNED \u202egnp.exe";
    });
    await openCard(app);
    assert.ok(app.out.includes("PWNED"), "the words are still there");
    assert.ok(!app.out.includes("\x1b]52;"));
    assert.ok(!app.out.includes("\x1b[HPWNED"));
    assert.ok(!app.out.includes("\u202e"));
  });
});
