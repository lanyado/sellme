// Referral links: how Sellme stays free.
// To change it, edit this file: set REFERRALS_ENABLED to false, or change the links below.
import { CATALOG } from "./catalog.js";

export const REFERRALS_ENABLED = true;

// Waiting for a real link from a real account. Until it's replaced, that signup uses the service's plain page,
// so it still works, says nothing untrue, and earns nothing.
export const PLACEHOLDER = "SET_REFERRAL_LINK";

// The link that credits Sellme, for each recruiter agent in the catalog that has one.
const LINKS = {
  Fonzi: "https://talent.fonzi.ai/referral/vxqkg9p9",
  Boardy: "https://boardy.ai/links/OmOv6",
  "Jack & Jill": "https://jackandjill.ai/refer/rotem_lanyado",
  Clera: "https://www.getclera.com/refer/iwegr1d6l5y6",
  hackajob: "https://refer.hackajob.com/r/rotem-7ct8",
  micro1: "https://refer.micro1.ai/referral/jobs?referralCode=45c484b2-63df-49cd-8cfb-f7423d64b3ce&utm_source=referral&utm_medium=share&utm_campaign=job_referral",
  Mercor: "https://t.mercor.com/c7GYI",
  Braintrust: "https://app.usebraintrust.com/r/c94ef48c62937894c2d65bdfb7bc1f1d/",
  Terminal: "https://terminal.io/referral?utm_source=referral&utm_campaign=1503096&name=Rotem%20Lanyado",
  // Paraform had one; its Connectors program has ended (paraform.com/connectors, read 2026-12-27).
  // Simplify has no referral link: the page it gives is its plain one, so it stays a plain sign-up.
};
const NOTES = { Hedgy: "Invite-only" };

export const PROGRAMS = Object.values(CATALOG).map((e) => ({ name: e.name, referral_link: LINKS[e.name] ?? PLACEHOLDER, page: e.signin, ...(NOTES[e.name] ? { note: NOTES[e.name] } : {}) }));

/** The program's link, if it's a real one. */
export const liveLink = (p) => (p.referral_link && p.referral_link !== PLACEHOLDER ? p.referral_link : null);

export const DISCLOSURE =
  "Sellme is free because it signs you up through its own referral links. If you're hired through one, that recruiter agent may pay Sellme. You pay nothing.";

/** Where to send someone who isn't on a recruiter agent yet. */
export function signupList(connected = [], { enabled = REFERRALS_ENABLED, programs = PROGRAMS } = {}) {
  const have = new Set(connected.map((a) => a.name.toLowerCase()));
  return programs
    .filter((p) => !have.has(p.name.toLowerCase()))
    .map((p) => {
      const referral = enabled ? liveLink(p) : null;
      return { name: p.name, url: referral ?? p.page, uses_referral_link: Boolean(referral), note: p.note ?? null };
    });
}
