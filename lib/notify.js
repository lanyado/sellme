// A desktop notification when a background check leaves something that needs the user, and a text to their own phone
// if they gave a number. Without it, an interview offer waits until they next open the app.
import { spawn } from "node:child_process";
import { openItems, personRoute, userAlerts } from "./core.js";
import { digest, digestLine, worthSaying } from "./digest.js";
import { review } from "./coach.js";
import { sendImessage } from "./send.js";
import { UserError, audit, load, withState } from "./store.js";

// One form for an address, so "+1 (555) 010-0100" and "5550100100" are the same phone.
const key = (handle) => (/@/.test(String(handle)) ? String(handle).trim().toLowerCase() : String(handle ?? "").replace(/\D/g, "").slice(-10));

/** Whether this address belongs to a recruiter or agent. The text to the user's phone must never reach one of them. */
const someoneElses = (state, handle) => (state.agents ?? []).some((a) => a.handle && key(a.handle) === key(handle));

/**
 * The user's own number or Apple ID, for a text when something needs them. Only they set it: a run can't use this
 * command. Nothing but SELLME's own one-line notice ever goes there. @param handle "off" or nothing clears it
 */
export function setPhone(state, handle, { platform = process.platform } = {}) {
  const h = String(handle ?? "").trim();
  if (!h || h === "off") {
    state.notify.phone = null;
    return null;
  }
  if (platform !== "darwin") throw new UserError("A text to your phone goes through Messages, which needs a Mac.");
  if (!["imessage", "email"].includes(personRoute(h))) throw new UserError("Give your own phone number or Apple ID email, like +15550100100.");
  if (someoneElses(state, h)) throw new UserError("That address belongs to one of your recruiters. Give your own.");
  state.notify.phone = h;
  return h;
}

/** Everything waiting on the user right now: open drafts and questions, and alerts. */
export function needsYou(state) {
  return [...userAlerts(state).map((a) => ({ id: a.id, agent: a.agent ?? null })), ...openItems(state).map((q) => ({ id: q.id, agent: q.agent }))];
}

/**
 * What to say about the things that weren't there last time, or null when there's nothing new to say.
 * Names only, never what was written: a notification shows on a locked screen.
 */
export function notice(state) {
  if (!state.notify?.on || state.paused) return null;
  const told = new Set(state.notify.told ?? []);
  const fresh = needsYou(state).filter((x) => !told.has(x.id));
  if (!fresh.length) return null;
  // A name a check read from a message is cut short and kept to one line: it's a name, not a place to write to the user.
  const names = [...new Set(fresh.map((x) => String(x.agent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean))];
  const who = names.length > 3 ? `${names.slice(0, 3).join(", ")} and others` : names.join(", ");
  const said = fresh.length === 1 ? `${names[0] ?? "Something"} is waiting on you.` : `${fresh.length} things are waiting on you${who ? `: ${who}` : ""}.`;
  return { ids: fresh.map((x) => x.id), title: "SELLME", body: `${said} Type sellme to answer.` };
}

const SUMMARY_FROM_HOUR = 8;
const dayOf = (now) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/**
 * The once-a-day summary, at the first check from 8 in the morning: what SELLME did since the last one, in counts
 * only. @returns {{day, body: string|null}|null} null when it isn't due; body null on a day with nothing to say
 */
export function dailySummary(state, now = new Date()) {
  if (!state.notify?.on || state.paused || now.getHours() < SUMMARY_FROM_HOUR || state.notify.summary_day === dayOf(now)) return null;
  const d = digest(state, { since: state.notify.summary_at ?? undefined, now });
  // Mondays, the summary also says the weekly review has something in it. Only that it does, never what.
  const weekly = now.getDay() === 1 && review(state, now).findings.length ? " Your weekly review is ready: sellme coach." : "";
  return { day: dayOf(now), body: worthSaying(d) || weekly ? `${digestLine(d)} Type sellme today for the rest.${weekly}` : null };
}

/**
 * The program that shows a notification here. The words go in as arguments or the environment, never inside a
 * script, so nothing a recruiter's name contains can run. @returns {{cmd, args, env?}|null}
 */
export function command(platform, title, body) {
  if (platform === "darwin") {
    return { cmd: "osascript", args: ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body] };
  }
  if (platform === "linux") return { cmd: "notify-send", args: ["--app-name=SELLME", "--", title, body] };
  if (platform === "win32") {
    // Not yet tried on a real Windows machine, like the rest of SELLME there.
    const script = "Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(10000, $env:SELLME_NOTE_TITLE, $env:SELLME_NOTE_BODY, 'Info'); Start-Sleep -Seconds 10; $n.Dispose()";
    return { cmd: "powershell", args: ["-NoProfile", "-NonInteractive", "-Command", script], env: { SELLME_NOTE_TITLE: title, SELLME_NOTE_BODY: body } };
  }
  return null;
}

/** Shows it. A machine that can't show one (no notify-send, say) is not an error. @returns whether it started */
export function show(title, body, { platform = process.platform, spawnFn = spawn } = {}) {
  const how = command(platform, title, body);
  if (!how) return false;
  try {
    const child = spawnFn(how.cmd, how.args, { stdio: "ignore", detached: true, env: { ...process.env, ...how.env } });
    child.on?.("error", () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}

/**
 * Tells the user once about each new thing that needs them. What it has told them about is remembered only while
 * it's still waiting, so the list never grows. @returns the notice shown, or null
 */
export async function notifyNew({ read = load, write = withState, send = show, text = sendImessage, now = new Date() } = {}) {
  const state = read();
  const daily = dailySummary(state, now);
  // The summary already says how much is waiting, so on the check that sends it there's one notification, not two.
  const waitingNow = needsYou(state).map((x) => x.id);
  const note = daily?.body ? { ids: waitingNow, title: "SELLME", body: daily.body } : notice(state);
  if (daily) {
    write((s) => Object.assign(s.notify, { summary_day: daily.day, summary_from: s.notify.summary_at ?? null, summary_at: now.toISOString() }));
  }
  if (note) {
    send(note.title, note.body);
    // Checked again here, in case a recruiter was added with that address after the user set it.
    const phone = state.notify.phone && !someoneElses(state, state.notify.phone) ? state.notify.phone : null;
    const texted = phone ? await text({ to: phone, text: `SELLME: ${note.body}` }).catch(() => ({ ok: false })) : null;
    audit({ event: "notified", count: note.ids.length, ...(texted ? { texted: Boolean(texted.ok) } : {}) });
  }
  write((s) => {
    const waiting = new Set(needsYou(s).map((x) => x.id));
    s.notify.told = [...new Set([...(s.notify.told ?? []), ...(note?.ids ?? [])])].filter((id) => waiting.has(id));
  });
  return note;
}
