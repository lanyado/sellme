// What every recruiter agent asks first. The user answers each once; the answers become facts, so SELLME can answer
// them everywhere without asking again, and open each new conversation with them.
// Pay is not here on purpose: the floor stays private, and what the user asks for is theirs to say each time.
export const QUESTIONS = [
  { id: "authorization", label: "Work authorization", ask: "Where can you work without sponsorship?", example: "US citizen" },
  { id: "setup", label: "Work setup", ask: "Remote, hybrid or on-site? Would you relocate?", example: "remote or hybrid in NYC, no relocation" },
  { id: "start", label: "Can start", ask: "When could you start?", example: "two weeks' notice" },
  { id: "type", label: "Open to", ask: "Full-time, contract or both?", example: "full-time only" },
  { id: "level", label: "Level", ask: "What level are you aiming for?", example: "senior or staff" },
  { id: "experience", label: "Experience", ask: "How many years of experience, and in what?", example: "8 years in backend engineering" },
  { id: "companies", label: "Company preferences", ask: "What kind of company: stage, size, industry?", example: "seed to series B, not crypto" },
  { id: "links", label: "Links", ask: "Your LinkedIn, GitHub or portfolio", example: "linkedin.com/in/you" },
  // Useful when someone asks, but not something to lead with.
  { id: "why", label: "Why now", ask: "Why are you looking now? One sentence a recruiter can read.", example: "my team was merged and I want to build again", opening: false },
];

export const question = (id) => QUESTIONS.find((q) => q.id === id) ?? null;

/** The fact an answer is saved as: the label, then the user's own words. */
export const factText = (q, answer) => `${q.label}: ${String(answer).trim()}`;

/** The user's words back out of that fact, or null if the fact was changed into something else. */
export const answerOf = (q, fact) => (fact?.text?.startsWith(`${q.label}: `) ? fact.text.slice(q.label.length + 2) : null);

const SENIORITY = ["junior", "mid", "senior", "staff", "principal", "manager", "director"];
/** The profile's seniority, only when the answer names exactly one level. */
export function seniorityOf(answer) {
  const found = SENIORITY.filter((s) => new RegExp(`\\b${s}\\b`, "i").test(String(answer ?? "")));
  return found.length === 1 ? found[0] : null;
}

const listed = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

/**
 * The first message to a recruiter agent, from the profile and the intake answers only. One line, because a line
 * break sends the message in some chats. @param answers [{ label, text }] @returns the text, or null without a name and roles
 */
export function openingText(profile, answers = []) {
  const name = String(profile?.name ?? "").trim();
  const roles = profile?.roles ?? [];
  if (!name || !roles.length) return null;
  const first = name.split(/\s+/)[0];
  const lines = [`Hi, I'm SELLME, an AI agent working for ${name}.`, `${first} is looking for ${listed(roles)} roles.`];
  if (profile.where) lines.push(sentence(`Location: ${profile.where}`));
  for (const a of answers) lines.push(sentence(`${a.label}: ${a.text}`));
  lines.push("What else do you need to get started, and which open roles fit?");
  return lines.join(" ");
}
