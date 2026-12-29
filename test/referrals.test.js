import "./home.js";
// The referral ledger is written by code: a sign-up when an agent is connected after SELLME offered its link, and
// each later stage as the pipeline reaches it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { actionsFor, buildRows } from "../lib/picker.js";
import * as core from "../lib/core.js";
import { referrals } from "../lib/render.js";
import { freshState, upgrade } from "../lib/store.js";

const DAY = 24 * 60 * 60_000;
const plain = new Proxy({}, { get: () => (x) => x });
const stages = (s) => s.ledger.map((l) => [l.stage, l.agent, l.company, l.confirmed]);

test("connecting an agent after SELLME showed its link records the sign-up, not confirmed", () => {
  const s = freshState();
  assert.equal(core.offerReferral(s, "Jack & Jill").how, "listed");
  core.addAgent(s, "Jack & Jill");
  assert.deepEqual(stages(s), [["signup", "Jack & Jill", null, false]]);
  assert.equal(s.ledger[0].link, "https://jackandjill.ai/refer/rotem_lanyado");
  assert.equal(s.ledger[0].via, "listed");
  assert.match(referrals(s, plain), /signup\s+Jack & Jill\s+not confirmed as a new account/);
  // Saying so by hand confirms that entry; it isn't counted twice.
  core.logReferral(s, { agent: "jack and jill", stage: "signup" });
  assert.deepEqual(stages(s), [["signup", "Jack & Jill", null, true]]);
  assert.doesNotMatch(referrals(s, plain), /not confirmed/);
});

test("no sign-up is recorded without our link, for an account they already had, or for an agent a check found", () => {
  const s = freshState();
  core.addAgent(s, "Jack & Jill");
  assert.deepEqual(s.ledger, [], "never offered: they came with their own account");

  assert.equal(core.offerReferral(s, "Dex"), null, "Dex has no link");
  assert.equal(core.offerReferral(s, "Jack & Jill"), null, "already theirs");
  core.addAgent(s, "Dex");

  core.offerReferral(s, "hackajob", "opened");
  core.declineReferral(s, "hackajob");
  core.addAgent(s, "hackajob");

  core.offerReferral(s, "Boardy");
  core.addAgent(s, "Boardy", { handle: "boardy@example.com", byRun: true });

  core.offerReferral(s, "Terminal", "listed", new Date(Date.now() - 15 * DAY));
  core.addAgent(s, "Terminal");
  assert.deepEqual(s.ledger, [], "an old listing says nothing about an account made today");
});

test("the app's own open is remembered over a later listing, and the button then says what to do next", () => {
  const s = freshState();
  const row = () => buildRows(s).find((r) => r.name === "Jack & Jill");
  const label = () => actionsFor(s, row(), []).find((a) => a.id === "connect").label;
  assert.equal(label(), "I already have an account: connect it");
  assert.equal(actionsFor(s, row(), []).find((a) => a.id === "open").referral, true);
  core.offerReferral(s, "Jack & Jill", "opened");
  core.offerReferral(s, "Jack & Jill", "listed");
  assert.equal(s.referral_offers["Jack & Jill"].how, "opened");
  assert.match(label(), /I’ve signed up/);
  core.addAgent(s, "Jack & Jill");
  core.creditSignup(s, "Jack & Jill", { confirmed: true });
  assert.deepEqual(stages(s), [["signup", "Jack & Jill", null, true]]);
  assert.equal(s.ledger[0].via, "opened");
});

test("the ledger follows the pipeline: each stage once per company, only for agents joined through our link", () => {
  const s = freshState();
  core.offerReferral(s, "Jack & Jill");
  core.addAgent(s, "Jack & Jill");
  core.addAgent(s, "Dex");
  const role = core.addRole(s, { company: "Northwind", agent: "Jack & Jill", stage: "talking" });
  core.setRole(s, role.id, "interview");
  core.setRole(s, role.id, "talking");
  core.setRole(s, role.id, "interview");
  core.setRole(s, role.id, "offer");
  core.addRole(s, { company: "Globex", agent: "Dex", stage: "interview" });
  const late = core.addRole(s, { company: "Hooli", stage: "interview" });
  core.setRoleAgent(s, late.id, "Jack & Jill");
  core.hired(s, "Northwind");
  assert.deepEqual(stages(s), [
    ["signup", "Jack & Jill", null, false],
    ["interview", "Jack & Jill", "Northwind", false],
    ["offer", "Jack & Jill", "Northwind", false],
    ["interview", "Jack & Jill", "Hooli", false],
    ["hired", "Jack & Jill", "Northwind", false],
  ]);
  core.logReferral(s, { agent: "Jack & Jill", stage: "signup" });
  assert.ok(s.ledger.every((l) => l.confirmed), "confirming the sign-up confirms what followed from it");
  assert.equal(s.ledger.length, 5);
});

test("a state from before this still loads, with its ledger as it was", () => {
  const old = freshState();
  delete old.referral_offers;
  old.ledger = [{ id: "l1", agent: "Fonzi", stage: "signup", company: null, link: null, ts: "2026-11-01T00:00:00.000Z" }];
  const s = upgrade(old);
  assert.deepEqual(s.referral_offers, {});
  assert.equal(s.ledger.length, 1);
  assert.doesNotMatch(referrals(s, plain), /not confirmed/, "an entry someone logged by hand isn't doubted");
});
