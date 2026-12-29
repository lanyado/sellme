// The offer brief: the terms the user was given, how they sit against the minimum they set, what's still unknown,
// and what else is in play. It is for the user's eyes only. Nothing here drafts or sends a reply: what they say back
// to an offer is theirs, and pay always needs their own yes.
import { parseFloor } from "./store.js";
import { DAY } from "./insights.js";

export const TERMS = [
  { id: "base", label: "Base", ask: "Base pay, like $195K" },
  { id: "bonus", label: "Bonus", ask: "Bonus, like 10% target" },
  { id: "equity", label: "Equity", ask: "Equity, like 0.15% over 4 years" },
  { id: "start", label: "Start", ask: "Start date they want" },
  { id: "deadline", label: "Answer by", ask: "When they want your answer, like Nov 5" },
  { id: "notes", label: "Notes", ask: "Anything else: sign-on, remote, title" },
];

/** "$195K", "195k" or "195000" as { amount, currency, period }. Currency is null when they didn't give one. */
export function parseBase(text) {
  const full = parseFloor(text);
  if (full) return full;
  const t = String(text ?? "").trim();
  const figures = t.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  // A symbol parseFloor couldn't place (C$, two currencies) is not one to guess at.
  if (figures.length !== 1 || /[$€£₹₪]/.test(t)) return null;
  const [, n, scale] = t.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b/i);
  const amount = Math.round(Number(n.replace(/,/g, "")) * ({ k: 1e3, m: 1e6 }[scale?.toLowerCase()] ?? 1));
  return amount >= 1000 ? { amount, currency: null, period: "year" } : null;
}

const money = (b) => (b ? `${b.currency ? `${b.currency} ` : ""}${b.amount.toLocaleString("en-US")}${b.period === "year" ? "" : ` a ${b.period}`}` : null);
const comparable = (a, b) => Boolean(a && b && a.period === b.period && (!a.currency || !b.currency || a.currency === b.currency));
const OPEN_LATE = ["interview", "offer"];

/**
 * @returns {{role, terms: {label, text}[], against_minimum: "above"|"at"|"below"|null, days_left: number|null,
 *   unknown: string[], in_play: {company, stage}[], other_offers: {company, higher: boolean}[]}} or null with no offer
 */
export function offerBrief(state, role, now = new Date()) {
  const o = role?.offer;
  if (!o) return null;
  const floor = state.profile?.pay_floor ?? parseBase(state.profile?.floor);
  const against = comparable(o.base, floor) ? (o.base.amount > floor.amount ? "above" : o.base.amount < floor.amount ? "below" : "at") : null;
  const text = { base: money(o.base), bonus: o.bonus, equity: o.equity, start: o.start, deadline: o.deadline ? new Date(o.deadline).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : null, notes: o.notes };
  const others = state.roles.filter((r) => r.id !== role.id && OPEN_LATE.includes(r.stage));
  return {
    role: role.id,
    company: role.company,
    terms: TERMS.filter((t) => text[t.id]).map((t) => ({ label: t.label, text: text[t.id] })),
    against_minimum: against,
    days_left: o.deadline ? Math.ceil((new Date(o.deadline) - now) / DAY) : null,
    unknown: TERMS.filter((t) => !["base", "notes"].includes(t.id) && !text[t.id]).map((t) => t.label.toLowerCase()),
    in_play: others.filter((r) => !r.offer).map((r) => ({ company: r.company, stage: r.stage })),
    other_offers: others.filter((r) => r.offer && comparable(r.offer.base, o.base)).map((r) => ({ company: r.company, higher: r.offer.base.amount > o.base.amount })),
  };
}

/** For the terminal. It says where the base sits against the user's minimum, never the minimum itself. */
export function offerText(b, c) {
  const out = [c.bold(`${b.company}: the offer`), ""];
  const wide = Math.max(...b.terms.map((t) => t.label.length));
  for (const t of b.terms) out.push(`  ${c.muted(t.label.padEnd(wide))}  ${t.text}`);
  out.push("");
  if (b.against_minimum === "below") out.push(`${c.red("!")} The base is under the minimum you set.`);
  else if (b.against_minimum) out.push(`${c.lime("✓")} The base is ${b.against_minimum === "at" ? "at" : "above"} the minimum you set.`);
  if (b.days_left !== null) out.push(b.days_left < 0 ? `${c.red("!")} The date they wanted an answer by has passed.` : `${b.days_left <= 2 ? c.red("!") : c.lime("→")} ${b.days_left === 0 ? "They want an answer today." : `${b.days_left} day${b.days_left === 1 ? "" : "s"} left to answer.`} You can ask for more time.`);
  if (b.unknown.length) out.push(`${c.lime("→")} Still unknown, so ask before you answer: ${b.unknown.join(", ")}.`);
  for (const x of b.other_offers) out.push(`${c.lime("→")} ${x.company}'s base is ${x.higher ? "higher" : "not higher"} than this one.`);
  if (b.in_play.length) out.push(`${c.lime("→")} Still in play: ${b.in_play.map((r) => `${r.company} (${r.stage})`).join(", ")}. Telling them you have an offer and a date often speeds them up.`);
  out.push("", c.muted("SELLME never answers an offer for you. What you say back is yours, and anything about pay waits for your own yes."));
  return out.join("\n");
}

/** What the prep brief is told about the offer: the other side's terms only. The user's minimum is never in a prompt. */
export function offerLines(role) {
  const o = role?.offer;
  if (!o) return [];
  const said = [["Base", money(o.base)], ["Bonus", o.bonus], ["Equity", o.equity], ["Start", o.start], ["They want an answer by", o.deadline ? String(o.deadline).slice(0, 10) : null], ["Notes", o.notes]].filter(([, v]) => v);
  return ["", "The offer they made, as the user typed it in (the company's terms, not the user's ask):", ...said.map(([k, v]) => `- ${k}: ${v}`)];
}
