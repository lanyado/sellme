// The day in numbers: what SELLME did since the last summary and what's waiting. Shown by `sellme today`, and sent
// once a day as a notification, so the user sees it worked while they were away.
import { DAY } from "./insights.js";
import { openItems, upcomingCall, userAlerts } from "./core.js";

const within = (iso, since, now) => Boolean(iso) && new Date(iso) >= since && new Date(iso) <= now;
const CLOSED = ["rejected", "passed", "hired"];

/** @returns what happened between `since` and `now`, and what stands now */
export function digest(state, { since, now = new Date() } = {}) {
  const from = since ? new Date(since) : new Date(now.getTime() - DAY);
  const sent = state.queue.filter((q) => q.status === "sent" && within(q.sent_at, from, now));
  // A role added already at interview made that move the day it was added.
  const moves = state.roles.flatMap((r) => (r.moves?.length || r.stage === "new" ? (r.moves ?? []) : [{ stage: r.stage, at: r.created }]).filter((m) => within(m.at, from, now)).map((m) => ({ company: r.company, stage: m.stage })));
  const calls = state.roles.filter((r) => !CLOSED.includes(r.stage) && upcomingCall(r, now) && new Date(r.next_call) - now < 2 * DAY).sort((a, b) => new Date(a.next_call) - new Date(b.next_call));
  return {
    since: from.toISOString(),
    sent: sent.length,
    sent_by_itself: sent.filter((q) => q.auto).length,
    heard: state.queue.filter((q) => q.asked && within(q.received ?? q.created, from, now)).length,
    new_roles: state.roles.filter((r) => within(r.created, from, now)).map((r) => ({ company: r.company, title: r.title ?? null, agent: r.agent ?? null })),
    interviews: moves.filter((m) => m.stage === "interview").map((m) => m.company),
    offers: moves.filter((m) => m.stage === "offer").map((m) => m.company),
    rejected: moves.filter((m) => m.stage === "rejected").map((m) => m.company),
    calls: calls.map((r) => ({ company: r.company, at: r.next_call })),
    waiting: openItems(state).length + userAlerts(state).length,
  };
}

const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Whether there's anything worth a notification. */
export const worthSaying = (d) => d.sent + d.heard + d.new_roles.length + d.interviews.length + d.offers.length + d.rejected.length + d.calls.length + d.waiting > 0;

/** One line of counts, with no names and no message words: it can show on a locked screen. */
export function digestLine(d) {
  const did = [
    d.sent ? `${n(d.sent, "message")} sent` : null,
    d.new_roles.length ? n(d.new_roles.length, "new role") : null,
    d.interviews.length ? n(d.interviews.length, "interview") : null,
    d.offers.length ? n(d.offers.length, "offer") : null,
    d.calls.length ? `${n(d.calls.length, "call")} in the next two days` : null,
  ].filter(Boolean);
  const waiting = d.waiting ? `${n(d.waiting, "thing")} ${d.waiting === 1 ? "is" : "are"} waiting on you.` : "Nothing is waiting on you.";
  return `${did.length ? `Since yesterday: ${did.join(", ")}.` : "A quiet day."} ${waiting}`;
}

/** The full summary, for the terminal. */
export function digestText(d, c) {
  const when = (iso) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const out = [c.bold(`Since ${when(d.since)}`)];
  out.push(`${c.lime("✓")} ${n(d.sent, "message")} sent${d.sent_by_itself ? c.muted(` (${d.sent_by_itself} by itself, the rest with your yes)`) : ""}, ${n(d.heard, "message")} read from recruiters`);
  for (const r of d.new_roles) out.push(`${c.lime("+")} New: ${r.company}${r.title ? `, ${r.title}` : ""}${r.agent ? c.muted(` · ${r.agent}`) : ""}`);
  for (const company of d.interviews) out.push(`${c.lime("↑")} Interview: ${company}`);
  for (const company of d.offers) out.push(`${c.lime("★")} Offer: ${company}`);
  for (const company of d.rejected) out.push(c.muted(`– Closed: ${company}`));
  if (d.calls.length) out.push("", c.muted("COMING UP"), ...d.calls.map((x) => `  ${x.company}  ${c.muted(when(x.at))}`));
  out.push("", d.waiting ? `${c.lime("→")} ${n(d.waiting, "thing")} ${d.waiting === 1 ? "is" : "are"} waiting on you. Type sellme.` : c.muted("Nothing is waiting on you."));
  return out.join("\n");
}
