// Which recruiter agents to start with, and why. It reads the profile and the catalog and nothing else: what an
// agent pays for a referral is not an input, so it can't move anyone up. Keep it that way: don't read referrals.js here.
import { CATALOG } from "./catalog.js";

const ENGINEERING = /\b(engineer\w*|developer|software|swe|programmer|devops|sre|data|ml|ai|machine learning|back-?end|front-?end|full-?stack|architect|cto)\b/i;
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|head|director|manager|architect|vp|cto)\b/i;
const GIG = /\b(contract\w*|freelanc\w*|gig|part-?time|annotat\w*|ai[- ]training)\b/i;

/**
 * Up to `max` agents to sign up with first, each with a reason, and why each of the others was left out. The others
 * stay available: this orders the list, it doesn't hide anything.
 * @returns {{picks: {name: string, why: string}[], rest: {name: string, why_not: string|null}[]}}
 */
export function pickAgents(state, { platform = process.platform, max = 5 } = {}) {
  const roles = (state.profile?.roles ?? []).join(", ");
  const where = String(state.profile?.where ?? "");
  const engineer = ENGINEERING.test(roles);
  const have = new Set((state.agents ?? []).map((a) => a.name.toLowerCase()));
  const scored = [];
  const rest = [];
  Object.values(CATALOG).forEach((e, order) => {
    if (have.has(e.name.toLowerCase()) || state.connections?.[e.name]?.status === "skip") return;
    const out = (why_not) => rest.push({ name: e.name, why_not });
    if (e.paused) return out(`Paused: ${e.paused}`);
    if (e.parked) return out(e.parked);
    if (e.noChat) return out("No chat for SELLME to work through");
    if (e.channel === "imessage" && platform !== "darwin") return out("It texts over iMessage, which needs a Mac");
    if (e.gig && !GIG.test(roles)) return out("AI-training gigs, not a job search");
    if (e.for === "engineering" && !engineer) return out("For engineers");
    if (e.level === "senior" && !SENIOR.test(roles)) return out("For senior engineers");
    if (e.regions && !e.regions.some((r) => where.toLowerCase().includes(r.toLowerCase()))) return out(`Hires in ${e.regions.join(", ")}`);
    const reasons = [];
    if (e.for === "engineering") reasons.push("fits your roles");
    if (e.level === "senior") reasons.push("fits your level");
    if (e.regions) reasons.push("hires where you are");
    if (e.channel === "mcp") reasons.push("works without a browser");
    scored.push({ name: e.name, why: [e.about, ...reasons].join(" · "), score: reasons.length, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return {
    picks: scored.slice(0, max).map(({ name, why }) => ({ name, why })),
    rest: [...scored.slice(max).map(({ name }) => ({ name, why_not: null })), ...rest],
  };
}
