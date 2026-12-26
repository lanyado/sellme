// The weekly review: what the search's own numbers say to change, in a few lines. Rules, not a model: every line
// comes from the queue, the roles and the scorecard, so it says nothing it can't show.
import { dueDebriefs, intakeStatus, openItems, upcomingCall } from "./core.js";
import { digest } from "./digest.js";
import { DAY, reached, scorecard } from "./insights.js";

const WEEK = 7 * DAY;
const STALE = 14 * DAY;
const CLOSED = ["rejected", "passed", "hired"];
const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * @returns {{week: object, findings: {id: string, what: string, do: string}[]}} findings, most useful first.
 * An empty list means nothing stands out, which is an answer too.
 */
export function review(state, now = new Date()) {
  const week = digest(state, { since: new Date(now.getTime() - WEEK).toISOString(), now });
  const findings = [];
  const add = (id, what, todo) => findings.push({ id, what, do: todo });
  const bots = state.agents.filter((a) => a.channel !== "self");
  const open = state.roles.filter((r) => !CLOSED.includes(r.stage));
  const { rows } = scorecard(state, now);

  const waiting = openItems(state).filter((q) => now - new Date(q.created) > 2 * DAY);
  if (waiting.length) add("waiting", `${n(waiting.length, "message")} ${waiting.length === 1 ? "has" : "have"} waited on you for more than two days.`, "Recruiters go cold fast. Open sellme and answer or skip them.");

  const debriefs = dueDebriefs(state, now);
  if (debriefs.length) add("debrief", `You haven't talked through ${n(debriefs.length, "call")}: ${debriefs.map((r) => r.company).join(", ")}.`, "Two minutes now makes the thank-you and the next round's brief better. sellme debrief");

  const silent = rows.filter((r) => r.verdict === "not answering");
  if (silent.length) add("silent", `${silent.map((r) => r.agent).join(", ")} ${silent.length === 1 ? "hasn't" : "haven't"} answered anything you sent.`, "Stop waiting on them. sellme signup shows who else fits.");

  const stale = open.filter((r) => ["talking", "interview"].includes(r.stage) && !upcomingCall(r, now) && now - new Date(r.updated) > STALE);
  if (stale.length) add("stale", `${stale.map((r) => r.company).join(", ")} ${stale.length === 1 ? "has" : "have"} been quiet for two weeks or more.`, "Nudge once from the Pipeline tab, then close what doesn't answer so your list stays true.");

  const talked = state.roles.filter((r) => reached(r) >= 1).length;
  const interviewed = state.roles.filter((r) => reached(r) >= 2).length;
  const offers = state.roles.filter((r) => reached(r) >= 3).length;
  if (talked >= 5 && !interviewed) add("no-interviews", `${talked} conversations and no interview yet.`, "The gap is before the first call: look at the roles you ask for and the first lines of your resume.");
  else if (interviewed >= 3 && !offers) add("no-offers", `${interviewed} interviews and no offer yet.`, "The gap is in the room. Run a practice interview before the next one: open the role and press p.");

  if (bots.length && bots.length < 3) add("few-agents", `You're working with ${n(bots.length, "agent")}.`, "More agents means more roles found for you. sellme signup shows the ones that fit.");
  if (!bots.length) add("no-agents", "No recruiter agent is connected yet.", "Nothing can be found for you until one is. sellme setup");

  const unanswered = intakeStatus(state).filter((a) => a.answer === null);
  if (unanswered.length >= 3) add("intake", `${unanswered.length} of the questions every agent asks have no answer saved.`, "Each one comes back to you every time it's asked. sellme intake");

  const stopped = state.queue.filter((q) => q.check?.result === "blocked" && q.check.reasons?.some((r) => !r.soft && r.code !== "agent_block") && now - new Date(q.created) < WEEK);
  if (stopped.length >= 3) add("facts", `${stopped.length} drafts were stopped this week because your facts didn't back them.`, "Add what's missing, with where it comes from, and they'll go through next time.");

  if (bots.length && !state.schedule && !state.paused) add("schedule", "SELLME only checks when you open it.", "Let it check on its own: sellme schedule hourly");
  if (state.paused && !state.hired) add("paused", "Everything is paused.", "Nothing is checked or sent until you type: sellme resume");
  return { week, findings };
}

/** For the terminal. */
export function coachText(r, c) {
  const w = r.week;
  const out = [c.bold("Your week"), c.muted(`${n(w.sent, "message")} sent · ${n(w.heard, "message")} read · ${n(w.new_roles.length, "new role")} · ${n(w.interviews.length, "interview")} · ${n(w.offers.length, "offer")}`), ""];
  if (!r.findings.length) out.push(`${c.lime("✓")} Nothing stands out. Keep answering what comes in.`);
  r.findings.forEach((f, i) => out.push(`${c.lime(`${i + 1}.`)} ${f.what}`, `   ${c.muted(f.do)}`));
  return out.join("\n");
}
