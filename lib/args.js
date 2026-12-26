// How SELLME reads a command line. The CLI and the send gate both use this one reader, so what the gate allowed is
// what the CLI does.
import { distance } from "./core.js";
import { UserError } from "./store.js";

const BOOLEAN_FLAGS = new Set(["json", "force", "purge", "confirm-sensitive", "peek", "help", "no-color", "all", "person", "bot", "openings", "skip", "share"]);
const VALUE_FLAGS = new Set(["agent", "asked", "at", "attach", "channel", "company", "context", "limit", "handle", "host", "kind", "lane", "link", "next-call", "reason", "role", "source", "stage", "follow", "from", "received", "start", "suggest", "text", "thread", "title", "until", "call-via", "slot", "tz", "lang", "went", "next", "base", "bonus", "equity", "deadline", "notes"]);

// Recruiter messages reach the screen through these arguments. Escape codes could rewrite the terminal,
// and bidi marks could make a draft read differently from what would be sent.
const UNSAFE_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;
export const cleanArg = (s) => s.replace(UNSAFE_CHARS, "");

export function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = cleanArg(argv[i]);
    if (a === "-h") {
      args.flags.help = true;
      continue;
    }
    if (!a.startsWith("--")) {
      args._.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (BOOLEAN_FLAGS.has(key)) {
      if (eq !== -1) throw new UserError(`--${key} doesn’t take a value.`);
      args.flags[key] = true;
      continue;
    }
    // A misspelled flag must not pass quietly: --sorce would turn into a missing source.
    if (!VALUE_FLAGS.has(key)) {
      const guess = nearest(key, [...VALUE_FLAGS, ...BOOLEAN_FLAGS]);
      throw new UserError(`I don’t know --${key}.${guess ? ` Did you mean --${guess}?` : ""}`);
    }
    if (eq !== -1) args.flags[key] = a.slice(eq + 1);
    else if (i + 1 >= argv.length) throw new UserError(`--${key} needs a value.`);
    else args.flags[key] = cleanArg(argv[++i]);
  }
  return args;
}

/** The closest of these to what was typed, or null when nothing is near. */
export function nearest(input, options) {
  const near = options.map((c) => [c, distance(input.toLowerCase(), c)]).filter(([, d]) => d <= 2).sort((x, y) => x[1] - y[1]);
  return near[0]?.[0] ?? null;
}
