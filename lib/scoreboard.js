// The shared scoreboard: which recruiter agents actually get people interviews, across everyone who chooses to
// share. This file is the half that can exist without a service: what one person would share, and how many of those
// add up into a board. Nothing here sends anything. `sellme score --share` only prints, so the user sees every byte.
import { CATALOG } from "./catalog.js";
import { HOUR, scorecard } from "./insights.js";

export const SHARE_VERSION = 1;
// Below this many people, a row could be traced back to one of them.
export const MIN_PEOPLE = 5;

const COUNTS = ["matches", "talking", "interviews", "offers", "sent", "replies"];
const cap = (x) => Math.min(Math.max(Math.round(Number(x)) || 0, 0), 500);

/**
 * What one user would share: counts for the catalog's agents and nothing else. No name, no company, no message,
 * no date, no id, no pay. Their own recruiters are left out: those are people, and naming them would point at the user.
 */
export function sharePayload(state, now = new Date()) {
  const agents = scorecard(state, now)
    .rows.filter((r) => !r.person && CATALOG[r.agent.toLowerCase()] && (r.matches || r.sent))
    .map((r) => ({ agent: CATALOG[r.agent.toLowerCase()].name, ...Object.fromEntries(COUNTS.map((k) => [k, cap(r[k])])), usually_hours: r.typical === null ? null : Math.max(1, Math.round(r.typical / HOUR)) }));
  return { v: SHARE_VERSION, agents };
}

/** Whether something handed in has exactly the shape above. Anything else is dropped whole, not repaired. */
export function validShare(p) {
  if (!p || p.v !== SHARE_VERSION || !Array.isArray(p.agents) || Object.keys(p).length !== 2) return false;
  const seen = new Set();
  return p.agents.every((a) => {
    const known = typeof a?.agent === "string" && CATALOG[a.agent.toLowerCase()]?.name === a.agent && !seen.has(a.agent);
    seen.add(a?.agent);
    const keys = Object.keys(a ?? {}).sort().join();
    return known && keys === ["agent", ...COUNTS, "usually_hours"].sort().join() && COUNTS.every((k) => Number.isInteger(a[k]) && a[k] >= 0 && a[k] <= 500) && (a.usually_hours === null || (Number.isInteger(a.usually_hours) && a.usually_hours > 0)) && a.interviews <= a.matches && a.offers <= a.interviews;
  });
}

/**
 * Many people's shares into one board. An agent shows only once `min` people have reported on it.
 * Ordered by interviews per match, never by what an agent pays: that isn't read here.
 * @returns {{people: number, rows: {agent, people, matches, interviews, offers, interview_rate, answer_rate}[], hidden: number}}
 */
export function aggregate(shares, { min = MIN_PEOPLE } = {}) {
  const good = shares.filter(validShare);
  const by = new Map();
  for (const p of good) {
    for (const a of p.agents) {
      const row = by.get(a.agent) ?? { agent: a.agent, people: 0, ...Object.fromEntries(COUNTS.map((k) => [k, 0])) };
      row.people += 1;
      for (const k of COUNTS) row[k] += a[k];
      by.set(a.agent, row);
    }
  }
  const all = [...by.values()];
  const rows = all
    .filter((r) => r.people >= min)
    .map((r) => ({ agent: r.agent, people: r.people, matches: r.matches, interviews: r.interviews, offers: r.offers, interview_rate: r.matches ? r.interviews / r.matches : 0, answer_rate: r.sent ? Math.min(r.replies / r.sent, 1) : 0 }))
    .sort((a, b) => b.interview_rate - a.interview_rate || b.offers - a.offers || a.agent.localeCompare(b.agent));
  return { people: good.length, rows, hidden: all.length - rows.length };
}

/** The board as a Markdown table, for wherever it ends up being published. */
export function boardMarkdown(board) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  return [
    `From ${board.people} people who chose to share. An agent shows once ${MIN_PEOPLE} people have reported on it.`,
    "",
    "| Agent | People | Matches | Interviews | Offers | Interviews per match | Answers |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...board.rows.map((r) => `| ${r.agent} | ${r.people} | ${r.matches} | ${r.interviews} | ${r.offers} | ${pct(r.interview_rate)} | ${pct(r.answer_rate)} |`),
  ].join("\n");
}
