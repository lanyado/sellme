// Command line front end. The rules live in core.js and truth.js.
import { cleanArg, nearest, parseArgs } from "./args.js";
import { scorecard } from "./insights.js";
import { removeStyle } from "./learn.js";
import fs from "node:fs";
import path from "node:path";
import * as core from "./core.js";
import * as memory from "./memory.js";
import { DISCLOSURE, REFERRALS_ENABLED, signupList } from "./referrals.js";
import { pickAgents } from "./match.js";
import { notifyNew, setPhone, show as showNotification } from "./notify.js";
import { digest, digestText } from "./digest.js";
import { coachText, review } from "./coach.js";
import { endDemo, startDemo } from "./demo.js";
import { offerBrief, offerText } from "./offer.js";
import { sharePayload } from "./scoreboard.js";
import { canRun, claudeLogin } from "./agent.js";
import { gateHook, maySent, runRefusal } from "./gate.js";
import { serveCanary } from "./canary.js";
import { serveSend } from "./send.js";
import { runApp, runConnect } from "./app.js";
import { stepsFor } from "./connect.js";
import * as view from "./render.js";
import { PKG_ROOT, hosts, install, installedHosts, runningFromRuntime, shimPath, uninstall } from "./install.js";
import { readImport } from "./picker.js";
import { cleanPath } from "./rewrite.js";
import { SCHEDULING_MODES } from "./slots.js";
import { hintsFloor, sameCompany } from "./truth.js";
import { SCHEDULES, scheduleWarning, scheduledRun, setSchedule } from "./schedule.js";
import { UserError, audit, home, load as loadState, withState } from "./store.js";

export { cleanArg, parseArgs };

const termWidth = () => (process.stdout.isTTY ? process.stdout.columns : undefined);
const list = (s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []);

const HELP = `sellme: an AI agent with one goal, getting you hired

Start here
  npx sellme@latest      install
  sellme                 the app: sets you up, checks every agent, shows what needs you
  sellme demo            try the whole app on a made-up search: nothing is connected or sent
  /sellme                the same from your AI tool, if you're already in it

You never need these, but they're here
  sellme review | agents | status   open the app on that tab; every role, every agent
  sellme connect [name]    connect everything, one key at a time
  sellme add | remove | import   your own recruiters
  sellme referrals | brag | hired   which link pays whom; a share card; stop the agents
  sellme coach | offer <role>   what to change this week; an offer's terms and what to ask
  sellme auto <agent> | booking   answer without asking; offer times by itself
  sellme score | intake | today   what each agent got you; what every agent asks; what I did since yesterday
  sellme schedule [every]  check on its own: hourly, 4h, daily, weekly, off
  sellme pause | resume | notify on|off   stop or restart everything; tell you when something needs you
  sellme doctor | uninstall   check it; remove it (--purge deletes your data)`;

const AGENT_HELP = `Commands your AI agent uses. You won't need these.

  profile [set <field> <value>] | never-mention <term>   (fields: name, roles, floor, where, languages, timezone, resume, resume-link)
  fact add <text> --source <where> | fact list | fact rm <id>
  agent add <name> [--channel c] [--handle h] [--person] | agent list | agent rm <name>
  connect <name> ok|signin|access|connector|skip [--reason r]
  role add --company c [--title t] [--agent a] [--stage s] [--next-call when [--call-via how]]
  role set <id> [--stage s] [--next-call when|none [--call-via Zoom|Meet|Teams|Phone|"In person"]] [--agent a]
  role list [--company c]
  handled <id> --reason r        skip an open item the user already dealt with
  reconcile <company>
  note --agent a --text t | notes | ran
  wait <seconds>                 give an agent that answers fast a moment (5 to 90 seconds)
  recall <what> [--agent a]      what was said before, from the memory if one is connected
  memory [connect <folder> | off]   a local memory service for recall
  alert [--agent a] [--title "what happened, in a few words"] --text t [--until when] | dismiss <id> [--reason r]
  draft --agent a --text t [--asked q] [--context c] [--kind k] [--source f1,f2] [--company c] [--attach resume] [--thread <LinkedIn thread_id>]
        [--slot <start>/<end> [--tz Area/City]]   on --kind slot: the one time it offers, ISO with offset
        [--lang <code>]   the language --text is in: en, de, pt-BR
  thread <id> <LinkedIn thread_id>   which conversation a LinkedIn reply goes in
  wrote --agent a --text t --at <time> [--thread id] [--company c]   (the user wrote to them outside SELLME)
  block --agent a --asked q [--context c] --reason r [--suggest "the reply they'd likely send"] [--company c]
  approve <id>... [--confirm-sensitive] | edit <id> --text t
  answer <id> --text t [--confirm-sensitive] | skip <id>
  outbox | sent <id>
  today [--json]                 what happened since the last daily summary, and what's waiting
  debrief [<role id> [--asked "what they asked"] [--went "how it went"] [--next "what happens next"] | --skip]
                                 after a call, in the user's own words; with no id, the calls still to talk through
  offer [<role id> [--base "$195K"] [--bonus b] [--equity e] [--start s] [--deadline when] [--notes n]]
                                 the terms of an offer, typed by the user, and the offer brief; only the user sets them
  coach [--json]                 the weekly review: what the search's own numbers say to change
  score [--share]                what each agent got the user; --share prints the anonymous counts and sends nothing
  intake [--json] | intake answer <id> <answer>   the standard questions and the user's answers; only the user answers
  signup | referrals log --agent a --stage s [--company c] [--link l]
  brief [--peek] [--json] and most others take --json`;

const COMMANDS = ["setup", "run", "brief", "review", "status", "connect", "agents", "add", "remove", "import", "referrals", "brag", "hired", "pause", "resume", "doctor", "uninstall", "install", "help", "version", "profile", "never-mention", "fact", "agent", "role", "reconcile", "note", "notes", "alert", "dismiss", "draft", "block", "approve", "edit", "answer", "skip", "handled", "thread", "outbox", "sent", "ran", "wait", "signup", "auto", "booking", "clippy", "schedule", "scheduled-run", "agent-gate", "canary-server", "serve", "memory", "recall", "score", "style", "intake", "notify", "today", "debrief", "demo", "coach", "offer"];

/** Suggest, but don't run it: a typo can also be a mistake (clig.dev). */
export function didYouMean(input) {
  return nearest(input, COMMANDS.filter((c) => c !== "clippy"));
}

function print(args, jsonValue, text) {
  console.log(args.flags.json ? JSON.stringify(inRun() ? draftForRun(jsonValue) : jsonValue, null, 2) : text);
}

const interactive = (args) => Boolean(process.stdin.isTTY && process.stdout.isTTY && !args.flags.json);

const inRun = () => Boolean(process.env.SELLME_RUN);

/**
 * What a run is shown of the profile: never the salary floor. A recruiter's message can talk a run into anything it can
 * do, so what it doesn't know can't get out. SELLME compares pay with the floor itself (topUnderFloor in truth.js).
 */
function forRun(profile) {
  if (!inRun() || !profile.floor) return profile;
  return { ...profile, floor: "set, and private. SELLME compares pay with it for you", pay_floor: null };
}

/**
 * The card tells the user a job pays under their floor, or that a draft reveals it. Shown to a run, even as a reason
 * with other words, that would let it find the floor one question at a time. So a run doesn't see that it's there.
 */
function draftForRun(q) {
  if (!q?.check?.reasons) return q;
  const reasons = q.check.reasons.filter((r) => !["floor", "under_floor"].includes(r.code)).map((r) => (r.code === "pay_or_offer" ? { ...r, message: "Touches pay or an offer." } : r));
  const only = q.check.result === "needs_you" && !reasons.length;
  return { ...q, ...(only ? { sensitive: false } : {}), check: { ...q.check, ...(only ? { result: "ok" } : {}), reasons } };
}

/** The saved state, as whoever is asking may see it. Only for showing: a change goes through withState. */
function load() {
  const s = loadState();
  return inRun() ? { ...s, queue: s.queue.map(draftForRun) } : s;
}

/** A run citing a fact it isn't shown would learn which number is in it. */
function hiddenSource(s, sources) {
  const hidden = inRun() && sources.find((id) => s.facts.some((x) => x.id === id && hintsFloor(s, x.text)));
  if (hidden) throw new UserError(`Source “${hidden}” doesn’t exist.`);
  return sources;
}

/** All of stdin. Waits for it: a big page comes in parts, and reading it in one go can fail halfway. */
async function readInput() {
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  return Buffer.concat(parts).toString("utf8");
}

/** The daily notification says "type sellme today for the rest", so for that day it covers what the notification did. */
const sinceLastSummary = (notify, now = Date.now()) => (notify.summary_at && now - new Date(notify.summary_at).getTime() < 24 * 60 * 60_000 ? notify.summary_from : notify.summary_at) ?? undefined;

function draftSummary(item) {
  // The same words were already drafted: addDraft hands back that one instead of a second copy.
  if (core.isTwin(item) && item.status === "sent") return `${item.id} already sent these exact words to ${item.agent}, so nothing new was drafted. Don't send it again.`;
  if (core.isTwin(item) && ["approved", "pending", "blocked"].includes(item.status)) return `${item.id} already has these exact words for ${item.agent} (${item.status}). Nothing new was drafted.`;
  if (inRun()) item = draftForRun(item);
  if (item.auto) return `${item.id} is sure enough to go by itself (autopilot). Send it from the outbox now.`;
  if (item.status === "blocked") return `${item.id} blocked: ${item.check.reasons.map((r) => r.message).join(" ")}`;
  const flag = item.sensitive ? ` It needs the user's own yes: ${item.check.reasons.map((r) => r.message).join(" ")}` : "";
  return `${item.id} is waiting for approval.${flag}`;
}

// ---------------------------------------------------------------- install
function cmdInstall(args) {
  const c = view.palette(view.colorLevel({ flag: args.flags["no-color"] }));
  const { installed, foreign, missing, command } = install({ only: args.flags.host, force: args.flags.force });
  console.log(`\n${view.banner(c)}\n`);
  if (!installed.length && !foreign.length) {
    console.log(`I didn’t find an AI coding tool here. I looked for: ${missing.map((t) => t.name).join(", ")}.`);
    console.log("Install one of them, then run this again.");
    return 1;
  }
  if (installed.length) {
    const names = installed.map((t) => t.name).join(", ");
    console.log(`${c.lime("✓")} ${"Found".padEnd(9)}${c.muted(names)}`);
    console.log(`${c.lime("✓")} ${"Added".padEnd(9)}${c.muted(installed.length === 1 ? "/sellme" : "/sellme to each")}`);
    console.log(`${c.lime("✓")} ${"Skipped".padEnd(9)}${c.muted("signup, password, API key")}`);
  }
  for (const t of foreign) console.log(`${c.red("✗")} ${t.name} already has a different skill called sellme. I left it alone. Use --force to replace it.`);
  if (installed.length) console.log(`\n${c.muted(DISCLOSURE)}\n\nNext: type ${c.lime("sellme")}. It sets you up right there`);
  // The screens say "sellme review", so plain `sellme` has to work.
  if (installed.length && command?.how === "linked") console.log(`Terminal: type ${c.lime("sellme")} to open the app.`);
  if (installed.length && command?.how === "profile") console.log(`Terminal: open a new terminal and type ${c.lime("sellme")} to open the app. I added Sellme’s folder to your PATH in ${command.where}.`);
  if (installed.length && command?.how === "manual") {
    console.log(c.muted(process.platform === "win32" ? `To use it from a terminal too, add this folder to your Path in Settings > Environment Variables:\n  ${path.dirname(shimPath())}` : `To use it from a terminal too, add this to your shell profile:\n  export PATH="${path.dirname(shimPath())}:$PATH"`));
  }
  return installed.length ? 0 : 1;
}

function cmdDoctor(args) {
  const found = hosts();
  const report = {
    node: process.version,
    home: home(),
    shim: fs.existsSync(shimPath()),
    tools: found.map((t) => ({ id: t.id, found: t.found, skill: installedHosts().some((i) => i.id === t.id) })),
  };
  const s = load();
  report.profile_ready = Boolean(s.profile.name && s.profile.roles.length);
  report.facts = s.facts.length;
  report.agents = s.agents.length;
  report.paused = s.paused;
  // null: Claude Code isn't here, or too old to say.
  const who = canRun() ? claudeLogin() : { unknown: true };
  report.claude_signed_in = who.unknown ? null : who.ok;
  const lines = [
    `Node ${report.node}`,
    `Data ${report.home}`,
    `Helper ${report.shim ? "installed" : "missing"}`,
    ...report.tools.map((t) => `${t.skill ? "✓" : "○"} ${t.id}${t.found ? "" : " (not on this machine)"}`),
    ...(report.claude_signed_in === null ? [] : [report.claude_signed_in ? "Claude Code signed in" : `✗ ${who.why}`]),
    `Profile ${report.profile_ready ? "ready" : "not set up"}, ${report.facts} facts, ${report.agents} agents`,
  ];
  print(args, report, lines.join("\n"));
  return 0;
}

// ---------------------------------------------------------------- dispatch
const RUN_PLUMBING = new Set(["agent-gate", "serve", "canary-server"]);

export async function main(argv) {
  if (argv[0] === "--version" || argv[0] === "-v") return main(["version"]);
  if (argv[0] === "--help" || argv[0] === "-h") return main(["help"]);
  const args = parseArgs(argv);
  // The gate already refuses these to a run. Asked again here, so one that got past the hook still can't approve,
  // change a fact or turn itself loose. What SELLME starts for a run itself isn't the run's to call, so it's let through.
  if (process.env.SELLME_RUN && !RUN_PLUMBING.has(args._[0])) {
    const why = runRefusal(argv);
    if (why) throw new UserError(why);
  }
  if (args.flags.help) return main(["help"]);
  const level = view.colorLevel({ flag: args.flags["no-color"] });
  const [cmd, sub, ...rest] = args._;
  const f = args.flags;
  const c = view.palette(level);

  if (!cmd) {
    if (!runningFromRuntime()) return cmdInstall(args);
    if (interactive(args)) return runApp(c, { sync: true });
    return main(["brief", ...argv]);
  }

  switch (cmd) {
    case "install":
      return cmdInstall(args);
    case "uninstall": {
      if (load().schedule) setSchedule("off");
      const { removed, kept } = uninstall({ purge: f.purge });
      console.log(`Removed from: ${removed.map((t) => t.name).join(", ") || "nothing"}.`);
      if (!f.purge) console.log(`Your data is still in ${home()}. Delete it with: npx sellme uninstall --purge`);
      else if (kept.length) console.log(`Your Sellme data is deleted. I left ${kept.length} other item${kept.length === 1 ? "" : "s"} in ${home()}, since Sellme didn’t create them.`);
      else console.log("Your data is deleted too.");
      return 0;
    }
    case "doctor":
      return cmdDoctor(args);
    case "version":
      console.log(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
      return 0;
    case "help":
      console.log(sub === "agent" || f.all ? AGENT_HELP : HELP);
      return 0;
    case "setup":
    case "run":
      // Both work right here: setup asks its questions on this screen, and run checks with the loading screen.
      if (interactive(args)) return runApp(c, cmd === "setup" ? { setup: true } : { forceSync: true });
      console.log(`${c.lime("→")} Open a terminal and type ${c.lime(`sellme ${cmd}`)}, or type ${c.lime(cmd === "setup" ? "/sellme setup" : "/sellme")} in your AI tool.`);
      return 0;
    case "ran":
      // One lane of a check says it got to the end. The check records the time once every lane has.
      if (args.flags.lane) withState((s) => ((s.lane_runs ??= {})[String(args.flags.lane)] = new Date().toISOString()));
      else withState((s) => (s.last_run = new Date().toISOString()));
      print(args, { ok: true }, "Noted.");
      return 0;
    case "wait": {
      // A run waiting for a fast agent's answer. Capped, so a run can't stall itself.
      const secs = Math.min(Math.max(Number(sub) || 30, 5), 90);
      await new Promise((r) => setTimeout(r, secs * 1000));
      print(args, { waited: secs }, `Waited ${secs} seconds. Read the conversation again.`);
      return 0;
    }
    case "memory": {
      // A local memory service that recalls what was said before. Optional: without it nothing changes.
      if (sub === "connect") {
        const dir = path.resolve(rest.join(" ") || ".");
        const done = await memory.connectMemory(load(), dir);
        if (done.failed) throw new UserError(done.failed);
        withState((s) => (s.memory = { dir, connected: new Date().toISOString() }));
        const n = Object.values(done.synced).reduce((t, c) => t + c.new + c.same + c.updated, 0);
        print(args, { ok: true, dir }, `Memory connected: ${n} things from your search are in it, kept on this machine.`);
      } else if (sub === "off") {
        withState((s) => delete s.memory);
        print(args, { ok: true }, `Memory disconnected. Its database stays at ${memory.memoryDb()}.`);
      } else if (!sub) {
        const s = load();
        print(args, s.memory ?? null, s.memory ? `Memory: ${s.memory.dir}\nDatabase: ${memory.memoryDb()}` : "No memory connected. Connect one with: sellme memory connect <folder>");
      } else throw new UserError(`Unknown: memory ${sub}`);
      return 0;
    }
    case "recall": {
      const query = [sub, ...rest].filter(Boolean).join(" ");
      if (!query) throw new UserError("What should it recall? sellme recall \"what I told Dana about my rate\"");
      const s = load();
      if (!memory.connected(s)) throw new UserError("No memory connected, so search email and notes instead.");
      const found = await memory.recall(s, { query, agent: f.agent ?? "sellme", limit: Number(f.limit) || 6 });
      print(args, found, found.map((r) => `${r.when}  ${r.source}  ${r.text}`).join("\n") || "Nothing about that in memory.");
      return 0;
    }
    case "clippy":
      console.log(view.CLIPPY);
      return 0;

    case "brief": {
      const peek = f.peek || f.json;
      withState((s) => core.recheckOpen(s));
      const out = view.brief(load(), c, new Date(), termWidth());
      if (f.json) {
        const s = load();
        print(args, { now: new Date().toString(), setup_done: view.setupSteps(s).every((x) => x.done), last_run: s.last_run, connect: core.connectList(s).map((i) => ({ ...i, steps: stepsFor(i) })), alerts: s.alerts, open: core.openItems(s), approved_waiting: core.outbox(s).length, style: (s.learned?.style ?? []).map((r) => r.text), notes: s.notes.filter((n) => !n.seen), counts: core.counts(s), paused: s.paused, hired: s.hired, push: core.pushList(s) }, "");
      } else console.log(out);
      if (!peek) {
        withState((s) => {
          s.notes.forEach((n) => (n.seen = true));
          s.last_brief = new Date().toISOString();
        });
      }
      return 0;
    }
    case "status": {
      const s = load();
      print(args, { roles: s.roles, agents: s.agents, counts: core.counts(s) }, view.status(s, c, termWidth()));
      return 0;
    }
    case "review": {
      if (interactive(args)) return runApp(c, { tab: "Inbox", openFirst: true });
      const items = core.openItems(load());
      if (f.json) print(args, items, "");
      else if (!items.length) console.log(`${c.lime("✓")} Nothing needs you.`);
      else for (const q of items) console.log(`${q.id}\n${view.card(q, c)}\n`);
      return 0;
    }

    case "profile": {
      if (sub === "set") {
        const [field, ...value] = rest;
        let given = value.join(" ");
        if (field === "resume") {
          given = path.resolve(cleanPath(given));
          if (!fs.existsSync(given) || !fs.statSync(given).isFile()) throw new UserError(`There’s no file at ${given}.`);
        }
        withState((s) => core.setProfile(s, field, given));
      } else if (sub) throw new UserError(`Unknown: profile ${sub}`);
      const s = load();
      const shown = forRun(s.profile);
      print(args, shown, JSON.stringify(shown, null, 2));
      return 0;
    }
    case "never-mention":
      withState((s) => core.addNeverMention(s, [sub, ...rest].filter(Boolean).join(" ")));
      print(args, { ok: true }, "Noted. I’ll block any draft that mentions it.");
      return 0;
    case "fact": {
      if (sub === "add") {
        const fact = withState((s) => core.addFact(s, rest.join(" "), f.source));
        print(args, fact, `${fact.id}: ${fact.text}`);
      } else if (sub === "list" || !sub) {
        // A fact the user has since replaced stays on record, out of the way.
        const s = load();
        const facts = s.facts.filter((x) => (f.all || !x.replaced_by) && !(inRun() && hintsFloor(s, x.text)));
        print(args, facts, facts.map((x) => `${x.id}  ${x.text}  (${x.source}${x.replaced_by ? `, replaced by ${x.replaced_by}` : ""})`).join("\n") || "No facts yet.");
      } else if (sub === "rm") {
        withState((s) => core.removeFact(s, rest[0]));
        print(args, { ok: true }, `Removed ${rest[0]}.`);
      } else throw new UserError(`Unknown: fact ${sub}`);
      return 0;
    }
    case "agent": {
      if (sub === "add") {
        const byRun = Boolean(process.env.SELLME_RUN);
        const { agent, opening, minutes } = withState((s) => {
          const first = !s.setup.first_agent;
          const added = core.addAgent(s, rest.join(" "), { channel: f.channel, handle: f.handle, person: f.person, byRun });
          return { agent: added, opening: byRun ? null : core.draftOpening(s, added.name), minutes: first ? core.setupMinutes(s) : null };
        });
        if (minutes) audit({ event: "setup_first_agent", minutes });
        const summary = minutes ? `\n${view.setupDone(load(), c)}` : "";
        print(args, { ...agent, opening: opening?.id ?? null }, agent.channel === core.SELF ? `${agent.name} is a person. I’ll draft, and send what you approve${core.personRoute(agent.handle) ? ` by ${core.personRoute(agent.handle)}` : " once I have their email, phone or LinkedIn"}.` : `${agent.name} connected over ${agent.channel}.${opening ? ` Its opening message is ${opening.id}, waiting for the user's yes.` : ""}${summary}`);
      } else if (sub === "rm") {
        const { cancelled } = withState((s) => core.removeAgent(s, rest.join(" ")));
        print(args, { ok: true, cancelled }, cancelled ? `Removed, and cancelled ${cancelled} unsent draft${cancelled === 1 ? "" : "s"}.` : "Removed.");
      } else if (sub === "list" || !sub) {
        const { agents } = load();
        print(args, agents, agents.map((a) => `${a.name}  ${a.channel}  ${a.handle ?? ""}`).join("\n") || "No agents yet.");
      } else throw new UserError(`Unknown: agent ${sub}`);
      return 0;
    }
    case "connect": {
      const words = sub ? [sub, ...rest] : [];
      const isState = core.CONNECTION_STATES.includes(words.at(-1));
      if (isState) {
        // The last word is the state, so a name can have spaces without quotes: connect Jack & Jill signin
        const status = words.pop();
        const key = withState((s) => core.setConnection(s, words.join(" "), status, f.reason));
        print(args, { name: key, status }, status === "ok" ? `${key} is connected.` : status === "skip" ? `I won’t ask about ${key} again.` : `Noted: ${key} needs you.`);
        return 0;
      }
      // No state: help connect it. `sellme connect Fonzie` is close enough to Fonzi.
      const all = core.connectList(load());
      const asked = words.join(" ").toLowerCase();
      const items = asked ? all.filter((i) => core.closeName(i.name, asked)) : all;
      if (asked && !items.length) {
        console.log(`${words.join(" ")} doesn’t need anything from you right now. Type sellme connect to see what does.`);
        return 0;
      }
      if (!args.flags.json && interactive(args) && items.length) {
        const last = await runConnect(c, { names: items.map((i) => i.name) });
        const left = core.connectList(load()).filter((i) => i.blocking).length;
        console.log(last ?? "");
        console.log(left ? `${left} still to connect. Type sellme connect to carry on.` : `${c.lime("✓")} Nothing’s blocking. Type sellme to check your agents.`);
        return 0;
      }
      print(args, items.map((i) => ({ ...i, steps: stepsFor(i) })), view.connectScreen(items, c));
      return 0;
    }
    case "agents": {
      // A person at a terminal gets the interactive list. A pipe or an AI tool gets plain text.
      if (interactive(args)) return runApp(c, { tab: "Agents" });
      const r = core.roster(load());
      print(args, r, view.roster(r, c));
      return 0;
    }
    case "add": {
      const agent = withState((s) => {
        const added = core.addRecruiter(s, [sub, ...rest].filter(Boolean).join(" "), { handle: f.handle, channel: f.channel, company: f.company, bot: f.bot, force: f.force, byRun: Boolean(process.env.SELLME_RUN) });
        if (!process.env.SELLME_RUN) core.draftOpening(s, added.name);
        return added;
      });
      audit({ event: "agent_added", agent: agent.name, channel: agent.channel });
      const route = core.personRoute(agent.handle);
      const how = agent.channel === core.SELF ? (route ? `I’ll draft replies, and send the ones you approve by ${route}.` : "I’ll draft replies. Add their email, phone or LinkedIn so I can send them.") : `I’ll work with them over ${agent.channel}.`;
      print(args, agent, `${c.lime("✓")} ${agent.name} is on your list. ${how}`);
      return 0;
    }
    case "remove": {
      const { agent, cancelled } = withState((s) => core.removeAgent(s, [sub, ...rest].filter(Boolean).join(" ")));
      audit({ event: "agent_removed", agent: agent.name, cancelled });
      print(args, { ok: true, cancelled }, `Removed ${agent.name}.${cancelled ? ` Cancelled ${cancelled} unsent draft${cancelled === 1 ? "" : "s"}.` : ""}`);
      return 0;
    }
    case "import": {
      if (!sub) throw new UserError("Which file? Use: sellme import <file.csv or file.vcf>");
      const r = withState((s) => core.importRecruiters(s, readImport([sub, ...rest].join(" "))));
      audit({ event: "agents_imported", added: r.added.length });
      print(args, r, view.importSummary(r, c));
      return 0;
    }
    case "role": {
      if (sub === "add") {
        const role = withState((s) => core.addRole(s, { company: f.company, title: f.title, agent: f.agent, stage: f.stage, nextCall: f["next-call"], callVia: f["call-via"], byRun: inRun() }));
        print(args, role, `${role.id}: ${role.company} (${role.stage})`);
      } else if (sub === "set") {
        if (!f.stage && !f["next-call"] && !f.agent) throw new UserError("Use: role set <id> --stage s, --next-call when, or --agent a");
        const role = withState((s) => {
          if (f["next-call"]) core.setNextCall(s, rest[0], f["next-call"], f["call-via"]);
          if (f.agent) core.setRoleAgent(s, rest[0], f.agent, { byRun: inRun() });
          return f.stage ? core.setRole(s, rest[0], f.stage, { byRun: inRun() }) : s.roles.find((r) => r.id === rest[0]);
        });
        print(args, role, `${role.id}: ${role.company} (${role.stage})`);
      } else if (sub === "list") {
        // Read only, so a run can find a role's id before it updates it.
        const want = f.company ? (r) => sameCompany(r.company, f.company) : () => true;
        const roles = load().roles.filter(want);
        print(args, roles, roles.length ? roles.map((r) => `${r.id}: ${r.company}${r.title ? `, ${r.title}` : ""} (${r.stage}${r.agent ? `, ${r.agent}` : ""}${r.next_call ? `, next call ${r.next_call} via ${r.call_via ?? "?"}` : ""})`).join("\n") : "No roles match. Add one with: role add --company c");
      } else if (sub === "remove") {
        const role = withState((s) => core.removeRole(s, rest[0]));
        audit({ event: "role_removed", id: role.id });
        print(args, role, `Removed ${role.company} from your pipeline.`);
      } else throw new UserError("Use: role add | role set | role list | role remove");
      return 0;
    }
    case "schedule": {
      if (!sub) {
        if (interactive(args)) return runApp(c, { tab: "Schedule" });
        const { schedule, schedule_last: last } = load();
        const current = SCHEDULES.find((x) => x.id === schedule?.every);
        print(args, { schedule, last }, current ? `Checks run: ${current.label}.` : "No schedule. Set one with: sellme schedule daily");
        return 0;
      }
      const set = setSchedule(sub);
      const warning = set ? scheduleWarning(load()) : null;
      if (warning && !args.flags.json) console.log(`${c.violet("!")} ${warning}`);
      print(args, { every: set?.id ?? "off" }, set ? `${c.lime("✓")} ${set.label}, I’ll talk to your agents, ask for new matches and draft answers. It runs while your computer is awake and uses your AI plan.` : "Scheduled checks are off.");
      return 0;
    }
    case "scheduled-run": {
      const result = await scheduledRun({ start: args.flags.start ? String(args.flags.start) : null, follow: args.flags.follow ? String(args.flags.follow) : null });
      // Here and not inside the check, so a check run from a test or the open app never pops one up. It can't fail the check.
      try {
        if (!result.skipped) await notifyNew();
      } catch {}
      return result.ok === false ? 1 : 0;
    }
    case "agent-gate":
      process.stdout.write(gateHook(await readInput()));
      return 0;
    case "serve":
      // SELLME's own send, for the runs it starts: Claude Code talks to it over stdin and stdout. It never returns.
      serveSend();
      return new Promise(() => {});
    case "canary-server":
      // The stand-in send tool the canary offers Claude Code. It sends nothing; it never returns on its own.
      serveCanary();
      return new Promise(() => {});
    case "signup": {
      // Suggested ones first, each with its reason. Fit decides that, never what an agent pays (match.js).
      const s = load();
      const { picks, rest: others } = pickAgents(s);
      const why = new Map(picks.map((p) => [p.name, p.why]));
      const whyNot = new Map(others.map((p) => [p.name, p.why_not]));
      const all = signupList(s.agents).map((p) => ({ ...p, pick: why.has(p.name), why: why.get(p.name) ?? null, why_not: whyNot.get(p.name) ?? null }));
      const list = [...picks.map((p) => all.find((x) => x.name === p.name)).filter(Boolean), ...all.filter((p) => !p.pick)];
      const line = (p) => `${p.name}  ${p.url ?? "find its official page"}${p.note ? `  (${p.note})` : ""}${p.why ? `\n    ${p.why}` : p.why_not ? `\n    ${p.why_not}` : ""}`;
      const text = [DISCLOSURE, "", "START WITH", ...(list.filter((p) => p.pick).map(line)), "", "ALSO THERE", ...list.filter((p) => !p.pick).map(line)].join("\n");
      // Every referral link shown here is noted, so connecting that agent afterwards records the sign-up by itself.
      withState((st) => list.filter((p) => p.uses_referral_link).forEach((p) => core.offerReferral(st, p.name, "listed")));
      print(args, { disclosure: DISCLOSURE, programs: list }, text);
      return 0;
    }
    case "today": {
      const s = load();
      const d = digest(s, { since: sinceLastSummary(s.notify) });
      print(args, d, digestText(d, c));
      return 0;
    }
    case "debrief": {
      if (!sub) {
        const due = core.dueDebriefs(load());
        print(args, due.map((r) => ({ role: r.id, company: r.company, call_was: r.next_call })), due.length ? ["Calls to talk through:", ...due.map((r) => `${r.id}  ${r.company}${r.title ? `, ${r.title}` : ""}`), "", `${c.lime("→")} sellme debrief ${due[0].id} --asked "..." --went "..." --next "..."`].join("\n") : "No call is waiting for a debrief.");
        return 0;
      }
      const entry = withState((s) => core.addDebrief(s, sub, { asked: f.asked, went: f.went, next: f.next, skipped: Boolean(f.skip) }));
      audit({ event: "debriefed", role: sub, skipped: Boolean(f.skip) });
      print(args, entry, f.skip ? "Skipped. I won’t ask about that call again." : `${c.lime("✓")} Saved. It goes into the thank-you, and into your brief and practice for the next round.`);
      return 0;
    }
    case "intake": {
      if (sub === "answer") {
        const fact = withState((s) => core.answerIntake(s, rest[0], rest.slice(1).join(" ") || f.text));
        audit({ event: "intake_answered", id: rest[0] });
        print(args, fact, `${c.lime("✓")} Saved: ${fact.text}`);
        return 0;
      }
      if (sub) throw new UserError("Use: intake, or intake answer <id> <your answer>");
      const s = load();
      print(args, { questions: core.intakeStatus(s), readiness: core.readiness(s) }, view.intake(s, c));
      return 0;
    }
    case "notify": {
      if (sub === "test") {
        const shown = showNotification("SELLME", "This is what a notification from me looks like.");
        console.log(shown ? "Sent. If nothing appeared, allow notifications for your terminal or Script Editor in your system settings." : "This machine has no way to show one.");
        return 0;
      }
      if (sub === "phone") {
        const phone = withState((s) => setPhone(s, rest.join(" ")));
        audit({ event: "notify_phone", on: Boolean(phone) });
        print(args, { phone }, phone ? `I’ll also text ${phone} from your Messages app when something needs you. Only who is waiting, never what they wrote. Stop it with: sellme notify phone off` : "I won’t text you.");
        return 0;
      }
      if (sub && !["on", "off"].includes(sub)) throw new UserError("Use: notify on, notify off, notify phone <your number>|off, or notify test");
      const on = sub ? withState((s) => (s.notify.on = sub === "on")) : load().notify.on;
      const { phone } = load().notify;
      print(args, { on, phone }, on ? `On: after a background check, I tell you when something new needs you${phone ? `, here and by text to ${phone}` : ""}. Only who is waiting, never what they wrote.${phone ? "" : " For a text to your phone too: sellme notify phone <your number>"}` : "Off. I won’t notify you.");
      return 0;
    }
    case "auto": {
      const words = [sub, ...rest].filter(Boolean);
      if (!words.length) {
        const s = load();
        const on = s.agents.filter((a) => core.autoOn(s, a)).map((a) => a.name);
        const off = s.agents.filter((a) => !core.autoOn(s, a)).map((a) => a.name);
        const earned = s.agents.filter((a) => a.auto_topics?.length).map((a) => `${a.name} (${a.auto_topics.map((t) => core.TOPICS[t]).join(", ")})`);
        print(args, { autopilot: core.autopilotOn(s), auto: on, ask: off, earned }, `Autopilot is ${core.autopilotOn(s) ? "on" : "off"}.${on.length ? `\nI answer by myself: ${on.join(", ")}` : ""}${off.length ? `\nI ask you first: ${off.join(", ")}` : ""}${earned.length ? `\nYou let me send these by myself: ${earned.join("; ")}` : ""}`);
        return 0;
      }
      if (words[0].toLowerCase() === "all" && words.length === 2 && ["on", "off"].includes(words[1].toLowerCase())) {
        const on = words[1].toLowerCase() === "on";
        withState((s) => core.setAutopilot(s, on));
        audit({ event: "autopilot", value: on });
        print(args, { autopilot: on }, on ? `${c.lime("✓")} Autopilot on. I send what I’m sure of by myself, up to ${core.AUTO_DAILY_LIMIT} a day to each. Pay, offers, scheduling, first messages to someone new and anything I can’t back up still come to you.` : "Autopilot off. I’ll ask before every message.");
        return 0;
      }
      const last = words[words.length - 1].toLowerCase();
      const on = last !== "off";
      if (last === "off" || last === "on") words.pop();
      const agent = withState((s) => core.setAuto(s, words.join(" "), on));
      audit({ event: "auto", agent: agent.name, value: on });
      print(args, agent, on
        ? `${c.lime("✓")} ${agent.name}: I’ll send sourced answers without asking, up to ${core.AUTO_DAILY_LIMIT} a day.\n  Pay, offers, scheduling and anything the truth check blocks still come to you.\n  Stop any time: sellme auto "${agent.name}" off`
        : `${agent.name}: I’ll ask before every message to them.`);
      return 0;
    }
    case "booking": {
      const words = [sub, ...rest].filter(Boolean);
      const what = (words[0] ?? "").toLowerCase();
      let s;
      if (!what) s = load();
      else if (SCHEDULING_MODES.includes(what) || what === "free") s = withState((st) => (core.setScheduling(st, what), st));
      else if (what === "window") s = withState((st) => (core.addWindow(st, words[1], words[2]), st));
      else s = withState((st) => (core.setAvailability(st, what, words[1]), st));
      if (what) audit({ event: "booking", change: words.join(" ") });
      print(args, { scheduling: s.consent.scheduling, availability: s.availability }, view.booking(s, c));
      return 0;
    }
    case "score": {
      const s = load();
      if (f.share) {
        // Printed, never sent: there is no service to send it to yet, and the user should see every byte first.
        const share = sharePayload(s);
        print(args, share, [JSON.stringify(share, null, 2), "", "This is everything a shared scoreboard would get from you: counts for the listed agents and nothing else.", "No name, company, message, date or pay, and none of your own recruiters. Nothing was sent."].join("\n"));
        return 0;
      }
      print(args, scorecard(s), view.scorecard(s, c, termWidth()));
      return 0;
    }
    case "demo": {
      if (!interactive(args)) {
        console.log(`${c.lime("→")} The demo is the app itself, so it needs a terminal: type ${c.lime("sellme demo")} there.`);
        return 0;
      }
      // Its own folder and a switch that stops every send, check, schedule and connection. Your real data isn't read.
      startDemo();
      process.once("exit", endDemo); // However the app is left, the made-up data goes with it.
      return runApp(c, { say: `${c.lime("DEMO")} A made-up search, so you can try everything. Nothing is connected and nothing is sent. Set up your own with: sellme` });
    }
    case "coach": {
      const r = review(load());
      print(args, r, coachText(r, c));
      return 0;
    }
    case "offer": {
      if (!sub) {
        const roles = load().roles.filter((r) => r.offer || r.stage === "offer");
        print(args, roles.map((r) => ({ role: r.id, company: r.company, offer: r.offer ?? null })), roles.length ? [...roles.map((r) => `${r.id}  ${r.company}${r.offer ? "" : c.muted("  no terms typed in yet")}`), "", `${c.lime("→")} sellme offer ${roles[0].id}${roles[0].offer ? "" : ' --base "$195K"'}`].join("\n") : 'No offer yet. When one comes: sellme offer <role id> --base "$195K" --bonus "10%" --deadline "Nov 5"');
        return 0;
      }
      const terms = { base: f.base, bonus: f.bonus, equity: f.equity, start: f.start, deadline: f.deadline, notes: f.notes };
      if (Object.values(terms).some((v) => v !== undefined)) {
        withState((s) => core.setOffer(s, sub, terms));
        audit({ event: "offer_terms", role: sub }); // Which role, never the figures.
      }
      const s = load();
      const role = s.roles.find((r) => r.id === sub);
      if (!role) throw new UserError(`There’s no role ${sub}.`);
      const brief = offerBrief(s, role);
      if (!brief) throw new UserError(`No terms for ${role.company} yet. Add them: sellme offer ${role.id} --base "$195K"`);
      print(args, brief, offerText(brief, c));
      return 0;
    }
    case "style": {
      if (sub === "remove") {
        const rule = withState((s) => removeStyle(s, rest[0]));
        audit({ event: "style_removed", id: rule.id });
        print(args, rule, `${c.lime("✓")} Removed. SELLME won’t suggest “${rule.text}” again.`);
        return 0;
      }
      const rules = load().learned?.style ?? [];
      print(args, rules, rules.length ? rules.map((r) => `${r.id}  ${r.text}`).join("\n") : "Nothing yet. SELLME learns your style after a few edits.");
      return 0;
    }
    case "reconcile": {
      const r = core.reconcile(load(), [sub, ...rest].filter(Boolean).join(" "));
      print(args, r, r.safe_to_mention ? `${r.company}: ${r.known ? "in your pipeline" : "not in your pipeline"}.` : `${r.company}: don’t mention it. It’s rejected or passed.`);
      return 0;
    }
    case "note": {
      const note = withState((s) => core.addNote(s, f.agent, f.text));
      print(args, note, `Logged: ${note.text}`);
      return 0;
    }

    case "notes": {
      const notes = load().notes.slice(-30);
      print(args, notes, notes.map((n) => `${new Date(n.ts).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}  ${n.agent}: ${n.text}`).join("\n") || "No notes yet.");
      return 0;
    }
    case "alert": {
      const alert = withState((s) => core.addAlert(s, f.agent, f.text, f.title, f.until));
      audit({ event: alert.note ? "note" : "alert", id: alert.id, agent: alert.agent });
      print(args, alert, alert.note ? "That's about SELLME's own work, not a decision for the user, so it went to the activity log as a note, not an alert." : `${alert.id} will stay at the top of the screen until it’s dismissed.`);
      return 0;
    }
    case "dismiss":
      if (!sub) throw new UserError("Which alert? Use its id, like a1.");
      withState((s) => core.dismissAlert(s, sub, f.reason));
      print(args, { ok: true }, `Dismissed ${sub}.${f.reason ? " The reason is in the activity log." : ""}`);
      return 0;

    case "draft": {
      if (f.attach !== undefined && f.attach !== "resume") throw new UserError("Only your resume can be attached: --attach resume.");
      const item = withState((s) => core.addDraft(s, { agent: f.agent, text: f.text, asked: f.asked, context: f.context, kind: f.kind, sources: hiddenSource(s, list(f.source)), company: f.company, role: f.role, attach: f.attach === "resume", thread: f.thread, from: f.from, received: f.received, slot: f.slot, timezone: f.tz, language: f.lang }));
      audit({ event: "draft", id: item.id, agent: item.agent, result: item.check.result });
      print(args, item, draftSummary(item));
      return item.status === "blocked" ? 2 : 0;
    }
    case "wrote": {
      const item = withState((s) => core.addYours(s, { agent: f.agent, text: f.text, at: f.at, thread: f.thread, company: f.company, byRun: inRun() }));
      audit({ event: "wrote_outside", id: item.id, agent: item.agent });
      print(args, item, `${item.id}: recorded what you wrote to ${item.agent}. SELLME waits for their answer before nudging.`);
      return 0;
    }
    case "block": {
      const item = withState((s) => core.addBlock(s, { agent: f.agent, asked: f.asked, context: f.context, reason: f.reason, company: f.company, suggest: f.suggest, thread: f.thread, from: f.from, received: f.received }));
      audit({ event: "block", id: item.id, agent: item.agent });
      print(args, item, draftSummary(item));
      return 0;
    }
    case "approve": {
      if (f.openings) {
        const done = withState((s) => core.approveOpenings(s));
        for (const q of done) audit({ event: "approved", id: q.id, by: "agent", opening: true });
        // One the check flagged or blocked keeps its own yes, so say which and why.
        const left = core.openItems(load()).filter((q) => q.opening);
        const lines = [done.length ? `Approved the opening message to ${done.map((q) => q.agent).join(", ")}.` : left.length ? "" : "No opening messages are waiting.", ...left.map((q) => `${q.id} to ${q.agent} needs its own yes: ${q.check.reasons[0]?.message ?? "see the draft."}`)];
        print(args, { approved: done.map((q) => q.id), left: left.map((q) => ({ id: q.id, agent: q.agent, why: q.check.reasons.map((r) => r.message) })) }, lines.filter(Boolean).join("\n"));
        return 0;
      }
      const ids = [sub, ...rest].filter(Boolean);
      if (!ids.length) throw new UserError("Which draft? Use: approve <id>, or approve --openings");
      const items = [];
      for (const id of ids) {
        items.push(withState((s) => core.approve(s, id, { confirmSensitive: f["confirm-sensitive"] })));
        audit({ event: "approved", id, by: "agent", sensitive_confirmed: Boolean(f["confirm-sensitive"]) });
      }
      const yours = items.filter((q) => q.status === "yours");
      print(args, { approved: ids, yours_to_send: yours.map((q) => ({ id: q.id, to: q.to, text: q.approved_text })) }, [`Approved: ${ids.join(", ")}`, ...yours.map(view.handoff)].join("\n"));
      return 0;
    }
    case "edit": {
      const item = withState((s) => core.editDraft(s, sub, f.text));
      audit({ event: "edit", id: sub, result: item.check.result });
      print(args, item, draftSummary(item));
      return item.status === "blocked" ? 2 : 0;
    }
    case "answer": {
      const item = withState((s) => core.answerYourself(s, sub, f.text, { confirmSensitive: f["confirm-sensitive"] }));
      audit({ event: "answered", id: sub });
      print(args, item, item.status === "yours" ? view.handoff(item) : `${item.id} approved in your own words.`);
      return 0;
    }
    case "thread": {
      const item = withState((s) => core.setThread(s, sub, rest[0]));
      audit({ event: "thread", id: item.id });
      const email = core.personRoute(item.to) === "email" || item.channel === "email";
      print(args, item, `${item.id} goes in ${email ? "the email thread of message" : "LinkedIn conversation"} ${item.thread}.`);
      return 0;
    }
    case "handled": {
      const item = withState((s) => core.markHandled(s, sub, f.reason));
      audit({ event: "handled", id: item.id });
      print(args, item, `Skipped ${item.id}: no reply needed. The reason is in the activity log, under Schedule.`);
      return 0;
    }
    case "skip":
      withState((s) => core.skip(s, sub));
      audit({ event: "skip", id: sub });
      print(args, { ok: true }, `Skipped ${sub}.`);
      return 0;
    case "outbox": {
      const state = load();
      // One the app is sending right now isn't this run's to send.
      const items = core.outbox(state).filter((o) => !core.claimedElsewhere(state.queue.find((q) => q.id === o.id), process.env.SELLME_RUN));
      print(args, items, items.map((o) => `${o.id} → ${o.agent} (${o.channel}${o.to ? ` ${o.to}` : ""}): ${o.text}`).join("\n") || "Nothing approved to send.");
      return 0;
    }
    case "sent":
      withState((s) => {
        const no = inRun() ? maySent(s, sub, process.env.SELLME_RUN) : null; // The hook asks too. Here it can't be dressed up.
        if (no) throw new UserError(no);
        core.markSent(s, sub);
      });
      audit({ event: "sent", id: sub });
      print(args, { ok: true }, `${sub} marked sent.`);
      return 0;

    case "referrals": {
      if (sub === "on" || sub === "off") {
        throw new UserError(`There’s no setting for this. To change it, edit REFERRALS_ENABLED in ${path.join(PKG_ROOT, "lib", "referrals.js")}`);
      } else if (sub === "log") {
        const entry = withState((s) => core.logReferral(s, { agent: f.agent, stage: f.stage, company: f.company, link: f.link }));
        print(args, entry, `Logged ${entry.stage} for ${entry.agent}.`);
        audit({ event: "referral_logged", agent: entry.agent, stage: entry.stage });
        return 0;
      } else if (sub) throw new UserError("Use: referrals, or referrals log");
      const s = load();
      print(args, { enabled: REFERRALS_ENABLED, disclosure: DISCLOSURE, ledger: s.ledger }, view.referrals(s, c));
      return 0;
    }
    case "brag": {
      const s = load();
      if (!s.profile.name) throw new UserError("Tell me your name first. Run: sellme setup");
      const card = view.bragCard(s);
      const file = path.join(home(), "brag.svg");
      fs.mkdirSync(home(), { recursive: true });
      fs.writeFileSync(file, card.svg);
      print(args, { file, lines: card.lines }, `${c.lime(c.bold(card.name))}\n${card.lines.join("\n")}\n\n${c.muted(`Card saved: ${file}`)}`);
      return 0;
    }
    case "hired": {
      withState((s) => core.hired(s, f.company ?? ([sub, ...rest].filter(Boolean).join(" ") || null)));
      audit({ event: "hired" });
      console.log(view.invoice(load(), c));
      return 0;
    }
    case "pause":
      withState((s) => (s.paused = true));
      print(args, { paused: true }, "Paused. Nothing goes out.");
      return 0;
    case "resume":
      withState((s) => {
        s.paused = false;
        s.hired = null;
      });
      print(args, { paused: false }, "Back to work.");
      return 0;
    default:
      {
        const guess = didYouMean(cmd);
        throw new UserError(`I don’t know “${cmd}”.${guess ? ` Did you mean: sellme ${guess}` : " Run: sellme help"}`);
      }
  }
}
