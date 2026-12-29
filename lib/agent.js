// Runs Sellme's skill with nobody at the keyboard: to send what the user just approved, or for a scheduled
// check. A model reading recruiter messages can be fooled, so it never gets to decide what goes out: every
// tool call passes through the gate in gate.js first.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHROME, browserPath, wrapUpPath } from "./gate.js";
import { SEND_SERVER, doorSends, sendDraft } from "./send.js";
import { CATALOG } from "./catalog.js";
import { ATTACH_TOKEN, SELF, claimSend, linkedinThread, markSent, outbox, personRoute, releaseSend, setConnection, wentOut } from "./core.js";
import { LINKEDIN, LINKEDIN_TOOLS, SIGNIN_WHY, linkedinOut, saysSignedOut, withLinkedin } from "./linkedin.js";
import { PKG_ROOT, helperCommand } from "./install.js";
import { PERSONA_PREAMBLE } from "./persona.js";
import { parsePrep, prepPrompt } from "./prep.js";
import { parseTalk, talkPrompt } from "./talk.js";
import { chatPrompt, onPath, parseChat, parseRewrite, rewritePrompt, suggestPrompt, toolCommand } from "./rewrite.js";
import { audit, home, isDemo, load, withState } from "./store.js";

export { activityLabel, clearActivity, confirmSend, contactKey, gate, gateHook, learnFromTool, mailThreads, readActivity, researchable, resumeAttachment, seeDelivered, shellWords, stopReply } from "./gate.js";

const SEND_TIMEOUT_MS = 5 * 60_000;
export const RUN_TIMEOUT_MS = 20 * 60_000;
const MCP_CALL_MS = 2 * 60_000; // One tool call.
const MCP_START_MS = 60_000; // One server starting.
const MAX_OUTPUT = 200_000;

// Never in the demo: no check, no schedule and no AI run with tools on sample data.
export const canRun = (envPath = process.env.PATH) => !isDemo() && onPath("claude", envPath);

// Whether a run can deliver to this draft's agent. A site with no chat box, like Hedgy, has nowhere to type.
export const canSendOn = (q) => (q.channel === SELF ? Boolean(personRoute(q.to)) : ["mcp", "imessage", "email", "browser"].includes(q.channel) && !CATALOG[String(q.agent).toLowerCase()]?.noChat);


const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const entryPoint = () => path.join(PKG_ROOT, "bin", "sellme.js");

/** The hook, in a file: a long JSON argument wouldn't survive Windows' command line. */
export function runSettings() {
  const command = `${quote(process.execPath)} ${quote(entryPoint())} agent-gate`;
  // Claude Code goes ahead with the call when a hook fails with anything but 2, so whatever goes wrong here (a crash,
  // no Node, a half-finished update) has to end in 2. Only before a call: on Stop, a 2 would keep the run going for ever.
  const hook = (matcher, cmd = command) => ({ matcher, hooks: [{ type: "command", command: cmd }] });
  const file = path.join(home(), "run.settings.json");
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  // After: what a page shows, and whether a send went through.
  // Stop: a run closes the tab it opened before it ends.
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [hook("*", `${command} || exit 2`)], PostToolUse: [hook("mcp__.*")], Stop: [{ hooks: [{ type: "command", command }] }] } }), { mode: 0o600 });
  return file;
}

/** The agent's own instructions, in a file for the same reason as the hook: Windows' command line mangles long text. */
export function personaFile() {
  const file = path.join(home(), "run.persona.md");
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${PERSONA_PREAMBLE}\n`, { mode: 0o600 });
  return file;
}

/**
 * @param fast a send that knows its one tool call: a quick model, no built-in tools, and only the server it needs
 */
/** @param linkedin whether this run may use the LinkedIn tool: only the LinkedIn lane of a check, and LinkedIn sends */
export function agentArgs(prompt, { chrome = false, settings = runSettings(), persona = personaFile(), fast = null, linkedin = false } = {}) {
  const base = ["-p", prompt, "--append-system-prompt-file", persona, "--permission-mode", "dontAsk", "--settings", settings, "--no-session-persistence"];
  // Every other run leaves LinkedIn alone, so one check doesn't hit it from five browsers at once.
  if (!fast) return [...base, "--mcp-config", sendServerFile(), ...(chrome ? ["--chrome"] : []), ...(linkedin ? [] : ["--disallowedTools", LINKEDIN_TOOLS])];
  // Chrome comes with Claude Code itself, so a browser send can't be narrowed to one server file.
  const only = fast.mcpConfig ?? (fast.server && !fast.chrome ? serverFile(fast.server) : null);
  const model = fast.model === undefined ? "haiku" : fast.model;
  return [
    ...base,
    ...(model ? ["--model", model] : []),
    "--tools",
    fast.builtin ?? "",
    "--allowedTools",
    (fast.tools ?? [fast.tool]).join(","),
    ...(only ? ["--strict-mcp-config", "--mcp-config", only] : []),
    ...(fast.chrome ? ["--chrome"] : []),
  ];
}

/** SELLME's own send server, added beside the user's own servers for every full run. */
export function sendServerFile() {
  const file = path.join(home(), "run.mcp.sellme.json");
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  const server = { command: process.execPath, args: [entryPoint(), "serve"], env: { SELLME_HOME: home() } };
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { [SEND_SERVER]: server } }), { mode: 0o600 });
  return file;
}

/** Just one server from the user's Claude Code settings, so a send doesn't wait for all of them to start. */
function serverFile(name, homeDir = os.homedir()) {
  try {
    const server = JSON.parse(fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8")).mcpServers?.[name];
    if (!server) return null;
    const file = path.join(home(), `run.mcp.${String(name).replace(/[^\w-]/g, "")}.json`); // Per server: two sends can start at once.
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { [name]: server } }), { mode: 0o600 });
    return file;
  } catch {
    return null;
  }
}

/**
 * The one tool call that sends an approved message, when Sellme knows it exactly. Anything else goes through the skill.
 * @returns {{tool: string, server: string|null, input: object, prompt: string} | null}
 */
const CHROME_STEPS = [CHROME("tabs_context_mcp"), CHROME("tabs_create_mcp"), CHROME("navigate"), CHROME("read_page"), CHROME("computer"), CHROME("get_page_text"), CHROME("tabs_close_mcp")];

/** Typing a LinkedIn reply into its own conversation, since the LinkedIn tool can only start a new chat. */
// Without this, a careful run sees "here's my resume" with no file and refuses to send it.
const yourselfNote = (o) => (o.attach_yourself ? ["The message mentions the resume, and no file goes with it here: the user attaches it themselves right after it sends, and SELLME opens this chat for them. Send the text exactly as written, and don't stop over the missing file."] : []);

const LINKEDIN_THREAD = (id) => `https://www.linkedin.com/messaging/thread/${id}/`;

function threadSteps(o, thread) {
  return [
    ...yourselfNote(o),
    `1. tabs_context_mcp with createIfEmpty true. It gives you one tab: navigate that tab to ${thread ? LINKEDIN_THREAD(thread) : "that conversation's address"}. Never create another tab.`,
    "2. read_page with filter interactive, and find the message box (\"Write a message…\").",
    "3. computer left_click on that box's ref.",
    `4. computer type, with exactly: ${JSON.stringify(o.text)}`,
    `5. read_page with filter interactive again. If the open conversation is no longer with ${o.agent} (a new message can make LinkedIn switch to it), navigate the tab back to the same address, find the box, type the text only if the box doesn't already hold it, and check again, once. If it's still not ${o.agent}, stop: failed. Otherwise computer left_click the Send button's ref. Never press Return: on LinkedIn it can just add a new line.`,
    "6. get_page_text, and check your message now shows in the conversation and the box is empty.",
    "7. tabs_close_mcp that tab.",
    "Do nothing else on the page. Then reply with one word: sent, only if step 6 showed it in the conversation. Otherwise: failed and why.",
  ];
}

// Only reading: no computer tool, so it can't type or click anything.
const VERIFY_PLAN = { chrome: true, linkedin: true, model: null, tools: [CHROME("tabs_context_mcp"), CHROME("tabs_create_mcp"), CHROME("navigate"), CHROME("get_page_text"), CHROME("tabs_close_mcp")] };

/** A look at a LinkedIn conversation, to see if one message is already in it. */
export function verifyPrompt(item) {
  return [
    "Check whether one message already went out. Only read: never type, click or press anything.",
    `1. tabs_context_mcp with createIfEmpty true. It gives you one tab: navigate it to ${LINKEDIN_THREAD(item.thread)}, so the conversation loads fresh. Never create another tab.`,
    "2. get_page_text. If it doesn't show the newest messages yet, get_page_text once more.",
    "3. tabs_close_mcp that tab.",
    `Reply with one word: there, if this exact text is in the conversation, or missing. The text: ${JSON.stringify(item.text)}`,
  ].join("\n");
}

/** The same LinkedIn reply typed into Chrome: the backup for when the LinkedIn tool can't send it. */
export function linkedinChromePlan(o) {
  if (o.thread) {
    return { chrome: true, linkedin: true, model: null, tools: CHROME_STEPS, prompt: [`Send one approved LinkedIn reply to ${o.agent}, in the conversation they're already in.`, ...threadSteps(o, o.thread)].join("\n") };
  }
  // A reply with no conversation on record: find it first, so it doesn't open a second chat.
  return {
    chrome: true,
    linkedin: true,
    model: null,
    server: "linkedin",
    builtin: "Bash",
    tools: ["mcp__linkedin__get_conversation", "Bash", ...CHROME_STEPS],
    prompt: [
      `Send one approved LinkedIn reply to ${o.agent}, in the conversation they're already in, never a new one.`,
      `First call mcp__linkedin__get_conversation with linkedin_username ${JSON.stringify(o.to)}, and take its thread_id. If there's none, stop and reply: failed, no conversation.`,
      `Then run: ${helperCommand()} thread ${o.id} <that thread_id>`,
      ...threadSteps(o, null).map((s) => s.replace("that conversation's address", "https://www.linkedin.com/messaging/thread/<that thread_id>/")),
    ].join("\n"),
  };
}

// Without this, a careful run reads "SELLME_RESUME" as a broken file and refuses to send.
const attachNote = (o) => (o.attach ? [`"content": "${ATTACH_TOKEN}" is right as written: SELLME swaps in the user's real resume file as the call goes out. Pass it unchanged and don't stop over it.`] : []);

export function fastPlan(o) {
  let plan = null;
  if (o.channel === "linkedin") plan = { server: "linkedin", linkedin: true, tool: "mcp__linkedin__send_message", input: { linkedin_username: o.to, message: o.text, confirm_send: true } };
  else if (o.channel === "email" && o.person && o.thread) {
    // A reply stays in its thread, with everyone on it, and answers its newest message: someone may have written since.
    const files = o.attach ? `, "attachments": [${JSON.stringify(o.attach)}]` : "";
    return {
      server: null,
      builtin: "",
      tools: ["mcp__claude_ai_Gmail__get_message", "mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__reply"],
      prompt: [
        `Send one approved email reply to ${o.agent}, on the newest message of its thread, never as a new email.`,
        `1. Call mcp__claude_ai_Gmail__get_message with {"messageId": ${JSON.stringify(o.thread)}, "messageFormat": "METADATA_ONLY"} and take its threadId.`,
        '2. Call mcp__claude_ai_Gmail__get_thread with {"threadId": "<that threadId>", "messageFormat": "METADATA_ONLY"} and take the id of its newest message.',
        `3. Call mcp__claude_ai_Gmail__reply with exactly: {"messageId": "<that newest id>", "body": ${JSON.stringify(o.text)}, "replyAll": true${files}}`,
        ...attachNote(o),
        "Call nothing else. Then reply with one word: sent, or failed and why.",
      ].join("\n"),
    };
  } else if (o.channel === "email" && o.person && o.reply) {
    const files = o.attach ? `, "attachments": [${JSON.stringify(o.attach)}]` : "";
    return {
      model: null,
      builtin: "Bash",
      tools: ["mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread", "Bash", "mcp__claude_ai_Gmail__reply"],
      prompt: [
        `Send one approved email reply to ${o.agent}, in the thread it answers, never as a new email.`,
        `1. Call mcp__claude_ai_Gmail__search_threads with query ${JSON.stringify(`from:${o.to} OR to:${o.to} OR cc:${o.to}`)} and take the newest thread. If there's none, stop and reply: failed, no thread.`,
        "2. Call mcp__claude_ai_Gmail__get_thread on it, and take the id of its newest message.",
        `3. Run: ${helperCommand()} thread ${o.id} <that message id>`,
        `4. Call mcp__claude_ai_Gmail__reply with exactly: {"messageId": "<that message id>", "body": ${JSON.stringify(o.text)}, "replyAll": true${files}}`,
        ...attachNote(o),
        "Call nothing else. Then reply with one word: sent, or failed and why.",
      ].join("\n"),
    };
  } else if (o.channel === "email" && o.person) {
    plan = { server: null, tool: "mcp__claude_ai_Gmail__send_message", input: { to: [o.to], subject: o.subject, body: o.text, ...(o.attach ? { attachments: [o.attach] } : {}) } };
  }
  if (!plan || !o.to) return null;
  plan.tools = [plan.tool];
  plan.prompt = `Send one approved message. Call the tool ${plan.tool} exactly once, with exactly this input, changing nothing: ${JSON.stringify(plan.input)}\n${[...attachNote(o), ...yourselfNote(o)].map((l) => `${l}\n`).join("")}Don't read anything first or call anything else. Then reply with one word: sent, or failed and why.`;
  return plan;
}


/** @returns {Promise<{ok: boolean, output: string, stopped?: boolean, failed?: string}>} */
/** @param chrome whether the run gets Chrome; by default, when any agent lives on a website */
/** Claude Code's own version, so a canary pass is redone when it changes. */
export function claudeVersion(env = process.env) {
  if (!canRun(env.PATH)) return "none";
  const tool = toolCommand("claude", ["--version"], { envPath: env.PATH });
  const r = spawnSync(tool.file, tool.args, { encoding: "utf8", timeout: 20_000, windowsHide: true, windowsVerbatimArguments: tool.verbatim });
  return r.status === 0 ? String(r.stdout).trim() : "unknown";
}

export const SIGNED_OUT = "Claude Code is signed out. Open a terminal and run: claude auth login";
const SIGNED_IN_MS = 5 * 60_000;
let signedInAt = 0;

/**
 * Whether Claude Code is signed in, from its own `claude auth status`, without a model call. Signed out stops a run
 * before it starts, so the user hears that instead of a vague failure. Anything else, like an older Claude Code
 * without that command, lets the run go ahead as before. A yes is kept five minutes, so a check's lanes ask once.
 * @returns {{ok: true, unknown?: true} | {ok: false, why: string}}
 */
export function claudeLogin(env = process.env, { spawnFn = spawnSync, now = Date.now() } = {}) {
  if (now - signedInAt < SIGNED_IN_MS) return { ok: true };
  if (!canRun(env.PATH)) return { ok: true, unknown: true }; // runAgent says it isn't there.
  const tool = toolCommand("claude", ["auth", "status", "--json"], { envPath: env.PATH });
  const r = spawnFn(tool.file, tool.args, { encoding: "utf8", timeout: 20_000, env, windowsHide: true, windowsVerbatimArguments: tool.verbatim });
  let status = null;
  try {
    status = JSON.parse(String(r.stdout ?? ""));
  } catch {
    return { ok: true, unknown: true };
  }
  if (status?.loggedIn === false) return { ok: false, why: SIGNED_OUT };
  if (status?.loggedIn !== true) return { ok: true, unknown: true };
  signedInAt = now;
  return { ok: true };
}

export function runAgent(prompt, { signal, timeout = SEND_TIMEOUT_MS, env = process.env, spawnFn = spawn, run = crypto.randomUUID(), fast = null, chrome: withChrome, linkedin = false, login = claudeLogin } = {}) {
  if (!canRun(env.PATH)) return Promise.resolve({ ok: false, output: "", failed: "Claude Code isn't on this machine" });
  const who = login(env);
  if (!who.ok) return Promise.resolve({ ok: false, output: "", failed: who.why, signed_out: true });
  const chrome = withChrome ?? (!fast && load().agents.some((a) => a.channel === "browser"));
  const onLinkedin = Boolean(fast?.linkedin ?? linkedin); // The gate opens LinkedIn pages only for these runs.
  return new Promise((resolve) => {
    // Its own folder, so a project's instructions can't colour a run. SELLME_RUN ties the gate's calls together.
    fs.rmSync(browserPath(run), { force: true });
    const tool = toolCommand("claude", agentArgs(prompt, { chrome, fast, linkedin: onLinkedin }), { envPath: env.PATH });
    // An agent's server that hangs (Fonzi has taken 15 minutes a call) would eat the whole run. Cap each call, and
    // each server's start, unless the user set their own.
    const limits = { MCP_TOOL_TIMEOUT: env.MCP_TOOL_TIMEOUT ?? String(MCP_CALL_MS), MCP_TIMEOUT: env.MCP_TIMEOUT ?? String(MCP_START_MS) };
    const began = Date.now();
    const wrapUp = chrome && timeout > 2 * WRAP_UP_MS ? setTimeout(() => fs.writeFileSync(wrapUpPath(run), "", { mode: 0o600 }), timeout - WRAP_UP_MS) : null;
    const child = spawnFn(tool.file, tool.args, { cwd: home(), env: { ...env, ...limits, SELLME_RUN: run, SELLME_LINKEDIN: onLinkedin ? "1" : "" }, stdio: ["ignore", "pipe", "pipe"], signal, timeout, windowsHide: true, windowsVerbatimArguments: tool.verbatim });
    let output = "";
    const take = (d) => {
      if (output.length < MAX_OUTPUT) output += d;
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (err) => {
      clearTimeout(wrapUp);
      resolve({ ok: false, output, ...(err.name === "AbortError" ? { stopped: true } : { failed: "Claude Code wouldn't start" }) });
    });
    child.on("close", (code, killed) => {
      clearTimeout(wrapUp);
      fs.rmSync(wrapUpPath(run), { force: true });
      fs.rmSync(browserPath(run), { force: true });
      // Claude Code exits with a code of its own when the time limit stops it, so the clock says what happened.
      const late = killed || (code && timeout && Date.now() - began >= timeout - 1000);
      const said = String(output).trim().split("\n").at(-1)?.slice(0, 200);
      const why = late ? `It took over ${Math.round(timeout / 60_000)} minutes, so it was stopped` : said ? `Claude Code stopped: ${said}` : "Claude Code couldn't finish (it may need you to sign in)";
      resolve({ ok: code === 0, output, ...(signal?.aborted ? { stopped: true } : late || code ? { failed: why } : {}) });
    });
  });
}

const clean = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trim();

/** Sends everything approved, then reads back what really happened. Only `sent` takes a row off the list. */
const RESEARCH_TIMEOUT_MS = 4 * 60_000;
// A look-up run reads email, call notes and files. It never needs the browser, and Chrome opens a tab for each page it touches.
const NO_BROWSER = { chrome: false };

/**
 * The chat's look-ups: only the read tools where the user's own history lives, on a quicker model, so it starts at once
 * and can't wander. Naming the tools also lets them run, since an unnamed one is refused when nobody's there to approve.
 */
const LOOKUP_READS = [
  "mcp__claude_ai_Gmail__search_threads",
  "mcp__claude_ai_Gmail__get_thread",
  "mcp__claude_ai_Gmail__get_message",
  "mcp__claude_ai_Wispr_Flow__search_meetings",
  "mcp__claude_ai_Wispr_Flow__get_meeting",
  "mcp__claude_ai_Google_Calendar__list_events",
  "mcp__claude_ai_Google_Calendar__search_events",
  "mcp__linkedin__search_conversations",
  "mcp__linkedin__get_conversation",
  "mcp__linkedin__get_inbox",
  "mcp__messages__tool_fuzzy_search_messages",
  "mcp__messages__tool_get_recent_messages",
  "mcp__notion__notion-search",
  "mcp__notion__notion-fetch",
];
export const LOOKUP = { model: "sonnet", builtin: "WebSearch,WebFetch", tools: [...LOOKUP_READS, "WebSearch", "WebFetch"] };
export const LOOKUP_TIMEOUT_MS = 2 * 60_000;

// Where to look for what the user really said, through the gate, so it can read but never send or change anything.
const RESEARCH = [
  "- Search their email, call notes (Wispr Flow) and notes (Notion or similar) with whatever tools you have, by the exact terms asked about.",
  "- Search their own files with Grep or Glob, always naming a folder: ~/Documents, ~/Desktop, ~/Downloads, or the folder their resume is in. Read what matches.",
  "- Use only what the user said or did themselves, never someone else's words about them. Leave out anything you can't find. Never invent.",
  "- Don't run any sellme command or send anything.",
];

/**
 * Whether a note points somewhere SELLME has to look (a call, an email, a file, what they said before). "I ask
 * $120/hr for contract roles" says it all, so the draft is just rewritten, in seconds, with no searching.
 */
export function pointsElsewhere(note) {
  return /\b(calls?|transcripts?|transcription|wispr|recordings?|e-?mails?|inbox|gmail|mail|notion|notes|files?|docs?|documents?|folder|calendar|meetings?|threads?|messages?|conversations?|linkedin|said|told|wrote|mentioned|look(ed)? up|check|read|find|search|earlier|before|last time)\b/i.test(String(note ?? ""));
}

async function research(prompt, state, q, { signal, runner }) {
  const result = await runner(prompt, { signal, timeout: RESEARCH_TIMEOUT_MS, ...NO_BROWSER });
  if (result.stopped) return { failed: "stopped" };
  if (!result.ok && !result.output) return { failed: result.failed ?? "The research didn't finish" };
  return parseRewrite(clean(result.output ?? ""), state, q);
}

/**
 * A suggested reply to a question only the user can answer, after looking for their real answer: in their email,
 * call notes, notes and own files.
 * @returns {Promise<{text: string, sources: string[]} | {failed: string} | {refused: string}>}
 */
export function researchSuggest(state, q, { signal, runner = runAgent } = {}) {
  const prompt = [
    suggestPrompt(state, q),
    "",
    "Before you write it, look for what the user has actually said or done about each thing they asked:",
    ...RESEARCH,
    "- Put in why, in a few words, where each yes came from (\"LangGraph: your Oct 3 call\").",
    "Then reply with only the JSON above.",
  ].join("\n");
  return research(prompt, state, q, { signal, runner });
}

/**
 * The user's note on a draft, followed with the same reach: a note like "match what I said on the Wispr call" needs
 * that call. What the user said there is their word, like the note itself.
 * @returns {Promise<{text: string, sources: string[], changed: string|null} | {failed: string} | {refused: string}>}
 */
export async function researchRewrite(state, q, { signal, runner = runAgent } = {}) {
  const prompt = [
    rewritePrompt(state, q),
    "",
    "Before you write it, look up what the note points to (a call, an email, a note, a file, their calendar), and only that:",
    ...RESEARCH,
    "- What the user said or wrote themselves there is their own word, like the note. Use it.",
    "- If you looked and couldn't find something the note points to, still follow the rest of the note, and say what you couldn't find in why.",
    "Then reply with only the JSON above.",
  ].join("\n");
  const result = await research(prompt, state, q, { signal, runner });
  return result.text ? { ...result, was: q.text ?? null, tool: "claude" } : result;
}

/** One turn of talking a draft over, able to look things up the way a suggestion does. */
export async function researchChat(state, q, history, { signal, runner = runAgent } = {}) {
  const prompt = [
    chatPrompt(state, q, history),
    "",
    "If what they ask needs looking up (a call, an email, a note, a file, their calendar), look first:",
    ...RESEARCH,
    "Then reply with only the JSON above.",
  ].join("\n");
  const result = await runner(prompt, { signal, timeout: RESEARCH_TIMEOUT_MS, ...NO_BROWSER });
  if (result.stopped) return { failed: "stopped" };
  if (!result.ok && !result.output) return { failed: result.failed ?? "SELLME didn't answer" };
  return parseChat(clean(result.output ?? ""), state, q, history);
}

/** One turn of prep with Claude Code, able to read the user's email, call notes and the web, never to send. */
export async function researchPrep(state, role, history, { signal, recalled, runner = runAgent } = {}) {
  const result = await runner(prepPrompt(state, role, history, { recalled, research: true }), { signal, timeout: RESEARCH_TIMEOUT_MS, ...NO_BROWSER });
  if (result.stopped) return { failed: "stopped" };
  if (!result.ok && !result.output) return { failed: result.failed ?? "SELLME didn't answer" };
  return parsePrep(clean(result.output ?? ""));
}

/** A Chat tab turn with Claude Code, able to read the user's email, call notes, calendar and the web, never to send. */
export async function researchTalk(state, history, { signal, recalled, runner = runAgent } = {}) {
  const result = await runner(talkPrompt(state, history, { recalled, research: true }), { signal, timeout: LOOKUP_TIMEOUT_MS, fast: LOOKUP });
  if (result.stopped) return { failed: "stopped" };
  if (!result.ok && !result.output) return { failed: result.failed ?? "SELLME didn't answer" };
  return parseTalk(clean(result.output ?? ""), state, history);
}

export async function sendOutbox(id, { signal, runner = runAgent, lockWait, door = sendDraft } = {}) {
  // The demo shows a send without making one: the sample draft is marked sent, and nothing leaves the machine.
  if (isDemo()) {
    const item = withState((s) => (s.queue.find((q) => q.id === id)?.status === "approved" ? markSent(s, id) : null));
    return item ? { sent: true, to: item.agent } : { sent: false, why: "It isn't approved" };
  }
  // What SELLME can send itself goes without an AI in between: nothing to fool, and it takes a second.
  if (doorSends(load().queue.find((q) => q.id === id))) return door(id);
  const waiting = outbox(load()).find((o) => o.id === id);
  let plan = waiting ? fastPlan(waiting) : null;
  const onLinkedin = waiting?.channel === "linkedin";
  // The LinkedIn tool's send_message composes from the profile: on a reply it can open a second chat beside the
  // recruiter's InMail. So a reply always goes into its conversation in Chrome; the tool only starts new ones.
  const linkedinReply = onLinkedin && Boolean(waiting.thread || waiting.reply);
  if (linkedinReply) plan = linkedinChromePlan(waiting);
  if (onLinkedin && linkedinOut(load()) && !(linkedinReply && waiting.thread)) {
    // Signed out: calling the tool again only opens another sign-in window. A reply whose conversation is known still
    // goes through Chrome; finding one that isn't known, or starting a new one, takes the tool, so that waits.
    return { sent: false, why: SIGNIN_WHY };
  }
  const run = crypto.randomUUID();
  if (!withState((s) => claimSend(s, id, run))) return { sent: false, busy: true };
  try {
    const go = () => sendClaimed(id, { signal, runner, plan, run });
    if (!onLinkedin) return await go();
    const result = await withLinkedin(go, { signal, ...(lockWait === undefined ? {} : { wait: lockWait }) });
    return result.busy ? { sent: false, why: "LinkedIn was busy with another message for five minutes. Try it again in a moment" } : result;
  } finally {
    withState((s) => releaseSend(s, id, run));
  }
}

/**
 * A fresh, read-only look at the LinkedIn conversation: is this message already in it? Marks it sent if so.
 * @returns whether it was there
 */
async function lookAndMark(id, { signal, runner }) {
  const state = load();
  const found = state.queue.find((q) => q.id === id);
  const item = found && { ...found, thread: linkedinThread(state, found) };
  if (!item?.thread) return false;
  const look = crypto.randomUUID();
  await runner(verifyPrompt(item), { signal, run: look, fast: VERIFY_PLAN });
  const after = load().queue.find((q) => q.id === id);
  if (after?.status !== "approved" || after.seen_delivered?.run !== look) return false;
  withState((s) => markSent(s, id));
  audit({ event: "sent", id, fast: true, verified: "read back" });
  return true;
}

/** What a LinkedIn tool call says about the session: signed out stops every LinkedIn call until the user signs in. */
function noteLinkedin(result, sent) {
  const out = !sent && !result.stopped && saysSignedOut(`${result.output ?? ""} ${result.failed ?? ""}`);
  withState((s) => {
    if (out && !linkedinOut(s)) setConnection(s, LINKEDIN, "signin", "LinkedIn signed SELLME out. Sign in once, and SELLME uses LinkedIn again");
    else if (sent && linkedinOut(s)) setConnection(s, LINKEDIN, "ok");
  });
  if (out) audit({ event: "linkedin_signed_out" });
}

async function sendClaimed(id, { signal, runner, plan, run }) {
  // An earlier Send click went through and nobody saw it land: look before typing it again, or it could go twice.
  const before = load().queue.find((q) => q.id === id);
  if (before?.status === "approved" && wentOut(before)) {
    // An earlier run sent it and stopped before writing that down.
    withState((s) => markSent(s, id));
    audit({ event: "sent", id, verified: "the tool's own answer" });
    return { sent: true, to: before.agent };
  }
  if ((plan?.chrome || outbox(load()).find((o) => o.id === id)?.channel === "linkedin") && before?.send_confirmed && (await lookAndMark(id, { signal, runner }))) return { sent: true, to: before.agent };
  // One exact tool call when Sellme knows it, which takes seconds. Otherwise the skill works out how.
  const result = await runner(plan ? plan.prompt : "/sellme send", { signal, run, fast: plan });
  let item = load().queue.find((q) => q.id === id);
  if (plan?.server === "linkedin" && !plan.chrome) noteLinkedin(result, item?.send_confirmed?.run === run);
  // In a browser the click can go through and the message still not land, so the run's own check has to say sent.
  const last = clean(result.output).trim().split("\n").filter(Boolean).at(-1) ?? "";
  const landed = !plan?.chrome || (/\bsent\b/i.test(last) && !/\bfail/i.test(last));
  if (plan && landed && item?.status === "approved" && item.send_cleared?.run === run && item.send_confirmed?.run === run) {
    withState((s) => markSent(s, id));
    audit({ event: "sent", id, fast: true });
    item = load().queue.find((q) => q.id === id);
  }
  if (plan?.chrome && !landed && !result.stopped && item?.status === "approved" && item.send_cleared?.run === run && item.send_confirmed?.run === run && item.thread) {
    // The Send click went through, but the read-back missed it: LinkedIn's page can lag behind. Clicking again could
    // post it twice, so a fresh, read-only look settles it. Only the exact words in the conversation count.
    await lookAndMark(id, { signal, runner });
    item = load().queue.find((q) => q.id === id);
  }
  if (item?.status === "sent") return { sent: true, to: item.agent };
  if (result.stopped) return { stopped: true };
  // The run's own last words can be long, or a question nobody's there to answer. They go to the log, not the screen.
  const said = clean(result.output).split("\n").filter(Boolean).slice(-6).join(" ").slice(0, 600);
  return { sent: false, why: result.failed ?? null, said };
}

/** A check started by hand, left running after the app moves on. */
/** @param start an agent that was just connected, so the check opens that conversation first */
/** @param follow an agent SELLME just wrote to: a short run that stays in that one conversation for its answer */
export function startCheckInBackground(spawnFn = spawn, env = process.env, start = null, follow = null) {
  if (isDemo()) return;
  const child = spawnFn(process.execPath, [entryPoint(), "scheduled-run", ...(start ? ["--start", start] : []), ...(follow ? ["--follow", follow] : [])], { detached: true, stdio: "ignore", env, cwd: home(), windowsHide: true });
  child.unref();
}

