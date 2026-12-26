// "Check my agents every day": the computer's own scheduler starts `sellme scheduled-run`. launchd on a Mac,
// Task Scheduler on Windows, cron on Linux. Nothing runs in the background between checks.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RUN_TIMEOUT_MS, canRun, claudeLogin, claudeVersion, entryPoint, researchPrep, runAgent } from "./agent.js";
import { canReadMessages } from "./connect.js";
import { BRIEF_VERSION, SELF, addAlert, addNote, dismissAlert, notePaused, outbox, pausedWhy, personRoute, savePrep, setConnection } from "./core.js";
import { ensureCanary } from "./canary.js";
import { span } from "./insights.js";
import { learnFromEdits } from "./learn.js";
import { lockHolder, takeLock } from "./lock.js";
import { LINKEDIN, linkedinOut, saysSignedOut, withLinkedin } from "./linkedin.js";
import { recall } from "./memory.js";
import { dueBriefs } from "./prep.js";
import { UserError, audit, home, isDemo, load, withState } from "./store.js";

export const SCHEDULES = [
  { id: "hourly", label: "Every hour", cron: "0 * * * *", calendar: [{ Minute: 0 }], windows: ["/SC", "HOURLY", "/MO", "1", "/ST", "00:00"] },
  { id: "4h", label: "Every 4 hours", cron: "0 */4 * * *", calendar: [0, 4, 8, 12, 16, 20].map((Hour) => ({ Hour, Minute: 0 })), windows: ["/SC", "HOURLY", "/MO", "4", "/ST", "00:00"] },
  { id: "daily", label: "Every day at 9 AM", cron: "0 9 * * *", calendar: [{ Hour: 9, Minute: 0 }], windows: ["/SC", "DAILY", "/ST", "09:00"] },
  { id: "weekly", label: "Every Monday at 9 AM", cron: "0 9 * * 1", calendar: [{ Weekday: 1, Hour: 9, Minute: 0 }], windows: ["/SC", "WEEKLY", "/D", "MON", "/ST", "09:00"] },
];

const LABEL = "sellme.run";
const CRON_MARK = "# Added by Sellme";
const WINDOWS_TASK = "Sellme Check";
const LOG_KEEP_BYTES = 200_000;
const plistPath = () => path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const logPath = () => path.join(home(), "schedule.log");
const lockPath = () => path.join(home(), "schedule.lock");

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const dict = (o) => `<dict>${Object.entries(o).map(([k, v]) => `<key>${xml(k)}</key>${typeof v === "number" ? `<integer>${v}</integer>` : `<string>${xml(v)}</string>`}`).join("")}</dict>`;

/** launchd starts programs with almost no PATH, so the run has to carry the one that finds Claude Code. */
export function plistFor(schedule, { node = process.execPath, entry = entryPoint(), env = process.env } = {}) {
  const vars = { PATH: env.PATH ?? "", HOME: os.homedir(), SELLME_HOME: home() };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(entry)}</string><string>scheduled-run</string></array>
<key>EnvironmentVariables</key>${dict(vars)}
<key>StartCalendarInterval</key><array>${schedule.calendar.map(dict).join("")}</array>
<key>WorkingDirectory</key><string>${xml(home())}</string>
</dict></plist>
`;
}

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function cronLine(schedule, { node = process.execPath, entry = entryPoint(), env = process.env } = {}) {
  const command = `PATH=${sh(env.PATH ?? "")} SELLME_HOME=${sh(home())} ${sh(node)} ${sh(entry)} scheduled-run`;
  return `${schedule.cron} ${command.replace(/%/g, "\\%")} ${CRON_MARK}`; // cron reads a bare % as the end of the line.
}

const domain = () => `gui/${process.getuid?.() ?? 0}`;

function applyMac(schedule, run) {
  const before = schedule && fs.existsSync(plistPath()) ? fs.readFileSync(plistPath(), "utf8") : null;
  run("launchctl", ["bootout", `${domain()}/${LABEL}`]); // Fine if it wasn't loaded.
  if (!schedule) {
    fs.rmSync(plistPath(), { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(plistPath()), { recursive: true });
  fs.writeFileSync(plistPath(), plistFor(schedule), { mode: 0o600 });
  const loaded = run("launchctl", ["bootstrap", domain(), plistPath()]);
  if (loaded.status !== 0) {
    if (before) {
      fs.writeFileSync(plistPath(), before, { mode: 0o600 });
      if (run("launchctl", ["bootstrap", domain(), plistPath()]).status === 0) throw new UserError("Your Mac wouldn’t take the new schedule, so the one you had stays.");
    }
    fs.rmSync(plistPath(), { force: true });
    throw Object.assign(new UserError("Your Mac wouldn’t take the schedule, so nothing is set."), { unset: true });
  }
}

function applyLinux(schedule, run) {
  const now = run("crontab", ["-l"]);
  // Only "no crontab" means there's nothing to keep. After any other failure, saving would wipe the user's own jobs.
  if (now.status !== 0 && !/no crontab|no such file|can't open/i.test(String(now.stderr ?? ""))) throw new UserError("cron wouldn’t show your current jobs, so I changed nothing.");
  const kept = (now.status === 0 ? String(now.stdout) : "").split("\n").filter((l) => l && !l.includes(CRON_MARK));
  const next = [...kept, ...(schedule ? [cronLine(schedule)] : [])];
  const saved = run("crontab", ["-"], `${next.join("\n")}\n`);
  if (saved.status !== 0) throw new UserError("cron wouldn’t take the schedule, so nothing changed.");
}

/** Task Scheduler has no place for environment settings, and limits a command's length, so a small file holds them. */
export function windowsScript({ node = process.execPath, entry = entryPoint(), env = process.env } = {}) {
  const value = (v) => String(v ?? "").replace(/%/g, "%%");
  return ["@echo off", "chcp 65001 >nul", `set "PATH=${value(env.PATH)}"`, `set "SELLME_HOME=${value(home())}"`, `"${value(node)}" "${value(entry)}" scheduled-run`, ""].join("\r\n");
}

const windowsScriptPath = () => path.join(home(), "scheduled-run.cmd");

/** conhost --headless, so an hourly check doesn't open a window that closing would kill. */
export const windowsTaskArgs = (schedule, script) => ["/Create", "/TN", WINDOWS_TASK, "/F", ...schedule.windows, "/TR", `conhost.exe --headless cmd.exe /c "${script}"`];

function applyWindows(schedule, run) {
  if (!schedule) {
    run("schtasks", ["/Delete", "/TN", WINDOWS_TASK, "/F"]); // Fine if there wasn't one.
    fs.rmSync(windowsScriptPath(), { force: true });
    return;
  }
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  const had = fs.existsSync(windowsScriptPath());
  fs.writeFileSync(windowsScriptPath(), windowsScript(), { mode: 0o600 });
  // /F replaces the task that's there, and a refusal leaves it as it was.
  if (run("schtasks", windowsTaskArgs(schedule, windowsScriptPath())).status !== 0) {
    if (!had) fs.rmSync(windowsScriptPath(), { force: true });
    throw new UserError("Task Scheduler wouldn’t take the schedule, so nothing changed.");
  }
}

const realRun = (bin, args, input) => spawnSync(bin, args, { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });

/** @param id one of SCHEDULES, or "off" @returns the schedule now in force, or null */
export function setSchedule(id, { platform = process.platform, run = realRun, envPath = process.env.PATH } = {}) {
  if (isDemo()) throw new UserError("This is the demo, so nothing is scheduled. Set it up for real with: sellme setup");
  const schedule = id === "off" ? null : SCHEDULES.find((s) => s.id === id);
  if (id !== "off" && !schedule) throw new UserError(`Use one of: ${SCHEDULES.map((s) => s.id).join(", ")}, off.`);
  if (schedule && !canRun(envPath)) throw new UserError("Scheduled checks need Claude Code on this machine. Codex can’t run them yet, because SELLME can’t hold it to your approvals.");
  if (platform === "darwin") {
    try {
      applyMac(schedule, run);
    } catch (err) {
      // The old one is gone too, so the app mustn't go on showing it.
      if (err.unset) withState((s) => (s.schedule = null));
      throw err;
    }
  }
  else if (platform === "win32") applyWindows(schedule, run);
  else if (platform === "linux") applyLinux(schedule, run);
  else throw new UserError("Scheduled checks work on a Mac, Windows or Linux.");
  withState((s) => {
    s.schedule = schedule ? { every: schedule.id, set_at: new Date().toISOString() } : null;
    s.schedule_chosen = true; // Off on purpose stays off.
  });
  audit({ event: "schedule", every: schedule?.id ?? "off" });
  return schedule;
}

/**
 * A job the Mac starts by itself doesn't get the access your terminal has, so it can't read Messages until
 * these programs have Full Disk Access. Sellme can't grant that, and shouldn't be able to.
 */
export function scheduleWarning(state, { platform = process.platform, node = process.execPath } = {}) {
  if (platform === "win32") return "Windows only starts these checks while your computer is plugged in. To change that, open the “Sellme Check” task in Task Scheduler.";
  if (platform !== "darwin") return null;
  const texting = state.agents.filter((a) => a.channel === "imessage").map((a) => a.name);
  if (!texting.length) return null;
  return `Scheduled checks can’t read ${texting.join(", ")} until you allow it: System Settings > Privacy & Security > Full Disk Access, then add ${node} and the Python that uv uses. Checks you start yourself aren’t affected.`;
}

/** @returns when the check that's running now started, or null if none is */
export const runActive = () => lockHolder(lockPath())?.ts ?? null;

// The people the user writes to themselves come first: their texts, LinkedIn and email. Agent sites and apps follow.
const PEOPLE_FIRST = ["texts", "linkedin", "email"];

function writeLog(text) {
  let old = "";
  try {
    old = fs.readFileSync(logPath(), "utf8").slice(-LOG_KEEP_BYTES);
  } catch {
    // First run.
  }
  fs.writeFileSync(logPath(), `${old}\n--- ${new Date().toISOString()}\n${text}\n`, { mode: 0o600 });
}

const FOLLOW_TIMEOUT_MS = 8 * 60_000; // A few rounds of a minute each, with room to read and write.

// LinkedIn counts every sign-in and page load, so it's read a few times a day, not every check. A reply the user approved
// goes out from the app at once, and a freshly connected agent is read right away.
export const LINKEDIN_EVERY_MS = 3 * 60 * 60_000;
function linkedinDue(state, start, now) {
  if (linkedinOut(state)) return start === LINKEDIN; // Signed out: reading it again only opens another sign-in window.
  const route = (a) => (a.channel === SELF ? personRoute(a.handle) : a.channel);
  const mine = state.agents.filter((a) => route(a) === "linkedin");
  if (start && mine.some((a) => a.name === start)) return true;
  if (outbox(state).some((o) => o.channel === "linkedin")) return true;
  const last = state.lane_runs?.linkedin;
  return !last || now - new Date(last).getTime() >= LINKEDIN_EVERY_MS;
}

const LANES = [
  { id: "websites", label: "the agents on websites, in Chrome", chrome: true, has: (r) => r === "browser" },
  { id: "email", label: "email: agents that write by email, and recruiters writing to the user's inbox", has: (r) => r === "email", always: () => true },
  { id: "texts", label: "texts: agents on iMessage, and recruiters texting the user", has: (r) => r === "imessage", always: (platform) => platform === "darwin" },
  { id: "linkedin", label: "LinkedIn messages: recruiters writing to the user there", chrome: true, has: (r) => r === "linkedin", always: () => true },
  { id: "apps", label: "agents with their own app, through their tools", has: (r) => r === "mcp" },
];

/**
 * One check, split by channel so every channel is read at the same time. Each lane is its own run, with only
 * its own contacts, and records its own finish.
 * @param start an agent that was just connected: its lane opens that conversation first
 */
/**
 * @param texts whether this process can read Messages: without it the texts lane can only fail, so it's left out
 * @param follow an agent SELLME just wrote to: only its lane, only it, staying for its answer
 */
export function checkLanes(state, { start = null, platform = process.platform, texts = true, follow = null, now = Date.now() } = {}) {
  const route = (a) => (a.channel === SELF ? personRoute(a.handle) : a.channel);
  // A follow-up or a just-connected agent is one conversation, not a check: only its lane, only it.
  const target = follow ?? start;
  const only = target ? state.agents.find((a) => a.name.toLowerCase() === String(target).toLowerCase()) : null;
  if (target && !only) return [];
  if (only && pausedWhy(only.name)) return [];
  // An agent the catalog has paused is left out, so a site that's down doesn't fail the check every hour.
  return LANES.map((lane) => ({ ...lane, agents: state.agents.filter((a) => (!only || a === only) && lane.has(route(a)) && !pausedWhy(a.name)).map((a) => a.name) }))
    .filter((lane) => lane.agents.length || (!only && lane.always?.(platform)))
    .filter((lane) => lane.id !== "texts" || texts)
    .filter((lane) => lane.id !== "linkedin" || (only ? !linkedinOut(state) : linkedinDue(state, start, now)))
    .map((lane) => ({
      id: lane.id,
      chrome: Boolean(lane.chrome),
      prompt: [
        "/sellme run unattended",
        "",
        "This run is one lane of a check. Other runs cover the other channels at the same time.",
        `Your lane: ${lane.label}.`,
        `Your contacts: ${lane.agents.length ? lane.agents.join(", ") : "none yet, so look for recruiters who wrote"}.`,
        only ? `Only ${only.name}: send its approved outbox items, read, sort and answer. Leave every other agent and channel alone.` : "Do every step of the run for this lane only: send its approved outbox items, read, find new people who wrote here, sort, and push. Leave every other agent and channel alone.",
        ...(start && only ? [`${only.name} was just connected: open that conversation. If it has no way to take a message, say so in a note and stop.`] : []),
        ...(follow && only
          ? [
              `This is a follow-up, not a full check: SELLME just wrote to ${only.name}, and it usually answers within a minute. Stay in that one conversation.`,
              `Read it. If ${only.name} hasn't answered yet, run \`sellme wait 45\` and read again, twice at most. When it answers, handle it as in the run (draft, send what's approved, note what's new). If that sends something, stay for the next answer the same way, up to three rounds in all. Then stop.`,
            ]
          : []),
        ...(lane.chrome ? ["Chrome: use one tab for the whole run, navigating it from site to site. A site that doesn't load or answer within a couple of tries gets skipped, never waited on. Close the tab before you finish, even when stopping early."] : []),
        ...(lane.id === "linkedin" ? ["LinkedIn is rate-limited per sign-in. Read the inbox once, open a conversation only when it has something new, never repeat a call, open a conversation in Chrome only to read a file someone sent in it (its one tab, closed at the end), and finish with mcp__linkedin__close_session. If LinkedIn asks for a sign-in, or a call fails with a login or redirect error, stop at once: don't call it again, don't wait for the sign-in, and run \`sellme connect LinkedIn signin\`."] : []),
        only ? "It isn't a check, so don't run `sellme ran`." : `To finish, run \`sellme ran --lane ${lane.id}\` instead of \`sellme ran\`.`,
      ].join("\n"),
    }));
}

const BRIEFS_PER_CHECK = 2;

/** Writes the brief for each call in the next day, so it's already there when the user presses p. */
export async function prepareBriefs({ runner = runAgent, signal, today = new Date() } = {}) {
  const written = [];
  for (const { id } of dueBriefs(load(), today).slice(0, BRIEFS_PER_CHECK)) {
    if (signal?.aborted) break;
    const state = withState((s) => {
      const r = s.roles.find((x) => x.id === id);
      if (r) r.prep_tried = { for_call: r.next_call, at: today.toISOString(), v: BRIEF_VERSION };
      return s;
    });
    const role = state.roles.find((r) => r.id === id);
    if (!role) continue; // Deleted while the one before it was being written.
    const recalled = await recall(state, { query: `${role.company} ${role.title ?? ""}`.trim(), agent: role.agent ?? undefined, signal, limit: 8 });
    const result = await researchPrep(state, role, [], { signal, recalled, runner });
    if (!result.say) continue;
    withState((s) => {
      if (!s.roles.some((r) => r.id === id)) return; // Deleted while this was being written.
      savePrep(s, id, result.say, role.next_call);
      addNote(s, role.agent ?? "SELLME", `Brief ready for ${role.company}, call in ${span(new Date(role.next_call) - today)}`);
    });
    audit({ event: "prepped", id, by: "ahead" });
    written.push(id);
  }
  return written;
}

/** One lane's run. Only the LinkedIn lane may use the LinkedIn tool, and only while no send is using it. */
async function runLane(lane, { runner, signal, timeout }) {
  if (lane.id !== "linkedin") return runner(lane.prompt, { timeout, signal, chrome: lane.chrome });
  const result = await withLinkedin(() => runner(lane.prompt, { timeout, signal, chrome: lane.chrome, linkedin: true }), { signal, wait: 10 * 60_000 });
  if (result.busy) return { ok: false, output: "", failed: "LinkedIn was busy sending, so this check left it for next time" };
  if (!result.stopped && saysSignedOut(`${result.output ?? ""} ${result.failed ?? ""}`)) {
    withState((s) => {
      if (!linkedinOut(s)) setConnection(s, LINKEDIN, "signin", "LinkedIn signed SELLME out. Sign in once, and SELLME uses LinkedIn again");
    });
  }
  return result;
}

/** One check, as the scheduler or "Run a check now" starts it. @returns a short result */
const GATE_ALERT = "Background checks are off";
const SIGNIN_ALERT = "Claude Code is signed out";

/** No unattended run starts until the canary proves the gate refuses an unapproved message. */
async function provenGate(prove, { runner, signal }) {
  const proof = await prove({ runner, signal, entry: entryPoint(), version: claudeVersion() });
  withState((s) => {
    const open = (s.alerts ?? []).find((a) => a.title === GATE_ALERT);
    if (proof.ok && open) dismissAlert(s, open.id, "the check that stops unapproved messages works again");
    if (!proof.ok && !open) addAlert(s, null, proof.why, GATE_ALERT);
  });
  if (!proof.ok) {
    writeLog(`[gate] ${proof.why}`);
    audit({ event: "canary", ok: false });
    withState((s) => {
      s.schedule_last = { at: new Date().toISOString(), ok: false, why: proof.why };
    });
  } else if (!proof.cached) audit({ event: "canary", ok: true });
  return proof.ok;
}

/** Signed out, nothing can run: say that once, instead of a canary that can't prove anything and lanes that fail. */
function signedIn(login) {
  const who = login();
  withState((s) => {
    const open = (s.alerts ?? []).find((a) => a.title === SIGNIN_ALERT);
    if (who.ok && open) dismissAlert(s, open.id, "Claude Code is signed in again");
    if (!who.ok && !open) addAlert(s, null, `${who.why}. Background checks wait until then.`, SIGNIN_ALERT);
    if (!who.ok) s.schedule_last = { at: new Date().toISOString(), ok: false, why: who.why };
  });
  if (!who.ok) {
    writeLog(`[sign-in] ${who.why}`);
    audit({ event: "signed_out" });
  }
  return who.ok;
}

/** @param prove the canary; tests that bring their own runner bring their own proof too */
/** @param login whether Claude Code is signed in; the same goes for it */
export async function scheduledRun({ runner = runAgent, signal, start = null, follow = null, platform = process.platform, texts = platform !== "darwin" || canReadMessages(), prove = ensureCanary, login = () => claudeLogin() } = {}) {
  if (load().paused) {
    writeLog("Paused, so I skipped this check.");
    return { skipped: "paused" };
  }
  // Only one check at a time. A slow hourly one mustn't pile up on the next.
  const release = takeLock(lockPath());
  if (!release) return { skipped: "already running" };
  try {
    if (!signedIn(login)) return { skipped: "signed out", ok: false, why: load().schedule_last?.why };
    if (!(await provenGate(prove, { runner, signal }))) return { skipped: "gate", ok: false, why: load().schedule_last?.why };
    const began = new Date().toISOString();
    withState((s) => notePaused(s));
    const lanes = checkLanes(load(), { start, platform, texts, follow });
    const go = (lane) => runLane(lane, { runner, signal, timeout: follow ? FOLLOW_TIMEOUT_MS : RUN_TIMEOUT_MS });
    const first = lanes.filter((lane) => PEOPLE_FIRST.includes(lane.id));
    const people = await Promise.all(first.map(go));
    const rest = lanes.filter((lane) => !first.includes(lane));
    const agents = signal?.aborted ? rest.map(() => ({ ok: false, stopped: true })) : await Promise.all(rest.map(go));
    const results = lanes.map((lane) => (first.includes(lane) ? people[first.indexOf(lane)] : agents[rest.indexOf(lane)]));
    if (follow) {
      // One conversation, not a check: it doesn't count as the hourly check having run.
      writeLog(`[follow ${follow}] ${results[0]?.output || results[0]?.failed || "(nothing to follow)"}`);
      audit({ event: "followed", agent: follow, ok: Boolean(results[0]?.ok) });
      return { followed: follow, ok: Boolean(results[0]?.ok) };
    }
    if (start) {
      // Tried once, whatever came of it: an agent with no chat would otherwise be "just connected" forever, and
      // every app open would start its run again.
      withState((s) => {
        const agent = s.agents.find((a) => a.name.toLowerCase() === String(start).toLowerCase());
        if (agent) delete agent.intro;
      });
      writeLog(`[connected ${start}] ${results[0]?.output || results[0]?.failed || "(no lane for it)"}`);
      audit({ event: "opened", agent: start, ok: Boolean(results[0]?.ok) });
      return { opened: start, ok: Boolean(results[0]?.ok) };
    }
    const left = !texts && checkLanes(load(), { platform }).some((l) => l.id === "texts");
    // A whole AI run every hour just to find Messages locked again helps nobody. Say it here instead.
    const skipped = left ? ["[texts] Skipped: this check can't read Messages, since the app running it has no Full Disk Access. `sellme connect` shows how to turn it on."] : [];
    writeLog([...skipped, ...lanes.map((lane, i) => `[${lane.id}] ${results[i].output || results[i].failed || (results[i].stopped ? "Stopped by the user." : "(no output)")}`)].join("\n\n"));
    if (results.some((r) => r.stopped)) return { stopped: true };
    // A clean exit isn't enough: only a lane that got to the end records its finish.
    const done = load().lane_runs ?? {};
    const short = lanes.filter((lane, i) => !results[i].ok || !(done[lane.id] >= began));
    const finished = short.length === 0;
    const why = finished ? null : results.find((r) => r.failed)?.failed ?? `${short.map((l) => l.id).join(", ")} stopped before it finished. See schedule.log.`;
    const last = { at: new Date().toISOString(), ok: finished, why };
    withState((s) => {
      s.schedule_last = last;
      if (finished) s.last_run = last.at;
    });
    audit({ event: "scheduled_run", ok: finished });
    // Neither of these is the check itself, so neither can fail it.
    await prepareBriefs({ runner, signal }).catch((e) => writeLog(`[briefs] ${e.message}`));
    await learnFromEdits({ read: load, write: withState, signal }).catch((e) => writeLog(`[learn] ${e.message}`));
    return last;
  } finally {
    release();
  }
}
