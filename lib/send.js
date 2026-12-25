// SELLME's own door out. It sends a draft by its id, never words an AI hands it, so nothing a model reads or writes
// can change what goes out or to whom: the text and the address both come from the approved draft itself.
// Every outcome is written to log.jsonl. A channel SELLME can't send on itself yet still goes through the gate hook.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { SELF, claimSend, markSent, personRoute, releaseSend } from "./core.js";
import { serveTools } from "./mcp.js";
import { schedulingRefusal } from "./slots.js";
import { audit, isDemo, withState } from "./store.js";

export const SEND_SERVER = "sellme";
export const SEND_TOOL = `mcp__${SEND_SERVER}__send`;
const SEND_MS = 30_000;

const route = (q) => (q.channel === SELF ? (q.via ?? personRoute(q.to)) : q.channel);

// AppleScript gets the handle and the words as arguments, never pasted into the script, so no message can change it.
const IMESSAGE_SCRIPT = ["on run argv", 'tell application "Messages"', "set svc to 1st account whose service type = iMessage", "send (item 2 of argv) to participant (item 1 of argv) of svc", "end tell", "end run"];

/** A phone number as Messages wants it: digits and a leading +. An email handle stays as it is. */
export const imessageHandle = (to) => (/^\+?[\d\s().-]{7,}$/.test(String(to).trim()) ? String(to).replace(/[^\d+]/g, "") : String(to).trim());

/**
 * Sends one iMessage from the user's own Messages app.
 * @returns {Promise<{ok: true} | {ok: false, why: string, unsure?: true}>} unsure: it may have gone, so don't retry yet
 */
export function sendImessage({ to, text }, { spawnFn = spawn, platform = process.platform, timeout = SEND_MS } = {}) {
  if (isDemo()) return Promise.resolve({ ok: false, why: "This is the demo, so nothing is sent" });
  if (platform !== "darwin") return Promise.resolve({ ok: false, why: "iMessage needs a Mac" });
  const args = [...IMESSAGE_SCRIPT.flatMap((line) => ["-e", line]), imessageHandle(to), text];
  return new Promise((resolve) => {
    const child = spawnFn("osascript", args, { stdio: ["ignore", "ignore", "pipe"], timeout, windowsHide: true });
    let err = "";
    child.stderr?.on("data", (d) => (err += d));
    child.on("error", () => resolve({ ok: false, why: "Messages couldn't be reached" }));
    child.on("close", (code, signal) => {
      if (code === 0) return resolve({ ok: true });
      if (signal) return resolve({ ok: false, unsure: true, why: "Messages didn't answer in time, so it may have gone. Check the chat before trying again" });
      if (/-1743|not authori[sz]ed/i.test(err)) return resolve({ ok: false, why: "macOS hasn't let SELLME use Messages. Allow it in System Settings, Privacy & Security, Automation" });
      resolve({ ok: false, why: "Messages couldn't send it. Open Messages and check you're signed in to iMessage" });
    });
  });
}

/** What SELLME can send on by itself. Files can't go by iMessage here: the user adds those in the chat. */
export const ADAPTERS = { imessage: { send: sendImessage, files: false } };

/** Whether the door sends this draft, rather than an AI run. */
export const doorSends = (q, adapters = ADAPTERS) => Boolean(q && adapters[route(q)]);

/**
 * Why this draft can't go out through the door right now, or null. The same checks the gate hook makes, from
 * the draft itself.
 */
export function doorRefusal(state, item, { adapters = ADAPTERS, at = Date.now() } = {}) {
  if (!item) return "There's no such draft.";
  if (state.paused) return "SELLME is paused, so nothing goes out.";
  if (item.status !== "approved") return `${item.id} isn't approved.`;
  if (item.text !== item.approved_text) return `${item.id} changed after it was approved.`;
  const adapter = adapters[route(item)];
  if (!adapter) return `SELLME can't send on ${route(item) ?? "that channel"} by itself yet.`;
  if (!item.to) return `${item.id} has no address to go to.`;
  if (item.attach === "file" && !adapter.files) return "A file can't go that way. Attach it in the chat instead.";
  // A time SELLME approved by rules is checked again: something may have been booked since.
  if (item.slot && item.approved_by === "rules") {
    const why = schedulingRefusal(state, item, at);
    if (why.length) return why.map((r) => r.message).join(" ");
  }
  return null;
}

/**
 * Sends one approved draft: checks it, claims it so nobody else sends it at the same time, sends it, and marks it sent.
 * @returns {Promise<{sent: true, to: string} | {sent: false, why: string, busy?: true}>}
 */
export async function sendDraft(id, { run = crypto.randomUUID(), adapters = ADAPTERS, update = withState, at = Date.now(), log = audit } = {}) {
  let refused = null;
  let busy = false;
  let draft = null;
  update((s) => {
    const item = s.queue.find((q) => q.id === id);
    refused = doorRefusal(s, item, { adapters, at });
    if (!refused && !claimSend(s, id, run)) {
      busy = true;
      refused = "Another send has it right now.";
    }
    if (refused) return;
    // Recorded before it goes, so a crash mid-send can't be followed straight away by a second copy.
    item.send_cleared = { run, ts: new Date(at).toISOString() };
    draft = { to: item.to, text: item.approved_text, agent: item.agent, channel: route(item) };
  });
  if (refused) {
    log({ event: "send_refused", id, why: refused, by: "door" });
    return { sent: false, why: refused, ...(busy ? { busy: true } : {}) };
  }
  let result;
  try {
    result = await adapters[draft.channel].send({ to: draft.to, text: draft.text });
  } catch (e) {
    result = { ok: false, unsure: true, why: e.message };
  }
  let late = false;
  update((s) => {
    const item = s.queue.find((q) => q.id === id);
    releaseSend(s, id, run);
    if (!item) return;
    if (!result.ok) {
      // A plain failure didn't go, so it can be tried again now. One that may have gone waits out the hold.
      if (!result.unsure && item.send_cleared?.run === run) delete item.send_cleared;
      return;
    }
    item.send_confirmed = { run, ts: new Date().toISOString() };
    // Taken back or edited while it was going: it's out, so say that, but don't record words that didn't go as sent.
    if (item.status === "approved" && item.text === item.approved_text) markSent(s, id);
    else late = true;
  });
  log({ event: result.ok ? "sent" : "send_failed", id, by: "door", channel: draft.channel, ...(result.ok ? {} : { why: result.why }), ...(late ? { late: true } : {}) });
  return result.ok ? { sent: true, to: draft.agent } : { sent: false, why: result.why };
}

/** SELLME's own MCP server for runs: one tool, send, that takes a draft id and nothing else. */
export function serveSend({ input, output, run = process.env.SELLME_RUN || undefined } = {}) {
  const tool = {
    name: "send",
    description: "Sends one message the user approved, by its outbox id. SELLME sends the approved words to the approved address itself.",
    inputSchema: { type: "object", properties: { draft_id: { type: "string", description: "The id from sellme outbox, like q12" } }, required: ["draft_id"], additionalProperties: false },
    call: async ({ draft_id: id }) => {
      const r = await sendDraft(String(id ?? ""), { ...(run ? { run } : {}) });
      return r.sent ? { text: `sent to ${r.to}` } : { text: `not sent: ${r.why}`, isError: true };
    },
  };
  serveTools({ name: "sellme", tools: [tool], input, output });
}
