// `sellme demo`: the whole app on a made-up search, in its own folder, so anyone can try it before connecting
// anything. Every name, company and number here is invented. Nothing is sent, scheduled, run or connected while
// the demo is on (isDemo in store.js), and the user's real data in ~/.sellme is never read or changed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as core from "./core.js";
import { withState } from "./store.js";

export const demoHome = () => path.join(os.homedir(), ".sellme-demo");

const HOUR = 60 * 60_000;
const at = (hoursFromNow) => new Date(Date.now() + hoursFromNow * HOUR).toISOString();

const BRIEF = [
  "WHO AND WHEN",
  "- **Priya Raman**, Director of Engineering, on Zoom",
  "",
  "THE COMPANY",
  "- Northwind builds routing software for delivery fleets. Series B.",
  "",
  "WHY US?",
  "- You led a team of 6 through a platform rewrite. They're about to start theirs.",
  "",
  "LIKELY QUESTIONS",
  "1. **Tell me about a team you led.** Six engineers at Acme, through the move to event-driven services.",
  "2. **Why leave now?** Your team was merged, and you want to build again.",
  "",
  "THREE QUESTIONS TO ASK",
  "1. What are the next steps after this call?",
  "2. What is the team building this quarter?",
  "3. How do you decide what the routing engine optimises for?",
].join("\n");

/** Fills an empty state with a search that shows every part of the app. */
export function seed(state) {
  for (const [k, v] of [["name", "Maya Cohen"], ["roles", "Staff Engineer, Engineering Manager"], ["where", "NYC or remote"], ["floor", "$180K"]]) core.setProfile(state, k, v);
  for (const fact of ["Led a team of 6 engineers at Acme", "Moved Acme's order system to event-driven services", "8 years of backend engineering, mostly Go and Postgres"]) core.addFact(state, fact, "resume.pdf");
  for (const [id, answer] of [["authorization", "US citizen"], ["setup", "remote or hybrid in NYC, no relocation"], ["start", "two weeks' notice"], ["level", "staff"]]) core.answerIntake(state, id, answer);
  core.addAgent(state, "Fonzi");
  core.addAgent(state, "Standout", { handle: "+15550100" });
  core.addAgent(state, "Jack & Jill");
  core.addRecruiter(state, "Dana Levi", { handle: "dana@example.com", company: "Levi Search" });
  for (const a of state.agents) delete a.intro;

  const northwind = core.addRole(state, { company: "Northwind", title: "Staff Engineer", agent: "Fonzi", stage: "talking" });
  core.setRole(state, northwind.id, "interview");
  core.setNextCall(state, northwind.id, at(22), "Zoom");
  core.savePrep(state, northwind.id, BRIEF);
  const globex = core.addRole(state, { company: "Globex", title: "Engineering Manager", agent: "Standout", stage: "talking" });
  const hooli = core.addRole(state, { company: "Hooli", title: "Staff Engineer", agent: "Jack & Jill", stage: "interview" });
  hooli.next_call = at(-3); // A call that just ended, so the Inbox asks how it went.
  core.addRole(state, { company: "Initech", stage: "rejected" });
  const offer = core.addRole(state, { company: "Vandelay", title: "Staff Engineer", agent: "Fonzi", stage: "interview" });
  core.setRole(state, offer.id, "offer");
  core.setOffer(state, offer.id, { base: "195000", currency: "USD", bonus: "10% target", equity: "0.15% over 4 years", deadline: at(96) });

  // One already sent, so the pipeline has history.
  const sent = core.addDraft(state, { agent: "Fonzi", asked: "Is Maya open to Northwind? Staff Engineer, NYC.", text: "Yes. Maya is looking for Staff Engineer roles in NYC or remote. Please make the intro.", sources: ["profile.roles", "profile.where"], company: "Northwind" });
  core.approve(state, sent.id);
  core.markSent(state, sent.id);
  // Ready to send: backed by a fact.
  core.addDraft(state, { agent: "Standout", asked: "Has Maya managed people?", text: "Yes. Maya led a team of 6 engineers at Acme.", sources: ["f1"], company: "Globex" });
  // The truth check at work: the resume says 6.
  core.addDraft(state, { agent: "Jack & Jill", asked: "Has Maya managed a team of 20 or more?", text: "Yes, a team of 20.", sources: ["f1"], company: "Hooli" });
  // Pay always comes to the user.
  core.addDraft(state, { agent: "Fonzi", asked: "Vandelay can do $195K base. Does that work?", text: "Thanks. Maya will come back to you on the offer herself.", sources: ["profile.name"], company: "Vandelay" });
  // Only the user knows.
  core.addBlock(state, { agent: "Dana Levi", asked: "Would you consider a six-month contract first?", reason: "Your facts don't say.", suggest: "Thanks Dana. I'm looking for a full-time role, so I'll pass on contract-first." });
  core.addAlert(state, "Jack & Jill", "It asked for a copy of your passport. SELLME never sends IDs, so it didn't answer.", "Asked for an ID");
  core.addNote(state, "Fonzi", "New match: Northwind, Staff Engineer");
  core.addNote(state, "Standout", "Globex wants a first call next week");
  void globex;
  return state;
}

/** Starts the demo folder afresh and points this process at it. @returns the folder */
export function startDemo() {
  const dir = demoHome();
  fs.rmSync(dir, { recursive: true, force: true });
  process.env.SELLME_HOME = dir;
  process.env.SELLME_DEMO = "1";
  withState((s) => seed(s));
  return dir;
}

/** Removes the demo folder. Only ever that folder. */
export function endDemo() {
  if (process.env.SELLME_HOME === demoHome()) fs.rmSync(demoHome(), { recursive: true, force: true });
}
