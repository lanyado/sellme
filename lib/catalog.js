// Where Sellme can work the other side for the candidate. That's the whole product: one bot for the candidate,
// talking to the recruiters' side. A platform belongs if it matches or searches by algorithm, even with people
// behind it, and chat is best, because Sellme can keep nudging. Classic job boards and scrapers don't belong.
// A recruiter with no platform is added by the user, as a person, under "Your recruiters".
// Each link is the service's own plain page, with no referral code: those live in referrals.js.
// The order never depends on what a service pays.
// `paused: "why"` stops SELLME reading or writing to an agent whose site is down or changed, and tells its users once.
// The daily check (scripts/check-agents.mjs) says when one needs it; take it off when the agent works again.
// `for`, `level`, `regions`, `gig` and `parked` are what match.js reads to suggest where to start. `parked` comes from
// the December 2026 research: still listed, so nobody loses one they use, but not suggested.
const MESSAGES_MCP = { name: "messages", command: ["uvx", "mac-messages-mcp==1.1.0"], note: "This is a third-party server that can read and send your Messages. It needs uv installed and Full Disk Access." };

// Read 2026-12-27 at standout.work/terms and simplify.jobs/terms. Someone could lose their account, so SELLME doesn't
// send anyone there. Take it off when the service gives permission.
const BANS_BOTS = "Its terms ban bots, so using SELLME there could cost you your account";

const ENTRIES = [
  { name: "Fonzi", channel: "mcp", signin: "https://talent.fonzi.ai/login", about: "AI and engineering roles at startups", mcp: { name: "fonzi", url: "https://talent.fonzi.ai/mcp" }, for: "engineering" },
  { name: "Standout", channel: "imessage", signin: "https://standout.work", about: "Represents you to VC-backed startups", mcp: MESSAGES_MCP, parked: BANS_BOTS },
  { name: "Boardy", channel: "email", signin: "https://boardy.ai", about: "Warm intros to founders and managers" },
  { name: "Jack & Jill", channel: "browser", signin: "https://app.jackandjill.ai", about: "Jack talks to you, Jill to employers" },
  { name: "Hedgy", channel: "browser", signin: "https://www.hedgy.works", about: "Invite-only recruiters for startups", noChat: true },
  { name: "Clera", channel: "imessage", signin: "https://www.getclera.com/chat", about: "AI agent you text, then startup intros", mcp: MESSAGES_MCP },
  { name: "Dex", channel: "browser", signin: "https://app.meetdex.ai", about: "Talent agent for senior engineers, chat", for: "engineering", level: "senior" },
  { name: "hackajob", channel: "browser", signin: "https://hackajob.com", about: "Its agent Archer matches you to roles", for: "engineering" },
  { name: "Simplify", channel: "browser", signin: "https://simplify.jobs/ai-talent-agent", about: "AI talent agent, makes recruiter intros", parked: BANS_BOTS },
  { name: "micro1", channel: "browser", signin: "https://www.micro1.ai", about: "AI interviewer, then AI-training work", gig: true },
  { name: "Mercor", channel: "browser", signin: "https://www.mercor.com", about: "AI interviewer, then AI-training gigs", gig: true },
  { name: "Paraform", channel: "browser", signin: "https://www.paraform.com", about: "Recruiters submit you; intros by email", noChat: true, parked: "No sign-up for candidates" },
  { name: "Wellfound", channel: "browser", signin: "https://wellfound.com", about: "AI matching; companies message first", parked: "Its AI works for employers" },
  { name: "Jobright", channel: "browser", signin: "https://jobright.ai", about: "AI agent Orion matches and applies", parked: "An auto-apply tool, not a recruiter" },
  { name: "Arc.dev", channel: "browser", signin: "https://arc.dev", about: "Matches you, then direct chats", parked: "Its AI works for employers" },
  { name: "Braintrust", channel: "browser", signin: "https://app.usebraintrust.com", about: "AI-powered talent matching", parked: "Freelance work" },
  { name: "Lemon.io", channel: "browser", signin: "https://lemon.io", about: "Matches developers to startups", parked: "Freelance work" },
  { name: "Revelo", channel: "browser", signin: "https://www.revelo.com", about: "LatAm engineers; now mostly AI-data work", parked: "Mostly AI-data work now" },
  { name: "Terminal", channel: "browser", signin: "https://www.terminal.io", about: "Matches devs: Canada, LatAm, Europe", for: "engineering", regions: ["Canada", "Latin America", "Europe"] },
];

export const CATALOG = Object.fromEntries(ENTRIES.map((e) => [e.name.toLowerCase(), e]));
