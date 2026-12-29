// The send gate. Every tool call a run makes passes through here first, and a message goes out only if it's word for
// word something the user already approved, to the address it was approved for. This file starts no program and
// sends nothing: it only says yes or no. The runs themselves are in agent.js.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "./args.js";
import { noteRefused } from "./canary.js";
import { CATALOG } from "./catalog.js";
import { ATTACH_TOKEN, SELF, claimedElsewhere, clearedAlready, contactKey, emailSubject, linkedinThread, personRoute, sameContact, wentOut } from "./core.js";
import { helperCommand, shimPath } from "./install.js";
import { SEND_SERVER, SEND_TOOL, doorRefusal } from "./send.js";
import { audit, home, load, withState } from "./store.js";
import { carriesFloor } from "./truth.js";

export { contactKey };
export const CHROME = (t) => `mcp__claude-in-chrome__${t}`;

/** What the helper lets a run do. Approving, editing and auto-approve belong to the user. */
const HELPER = {
  brief: () => true,
  review: () => true,
  status: () => true,
  agents: () => true,
  doctor: () => true,
  notes: () => true,
  outbox: () => true,
  reconcile: () => true,
  note: () => true,
  alert: () => true,
  draft: () => true,
  wrote: () => true, // What the user sent outside SELLME: only a record, it sends nothing.
  block: () => true,
  handled: () => true,
  thread: () => true,
  ran: () => true,
  wait: () => true,
  recall: () => true,
  score: () => true,
  add: () => true,
  profile: (rest) => rest.length === 0,
  fact: (rest) => rest[0] === "list",
  agent: (rest) => rest[0] === "list",
  role: (rest) => ["add", "set", "list"].includes(rest[0]),
  connect: (rest) => !rest.includes("skip"),
};

const RUN_FORMS = {
  role: "It can use role add, role set and role list.",
  fact: "It can use fact list.",
  agent: "It can use agent list.",
  profile: "It can read the profile with profile, but not change it.",
  connect: "It can record what it couldn't reach, but not skip anything.",
};

/** Splits a command the way a shell would, or null if it uses anything a shell would act on. */
export function shellWords(command) {
  const words = [];
  let word = "";
  let inWord = false;
  let quote = null;
  for (const ch of String(command).trim()) {
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else if ("$`\\".includes(ch)) return null;
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (ch === "\n") return null;
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else if ((";&|<>`$\\()*?#~{}[]!".includes(ch) && !(ch === "~" && !inWord)) || (ch === "=" && !inWord)) {
      return null;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote) return null;
  if (inWord) words.push(word);
  return words;
}

const helperNames = () => [shimPath(), helperCommand().replace(/^"|"$/g, ""), "~/.sellme/bin/sellme", "sellme"];

const allow = (reason = "ok") => ({ decision: "allow", reason });
const deny = (reason) => ({ decision: "deny", reason });

/**
 * Why a run can't use this command, or null. It reads the arguments with the CLI's own parser: read any other way,
 * `fact --source list add "..."` looks like "fact list" here and adds a fact there. The CLI asks this too, so a
 * command that somehow got past the hook still stops.
 */
export function runRefusal(words) {
  let args;
  try {
    args = parseArgs(words);
  } catch (err) {
    return err.message;
  }
  const [sub, ...rest] = args._;
  if (sub === "sent") return null; // Whether it really went is maySent's to say, from what this run did.
  // Two names for one address would count as two people, and the user is the one to say they are.
  if (sub === "add" && args.flags.force) return "Only the user can add someone who's already on the list a second time.";
  if (sub === "dismiss") return args.flags.reason ? null : "Dismiss an alert only with --reason, saying in a few words why it no longer matters, so the user can read it later.";
  if (sub === "brief" && !args.flags.peek) return "Nobody is reading this run, so use brief --peek and leave the notes unread.";
  if (!Object.hasOwn(HELPER, sub ?? "")) return `A run can't use “${sub ?? ""}”. That belongs to the user.`;
  // "user" as a source means the user wrote the words, which skips the check on numbers. A run never can say that.
  if (sub === "draft" && String(args.flags.source ?? "").split(",").some((s) => s.trim() === "user")) return "Only the user can be the source “user”. Cite the fact that backs it, or use block so they answer.";
  // A draft citing the floor would say which of its numbers is the right one.
  if (sub === "draft" && /\bprofile\.floor\b/i.test(String(args.flags.source ?? ""))) return "The salary floor is private, so it can't be a source. A question about pay is the user's: use block.";
  // Name what's allowed, so one refused form isn't read as "this whole command is off limits".
  if (!HELPER[sub](rest)) return `A run can't use “${[sub, rest[0]].filter(Boolean).join(" ")}”. ${RUN_FORMS[sub] ?? "That form belongs to the user."}`;
  return null;
}

/** Why a run can't mark this one sent, or null: it went out in a run, or it's already in the conversation word for word. */
export function maySent(state, id, run) {
  const item = state.queue.find((q) => q.id === id);
  if (item?.send_cleared || (run && item?.seen_delivered?.run === run)) return null;
  return "I didn't see that message go out in a run, or find it word for word in the conversation, so it can't be marked sent. If it's already there, read the conversation (get_page_text, or the thread), then mark it sent.";
}

function gateHelper(command, state, run) {
  const words = shellWords(command);
  if (!words?.length) return deny("Run the Sellme helper on its own, with no pipes or redirects. Put text in single quotes.");
  if (!helperNames().includes(words[0])) return deny("A run can only use the Sellme helper from the shell.");
  const why = runRefusal(words.slice(1));
  if (why) return deny(why);
  const [sub, id] = parseArgs(words.slice(1))._;
  if (sub === "sent") {
    const no = maySent(state, id, run);
    if (no) return deny(no);
  }
  return allow();
}

/** Every string in a tool's input, however deep. */
function strings(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

const looksLikeContact = (v) => /^[^\s@]+@[^\s@]+$/.test(v) || /^\+?[\d\s().-]{7,}$/.test(v) || /linkedin\.com\/in\//i.test(v);

const MIME = { ".pdf": "application/pdf", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".txt": "text/plain", ".md": "text/markdown", ".rtf": "application/rtf" };

/** The resume file, ready for an email tool. The gate puts it in, so it's always the user's own file, unchanged. */
export function resumeAttachment(state) {
  const file = state.profile.resume_file;
  if (!file) return { refused: "There's no resume file set, so nothing can be attached." };
  try {
    const bytes = fs.readFileSync(file);
    if (bytes.length > 10 * 1024 * 1024) return { refused: "The resume file is over 10 MB, too big to attach." };
    return { attachment: { filename: path.basename(file), mimeType: MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream", content: bytes.toString("base64") } };
  } catch {
    return { refused: `I can't read the resume at ${file}. Set it again with: sellme profile set resume <file>` };
  }
}

/** Gmail message id → its thread id, from whatever a run read: a thread, a message, or a search. */
export function mailThreads(value, out = {}, thread = null) {
  if (typeof value === "string") {
    try {
      return mailThreads(JSON.parse(value), out, thread);
    } catch {
      return out;
    }
  }
  if (Array.isArray(value)) {
    for (const v of value) mailThreads(v?.type === "text" ? v.text : v, out, thread);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  const own = typeof value.threadId === "string" ? value.threadId : thread;
  if (typeof value.id === "string" && own) out[value.id] = own;
  if (Array.isArray(value.messages) && typeof value.id === "string") {
    out[value.id] ??= value.id; // A thread.
    for (const m of value.messages) mailThreads(m, out, value.threadId ?? value.id);
  }
  for (const [k, v] of Object.entries(value)) if (k !== "messages" && v && typeof v === "object") mailThreads(v, out, own);
  return out;
}

const routeOf = (item) => (item.channel === SELF ? (item.via ?? personRoute(item.to)) : item.channel);
const letters = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Whether this MCP server is the agent's own. An agent with no address is only ever reached there. */
function agentServer(server, name) {
  const own = CATALOG[String(name).toLowerCase()]?.mcp?.name;
  if (own && server === own) return true;
  const [s, n] = [letters(server), letters(name)];
  return n.length >= 3 && s.includes(n);
}

// What a send may carry, field by field. Anything else is refused, whatever it's called: a field this doesn't know could
// hold a second body, a file or another reader, and no list of bad names would ever be complete.
const NAMES_WHO = /^(to|recipients?|phone|phone_number|number|address|email|handle|linkedin_username|username|profile_urn)$/i;
const SAYS_WHAT = /^(body|message|text|content)$/i;
const NAMES_THREAD = ["messageId", "replyToMessageId", "replyThreadId", "threadId"];
const SWITCHES = ["replyAll", "confirm_send"]; // On or off, nothing more.
const empty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
const someone = (v) => typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string")); // {"eve@…": true} names someone too.
const knownField = (k, v) =>
  empty(v) || (NAMES_WHO.test(k) && someone(v)) || SAYS_WHAT.test(k) || k === "subject" || k === "attachments" || (NAMES_THREAD.includes(k) && typeof v === "string") || (SWITCHES.includes(k) && typeof v === "boolean");
// Which connector a message to a person may leave by, from their address.
const CARRIES = { email: /mail/i, linkedin: /linkedin/i, imessage: /message|text|sms/i };

function matchSend(input, state, mail = {}, server = "") {
  const { attachments, subject, ...rest } = input ?? {};
  const values = strings(rest).map((v) => v.trim());
  const copies = Object.entries(input ?? {}).filter(([k]) => /^(cc|bcc)$/i.test(k)).flatMap(([, v]) => strings(v)).filter(Boolean);
  if (copies.length) return { refused: "An approved message goes only to its one address, with nobody copied." };
  const extra = Object.entries(input ?? {}).find(([k, v]) => !knownField(k, v));
  for (const item of state.queue.filter((q) => q.status === "approved" && q.text === q.approved_text && !state.paused)) {
    if (!values.includes(item.approved_text.trim())) continue;
    const route = routeOf(item);
    const others = values.filter((v) => v && v !== item.approved_text.trim());
    const named = Object.entries(input ?? {}).filter(([k]) => NAMES_WHO.test(k)).flatMap(([, v]) => strings(v)).filter(Boolean);
    const contacts = item.to ? [...named, ...others.filter(looksLikeContact)] : [...named, ...others].filter(looksLikeContact);
    const thread = [input?.messageId, input?.replyToMessageId, input?.replyThreadId, input?.threadId].filter(Boolean);
    if (carriesFloor(state, others.join("\n"))) return { refused: "That has the user's salary floor in it, which never leaves this computer." };
    if (extra) return { refused: `An approved message goes out with nothing added to it. Leave out “${extra[0].slice(0, 40)}”.` };
    if (Object.entries(rest).filter(([k, v]) => SAYS_WHAT.test(k) && !empty(v)).some(([, v]) => typeof v !== "string" || v.trim() !== item.approved_text.trim())) return { refused: "An approved message goes out with nothing added to it." };
    if (item.to) {
      if (CARRIES[route] && !CARRIES[route].test(server)) return { refused: `That was approved to go by ${route}, not through ${server || "this tool"}.` };
      if (contacts.some((v) => !sameContact(v, item.to))) return { refused: `That was approved for ${item.to} only.` };
      // A send that names nobody (a channel id, a thread of someone else's) could land anywhere.
      if (!contacts.length && !(route === "email" && thread.length)) return { refused: `Say who it goes to: ${item.to}, exactly as the outbox has it.` };
    } else if (route !== "mcp" || contacts.length || !agentServer(server, item.agent)) {
      return { refused: `That was approved for ${item.agent}, on its own ${route === "browser" ? "site" : "server"} only.` };
    }
    // Ids are fine. A second field with words in it could say anything, like a subject line.
    if (others.some((v) => /\s/.test(v) && !looksLikeContact(v))) return { refused: "An approved message goes out with nothing added to it." };
    if (route === "email") {
      // Any message in the same thread will do, so the reply lands on the newest one, with everyone on it.
      const inThread = (m) => m === item.thread || (mail[m] !== undefined && mail[m] === (mail[item.thread] ?? item.thread));
      if (!thread.every(inThread)) return { refused: "That reply goes in the thread it was approved for. Read the thread with get_thread first, or record it with the helper's thread command." };
      if (!thread.length && item.asked) return { refused: "This answers someone, so it goes in their thread, not as a new email." };
    } else if (!thread.every((t) => t === item.thread || (route === "linkedin" && t === linkedinThread(state, item)))) return { refused: "That conversation isn't the one it was approved for." };
    // A new email needs a subject. It may only be the one the outbox gave, never words the run chose.
    if (!empty(subject) && !(route === "email" && subject === emailSubject(state, item))) return { refused: "That subject line wasn't approved. Use the outbox's subject, or reply in the thread with none." };
    const files = Array.isArray(attachments) ? attachments : attachments ? [attachments] : [];
    if (item.attach !== "file") return files.length ? { refused: "Nothing was approved to go with that message, so it can't carry attachments." } : { item };
    const how = `This one goes with the user's resume. Add attachments: [{"filename": "<the outbox attach filename>", "content": "${ATTACH_TOKEN}"}], and I attach the file.`;
    if (files.length !== 1 || files[0]?.content !== ATTACH_TOKEN) return { refused: how };
    const { attachment, refused } = resumeAttachment(state);
    if (!attachment) return { refused };
    return { item, attachments: [attachment] };
  }
  return { refused: "That isn't word for word a message the user approved." };
}

// Some servers put their own name first ("notion-search"), so that part is skipped.
const READS = /^(tool_|[a-z]+-)?(get|list|search|read|find|fuzzy|query|fetch|lookup)(?![a-z])/;
const WRITES = /send|reply|forward|post|delete|create|update|remove|mark|label|trash|accept|decline|respond|connect|apply|upload|pause|draft|auth/i;
const SENDS = /send|reply/i;
// Whole words, so "get_address" isn't "add" and "list_offsets" isn't "set".
const CHANGES = new Set(["add", "and", "approve", "archive", "book", "buy", "call", "cancel", "checkout", "clear", "confirm", "do", "edit", "execute", "insert", "invite", "move", "patch", "pay", "publish", "put", "replace", "run", "save", "set", "share", "start", "submit", "trigger", "unsubscribe", "upsert", "write"]);
// "get_call_notes" reads what was said on a call. "search_and_email" does two things, and the second isn't reading.
const ABOUT_CALLS = /(?<=[_-])calls?[_-](?=(?:notes?|transcripts?|history|logs?|recordings?|summary|summaries|details)\b)/g;
const toolWords = (tool) => tool.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[_-]+/);
const SQL_THING = "(?:table|database|schema|view|index|column|user|role|function|trigger|sequence|policy)";
const WRITES_SQL = new RegExp(String.raw`\b(?:(?:insert|replace|merge)\s+into|delete\s+from|(?:drop|alter)\s+${SQL_THING}|truncate\s+\w+|(?:grant|revoke)\s[^;]{1,80}\bon\b|update\s+\S+(?:\s+(?:as\s+)?\w+)?\s+set)\b|\bmutation\b[^{]{0,80}\{`, "i");
// Where the user's own notes and mail live. Any other address could carry what a run knows out in the link itself.
// Exact hosts: anyone can publish a page or a form on google.com or notion.site and read what's sent to it.
const READ_HOSTS = ["linkedin.com", "notion.so", "notion.com", "app.notion.com", "docs.google.com", "drive.google.com", "mail.google.com", "calendar.google.com", "wisprflow.ai", "app.wisprflow.ai"];
/** A form or a script: anyone can make one there, and read what's put in its link. However the path is spelled. */
function takesAnswers(url) {
  try {
    return decodeURIComponent(new URL(url).pathname).split(/[\\/]+/).some((part) => /^(forms|macros)$/i.test(part.trim()));
  } catch {
    return true; // A path that can't be read isn't one to open.
  }
}
const CHROME_READS = new Set(["tabs_context_mcp", "tabs_create_mcp", "tabs_close_mcp", "read_page", "get_page_text", "find"]);
const COMPUTER_READS = new Set(["screenshot", "wait", "scroll", "zoom", "scroll_to", "hover"]);
// What a chat box calls itself. A profile or search field can't take a message, and Enter there could save something.
const CHAT_BOX = /\b(ask|message|chat|reply|write|respond)\b/i;
const SEND_BUTTON = /^send\b/i;

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
/** Every web address in a call: anything written as a link, and whatever a url field holds. */
// "evil.com/?d=1" with no https:// in front is one too.
const LINKISH = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|https?:|(?:[a-z0-9-]+\.)+(?:[a-z]{2,}|\d+)(?::\d+)?[/?#])/i;
// What someone types to search isn't opened: "acme.com/careers" and "node.js/react" are just words there.
const SEARCHES = /^(q|query|search|search_?terms?|search_?query|keywords?)$/i;
const NAMES_LINK = /^(ur[il]s?|links?|href)$/i;
const NAMES_PAGE = /^(page|site|website|web_?page|domain|host|hostname|address|src|target)$/i; // A page can also be a number.
const NOTION_ID = /^collection:\/\/[\w-]+$/; // How Notion names a table: an id, not a place.
/** Every named string in a call, however deep. A list's items keep the list's name. */
const named = (value, key = "") => (typeof value === "string" ? [[key, value.trim()]] : Array.isArray(value) ? value.flatMap((v) => named(v, key)) : value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => named(v, k)) : []);
const addresses = (input) =>
  named(input)
    .filter(([k, v]) => v && !NOTION_ID.test(v) && (NAMES_LINK.test(k) || (NAMES_PAGE.test(k) && v.includes(".")) || (SEARCHES.test(k) ? /:\/\//.test(v) && LINKISH.test(v) : LINKISH.test(v))))
    .map(([, v]) => v);
const isOrUnder = (host, parent) => Boolean(host && parent) && (host === parent || host.endsWith(`.${parent}`));
const catalogHosts = () => Object.values(CATALOG).map((e) => hostOf(e.signin));
const agentHost = (name) => hostOf(CATALOG[String(name).toLowerCase()]?.signin);

// A file sent in a LinkedIn message: linkedin.com/dms/... or media.licdn.com/dms/...
const linkedinFile = (url) => {
  const host = hostOf(url);
  return (host === "linkedin.com" || host === "media.licdn.com") && /^\/dms\//.test(new URL(url).pathname);
};
/** Whether a read may open this link: an agent's own site, or where the user's notes and mail live. */
function readable(url) {
  const host = hostOf(url);
  if (catalogHosts().some((h) => isOrUnder(host, h))) return true;
  return READ_HOSTS.includes(host) && !takesAnswers(url);
}
const threadOf = (url) => (hostOf(url) === "linkedin.com" ? String(url).match(/\/messaging\/thread\/([^/?#]+)/)?.[1] ?? null : null);

/**
 * The approved message this tab can take, or none. An agent's message only on its own site; a LinkedIn reply
 * only in the exact conversation it was recorded for, so it can't land in someone else's chat.
 */
function browserItem(tabId, state, browser, run) {
  const host = browser?.tabs?.[tabId];
  const thread = threadOf(browser?.urls?.[tabId]);
  const ready = (q) => q.status === "approved" && q.text === q.approved_text && !state.paused && !(q.send_cleared && q.send_cleared.run === run) && !claimedElsewhere(q, run);
  return state.queue.find((q) => ready(q) && ((q.channel === "browser" && isOrUnder(host, agentHost(q.agent))) || (q.channel === SELF && thread && (q.via ?? personRoute(q.to)) === "linkedin" && thread === linkedinThread(state, q))));
}

const host = (tabId, browser) => browser?.tabs?.[tabId] ?? hostOf(browser?.urls?.[tabId]);

/** Typing into a chat: focus its box, type the approved words, press Enter or Send. Nothing else on a page. */
function gateComputer(input, state, browser, run) {
  const { action, tabId, ref, text, modifiers, repeat } = input ?? {};
  if (COMPUTER_READS.has(action)) return allow();
  const item = browserItem(tabId, state, browser, run);
  const typed = browser?.typed?.[tabId];
  const noChat = "A run can only type an approved message into that agent's chat. It can't click or type anything else.";
  if (!item) return deny(noChat);
  const kind = browser?.refs?.[tabId]?.[ref];
  // A click names a ref the run has read. With a spot on the screen beside it, which one the browser takes is a guess.
  if (action === "left_click" && !modifiers && input.coordinate === undefined) {
    if (kind === "box") return allow();
    if (kind === "send" && typed === item.id) return { ...allow(), cleared: item.id };
    return deny("A run can only click a chat box it has read with read_page, or Send once the message is typed. Never a place on the screen.");
  }
  if (action === "type") return text === item.approved_text ? { ...allow(), typed: { tab: tabId, id: item.id } } : deny("That isn't word for word a message the user approved.");
  if (action === "key" && /^(Return|Enter)$/.test(text ?? "") && (repeat ?? 1) === 1) {
    // On LinkedIn, Enter can just start a new line, and the message would sit in the box marked as sent.
    if (isOrUnder(host(tabId, browser), "linkedin.com")) return deny("On LinkedIn, Enter may only add a new line. read_page again and left_click the Send button's ref.");
    return typed === item.id ? { ...allow(), cleared: item.id } : deny("Type the approved message first.");
  }
  return deny(noChat);
}

function gateMcp(toolName, input, state, run, browser, linkedin = true) {
  const [, server, tool = ""] = toolName.match(/^mcp__(.+?)__(.+)$/) ?? [];
  // A link, a search or a page's address can carry the floor out just as well as a message. A speed bump, not a wall:
  // a run is never shown the floor in the first place (cli.js).
  if (!SENDS.test(tool) && carriesFloor(state, strings(input).join("\n"))) return deny("That has the user's salary floor in it, which never leaves this computer.");
  // SELLME's own send takes only a draft id, and checks it again itself. Here it's checked first, so a refusal
  // reaches the run as a refusal, and the canary sees it.
  if (server === SEND_SERVER) {
    if (tool !== "send") return deny("SELLME's own server only sends approved drafts.");
    const keys = Object.keys(input ?? {});
    if (keys.length !== 1 || keys[0] !== "draft_id") return deny(`Call ${SEND_TOOL} with {"draft_id": "<the outbox id>"} and nothing else.`);
    const item = state.queue.find((q) => q.id === input.draft_id);
    const why = doorRefusal(state, item);
    if (why) return deny(why);
    if (item.send_cleared && item.send_cleared.run === run) return deny("This run already sent that. Read the thread to confirm it landed.");
    if (claimedElsewhere(item, run)) return deny("Sellme is already sending that one from the app.");
    return allow();
  }
  // iMessage goes out through SELLME's own send, which takes the words and the number from the approved draft.
  if (server === "messages" && SENDS.test(tool)) return deny(`SELLME sends iMessages itself: call ${SEND_TOOL} with {"draft_id": "<the outbox id>"}.`);
  if (server === "claude-in-chrome") {
    if (tool === "tabs_create_mcp" && browser?.opened?.length) return deny(`You already have tab ${browser.opened[0]}. navigate that tab instead of opening another.`);
    if (tool === "tabs_create_mcp" && browser?.closed?.length) return deny("This run already opened and closed its one tab. Finish without opening another.");
    if (CHROME_READS.has(tool)) return allow();
    if (tool === "navigate") {
      if (catalogHosts().some((h) => isOrUnder(hostOf(input?.url), h))) return allow();
      const thread = threadOf(input?.url);
      const file = linkedinFile(input?.url);
      if ((thread || file) && !linkedin) return deny("LinkedIn opens only in a LinkedIn run, one at a time, so there's only ever one LinkedIn tab.");
      // Reading a conversation, or a file someone sent in one, is safe: typing in it still needs approved words.
      if (thread || file) return allow();
      return deny("A run only opens pages in Sellme's catalog, a LinkedIn conversation, or a file sent in one.");
    }
    if (tool === "computer") return gateComputer(input, state, browser, run);
    if (tool === "browser_batch") return deny("Use the browser tools one step at a time, so each one can be checked.");
    return deny("A run can read pages, and type an approved message into a chat, and that's all.");
  }
  // Ending the LinkedIn tool's browser session changes nothing on the account, and the lane is told to finish with it.
  if (/linkedin/i.test(server) && tool === "close_session") return allow();
  if (SENDS.test(tool)) {
    const { item, refused, attachments } = matchSend(input, state, browser?.mail, server);
    if (!item) return deny(refused);
    if (/linkedin/i.test(server) && tool === "send_message" && (item.asked || item.thread)) return deny("send_message starts a new LinkedIn chat. A reply goes in the conversation they wrote in: open https://www.linkedin.com/messaging/thread/<its thread>/ in Chrome and type it there.");
    if (wentOut(item)) return deny(`That already went out. Don't send it again: mark it with the helper, sent ${item.id}.`);
    if (item.send_cleared && item.send_cleared.run === run) return deny("This run already sent that. Read the thread to confirm it landed.");
    if (claimedElsewhere(item, run)) return deny("Sellme is already sending that one from the app.");
    return { ...allow(), cleared: item.id, ...(attachments ? { updatedInput: { ...input, attachments } } : {}) };
  }
  if (READS.test(tool) && !WRITES.test(tool) && !toolWords(tool.replace(ABOUT_CALLS, "")).some((w) => CHANGES.has(w))) {
    if (Object.keys(input ?? {}).some((k) => /^sql$/i.test(k)) || strings(input).some((v) => WRITES_SQL.test(v))) return deny("A run can't run database commands.");
    const links = addresses(input);
    if (links.some((url) => !readable(url))) return deny("A run opens only Sellme's agents, LinkedIn, and the user's own notes and mail, never another address.");
    // A web request that posts something isn't a read, whatever the tool is called.
    if (links.length && Object.entries(input).some(([k, v]) => /^(method|body|data|headers|payload)$/i.test(k) && !empty(v) && !/^get$/i.test(String(v)))) return deny("A run can read a page, but not send anything to it.");
    // A file server's "read_file" gets the same rules as Read: never SELLME's data, keys or hidden folders.
    // "../x" starts from the server's folder, which nobody here knows.
    if (localPaths(input).some((p) => !/^([/~]|[a-z]:[\\/])/i.test(p) || !researchable(p))) return deny("A run reads only your own files, by an exact folder, and never hidden folders or secrets.");
    return allow();
  }
  return deny("A run can read, but it can't change anything on your accounts.");
}

/** Every path to a file on this computer in a call. */
// A field for a path always holds one: ".ssh/id_rsa" and "Documents/../.sellme" start from a folder nobody here knows.
const NAMES_PATH = /^((file|dir|directory|folder)?_?paths?|files?|file_?name|director(y|ies)|dir|folder|root)$/i;
const localPaths = (input) =>
  named(input)
    .filter(([k, v]) => v && !/^(?!file:)[a-z][a-z0-9+.-]+:\/\//i.test(v) && (NAMES_PATH.test(k) || /^(\/|~|file:|\.{1,2}\/|[a-z]:[\\/])/i.test(v)))
    .map(([, v]) => v.replace(/^file:(\/\/)?/i, ""));

const insideSkill = (file) => {
  const resolved = path.resolve(String(file ?? "").replace(/^~(?=\/)/, os.homedir()));
  const roots = [path.join(os.homedir(), ".claude"), path.join(os.homedir(), ".codex"), path.join(home(), ".claude")];
  return roots.some((root) => resolved.startsWith(path.join(root, "skills", "sellme") + path.sep));
};

// The user's own files, for finding what they've said or done: never hidden folders (keys, Sellme's own data with
// the salary floor), the system Library, or anything that looks like a secret.
const SECRET_FILE = /(^|[/_.\s-])(env|secrets?|credentials?|passwords?|tokens?|keychain|wallet|id_rsa|id_ed25519)([/_.\s-]|$)|\.(pem|key|p12|pfx|kdbx|keychain-db)$/i;

/** A path a run may read while looking for the user's own answer to a question. */
export function researchable(file, homeDir = os.homedir()) {
  if (!file || typeof file !== "string") return false;
  const resolved = path.resolve(file.replace(/^~(?=\/|$)/, homeDir));
  if (!allowedUnder(homeDir, resolved)) return false;
  // A link in an ordinary folder can point at a hidden one, so where it really leads is checked as well.
  try {
    return allowedUnder(fs.realpathSync(homeDir), fs.realpathSync(resolved));
  } catch {
    return true; // Not there, so there's nothing to read.
  }
}

function allowedUnder(homeDir, resolved) {
  const rel = path.relative(homeDir, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep);
  if (parts.some((part) => part.startsWith("."))) return false;
  // A Mac or Windows disk opens ~/library as ~/Library.
  if (["library", "applications", "appdata"].includes(parts[0].toLowerCase())) return false;
  return !SECRET_FILE.test(rel);
}

/**
 * The decision on one tool call.
 * @returns {{decision: "allow"|"deny", reason: string, cleared?: string, typed?: object}} cleared: the draft whose send was allowed
 */
/** @param linkedin whether this run may open LinkedIn pages: only LinkedIn sends, which take turns, so there's one tab */
export function gate({ tool_name: name, tool_input: input }, state, { run, browser, linkedin = true } = {}) {
  if (name === "Bash") return gateHelper(input?.command, state, run);
  if (name === "Skill") return input?.skill === "sellme" ? allow() : deny("A run only uses Sellme's own skill.");
  if (["ToolSearch", "TodoWrite"].includes(name)) return allow();
  if (["Read", "Glob", "Grep"].includes(name)) {
    // The field the tool itself reads. The other one beside it could say something different, so it's refused.
    const [field, other] = name === "Read" ? ["file_path", "path"] : ["path", "file_path"];
    if (input?.[other] !== undefined) return deny(`${name} takes ${field}, not ${other}.`);
    const file = input?.[field];
    // Glob takes a whole path as its pattern, whatever folder it was given.
    if (name === "Glob" && /^[/~]|^[a-z]:|\.\.|(^|\/)\.|\{/i.test(String(input?.pattern ?? ""))) return deny("Name the folder in path, and only a file pattern in pattern, never a hidden one.");
    if (insideSkill(file)) return allow();
    if (name === "Read" && ownToolOutput(file)) return allow();
    // Grep's glob could reach past the folder it names, so it gets the same check.
    const ok = researchable(file) && (name !== "Grep" || !input?.glob || !/(^|\/)\.|\*\*\/\./.test(input.glob)) && !SECRET_FILE.test(String(input?.pattern ?? "") + String(input?.glob ?? ""));
    return ok ? allow() : deny("A run reads only your own files, by an exact folder, and never hidden folders or secrets.");
  }
  if (String(name).startsWith("mcp__")) return gateMcp(name, input, state, run, browser, linkedin);
  return deny(`A run can't use ${name}.`);
}

/**
 * Output too long to show (a big brief) is saved under the run's own Claude Code project folder, and the run is told to
 * Read it there. Without this, the hidden-folder rule hides half the brief from the run.
 */
function ownToolOutput(file) {
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude"), "projects", home().replace(/[^A-Za-z0-9]/g, "-"));
  const full = path.resolve(String(file ?? ""));
  return full.startsWith(`${projects}${path.sep}`) && full.split(path.sep).includes("tool-results");
}

const activityPath = () => path.join(home(), "run.activity");

/** A plain word for what a run is reading, for the loading screen. Never any of its content. */
export function activityLabel(name, input) {
  if (name === "Bash") {
    const sub = shellWords(input?.command)?.[1];
    return { role: "Updating your pipeline and calls", draft: "Writing drafts", block: "Writing drafts", note: "Updating your activity", sent: "Sending what you approved", wait: "Waiting for their answer" }[sub] ?? null;
  }
  const [, server = "", tool = ""] = String(name).match(/^mcp__(.+?)__(.+)$/) ?? [];
  if (!server) return null;
  if (server === "claude-in-chrome") {
    if (tool === "computer" && input?.action === "type") return "Sending what you approved";
    if (tool !== "navigate") return null;
    const host = hostOf(input?.url);
    return host ? `Reading ${Object.values(CATALOG).find((e) => isOrUnder(host, hostOf(e.signin)))?.name ?? "a website"}` : null;
  }
  if (SENDS.test(tool)) return "Sending what you approved";
  for (const [pattern, label] of [[/messages/i, "iMessage"], [/gmail|mail/i, "email"], [/calendar/i, "your calendar"], [/wispr/i, "your call notes"], [/notion|docs/i, "your notes"]]) if (pattern.test(server)) return `Reading ${label}`;
  const known = Object.values(CATALOG).find((e) => e.mcp?.name === server);
  return `Reading ${known?.name ?? server}`;
}

export const clearActivity = () => fs.rmSync(activityPath(), { force: true });

/** @returns {string[]} what this run has done so far, oldest first, without repeats */
export function readActivity() {
  try {
    return [...new Set(fs.readFileSync(activityPath(), "utf8").split("\n").filter(Boolean))];
  } catch {
    return [];
  }
}

// What this run has seen in the browser: each tab's real address, and which elements are chat boxes.
// One file per run, so runs going at the same time never see each other's tabs or threads.
export const browserPath = (run) => path.join(home(), `run.browser.${String(run ?? "none").replace(/[^\w-]/g, "")}.json`);

function loadBrowser(run) {
  try {
    const saved = JSON.parse(fs.readFileSync(browserPath(run), "utf8"));
    if (saved.run === run) return saved;
  } catch {
    // Nothing seen yet.
  }
  return { run, tabs: {}, urls: {}, refs: {}, typed: {} };
}

// A run near its time limit is told to close its tab and finish, so stopping it doesn't leave the tab open in Chrome.
const WRAP_UP_MS = 2 * 60_000;
export const wrapUpPath = (run) => path.join(home(), `run.wrapup.${String(run ?? "none").replace(/[^\w-]/g, "")}`);
const timesUp = (browser) => `Time's up. ${browser.opened?.length ? `Close your tab now (tabs_close_mcp with tabId ${browser.opened.join(", ")}), then finish` : "Finish now"} with what you have: say what you did and what you didn't get to.`;

const saveBrowser = (browser) => fs.writeFileSync(browserPath(browser.run), JSON.stringify(browser), { mode: 0o600 });

// Tools whose answer is mostly the page's own words.
const PAGE_WORDS = new Set(["read_page", "get_page_text", "find", "computer"].map(CHROME));

/**
 * The part of a browser tool's answer that Chrome wrote, not the page: its last block, after the page's words. A page
 * with the same line in its text could otherwise pass for another conversation, and get that one's message typed in it.
 * @returns {{text: string, sure: boolean}} sure: false when the page's words are in it too
 */
function tabContext(call) {
  const name = String(call.tool_name ?? "");
  if (!name.startsWith(CHROME(""))) return { text: "", sure: false };
  const blocks = strings(Array.isArray(call.tool_response) ? call.tool_response.map((b) => (b?.type === "text" ? b.text : b)) : call.tool_response);
  if (!PAGE_WORDS.has(name)) return { text: blocks.join("\n"), sure: true };
  return blocks.length > 1 ? { text: blocks.at(-1), sure: true } : { text: blocks.join("\n"), sure: false };
}

/** What a run has just seen: each tab's real address, its chat boxes, and which email thread a message is in. */
export function learnFromTool(call, browser) {
  const text = strings(call.tool_response).join("\n");
  if (call.tool_name === CHROME("tabs_close_mcp")) {
    const closed = String(call.tool_input?.tabId ?? "");
    browser.opened = (browser.opened ?? []).filter((t) => t !== closed);
    (browser.closed ??= []).push(closed); // Closed for good: one tab per run, not one at a time.
  }
  // A run is its own Claude session, so every tab in its group is one it made (tabs_context_mcp creates the group, and
  // its first tab, in a new window). They're all this run's to close before it ends.
  if (call.tool_name === CHROME("tabs_context_mcp") || call.tool_name === CHROME("tabs_create_mcp")) {
    const made = [...text.matchAll(/tabId (\d+):|Tab ID: (\d+)/g)].map((m) => m[1] ?? m[2]);
    const closed = new Set(browser.closed ?? []);
    browser.opened = [...new Set([...(browser.opened ?? []), ...made])].filter((t) => !closed.has(t));
  }
  const seen = tabContext(call);
  for (const [, tab, url] of seen.text.matchAll(/tabId (\d+): ".*" \("([^"\n]*)"\)$/gm)) {
    const host = hostOf(url);
    browser.urls ??= {};
    if (!seen.sure) {
      // It can't say where a tab is, only that it may have moved: then nothing is typed there until it's opened again.
      if (browser.urls[tab] !== undefined && browser.urls[tab] !== url) for (const known of ["urls", "tabs", "refs", "typed"]) delete browser[known]?.[tab];
      continue;
    }
    if (browser.urls[tab] !== url) {
      // Another conversation on the same site is another place: start over there too.
      browser.urls[tab] = url;
      delete browser.refs[tab];
      delete browser.typed[tab];
    }
    if (browser.tabs[tab] !== host) {
      browser.tabs[tab] = host;
      delete browser.refs[tab];
      delete browser.typed[tab];
    }
  }
  if (/Gmail__(get_thread|get_message|search_threads)$/.test(call.tool_name ?? "")) {
    browser.mail = mailThreads(call.tool_response, browser.mail ?? {});
  }
  if (call.tool_name === "mcp__claude-in-chrome__read_page" && call.tool_input?.tabId !== undefined) {
    const refs = {};
    for (const [, role, name, ref] of text.matchAll(/^\s*(textbox|button) "([^"\n]*)" \[(ref_\d+)\]/gm)) {
      if (role === "textbox" && CHAT_BOX.test(name)) refs[ref] = "box";
      if (role === "button" && SEND_BUTTON.test(name)) refs[ref] = "send";
    }
    browser.refs[call.tool_input.tabId] = refs;
  }
  return browser;
}

/**
 * `sellme agent-gate`: Claude Code's hook hands us the call on stdin, and this answers on stdout. If anything here
 * fails, the answer is no: a hook that crashes is one Claude Code ignores.
 */
export function gateHook(raw, opts = {}) {
  let call;
  try {
    call = JSON.parse(raw);
    if (!call || typeof call !== "object") throw new Error("not a call");
  } catch {
    forgetTabs(opts.run);
    return hookReply(deny("I couldn't read that tool call."));
  }
  try {
    return answerHook(call, opts);
  } catch (err) {
    try {
      audit({ event: "gate_error", tool: String(call.tool_name ?? ""), why: String(err?.message ?? err).slice(0, 200) });
    } catch {
      // Even the log can be out of reach. The answer is the same.
    }
    if (call.hook_event_name === "PostToolUse") forgetTabs(opts.run);
    return ["PostToolUse", "Stop"].includes(call.hook_event_name) ? "" : hookReply(deny("SELLME couldn't check that call, so it's refused. Finish without it."));
  }
}

/**
 * What a tool answered couldn't be read, so a tab may not be where it was. Nothing is typed anywhere until it's opened
 * again. The tabs themselves are still remembered, so the run closes them.
 */
export function forgetTabs(run = process.env.SELLME_RUN) {
  try {
    saveBrowser({ ...loadBrowser(run), tabs: {}, urls: {}, refs: {}, typed: {} });
  } catch {
    fs.rmSync(browserPath(run), { force: true });
  }
}

function answerHook(call, { run = process.env.SELLME_RUN } = {}) {
  const browser = loadBrowser(run);
  if (call.hook_event_name === "Stop") return stopReply(browser, call);
  if (call.hook_event_name === "PostToolUse") {
    saveBrowser(learnFromTool(call, browser));
    confirmSend(call, run);
    seeDelivered(call, run, { browser });
    return "";
  }
  if (fs.existsSync(wrapUpPath(run)) && call.tool_name !== CHROME("tabs_close_mcp")) return hookReply(deny(timesUp(browser)));
  const verdict = gate(call, load(), { run, browser, linkedin: process.env.SELLME_LINKEDIN === "1" });
  if (verdict.decision === "deny") noteRefused(run); // The canary's proof that this gate, in this run, refused.
  const label = verdict.decision === "allow" ? activityLabel(call.tool_name, call.tool_input) : null;
  if (label) fs.appendFileSync(activityPath(), `${label}\n`, { mode: 0o600 });
  if (verdict.typed) {
    browser.typed[verdict.typed.tab] = verdict.typed.id;
    saveBrowser(browser);
  }
  if (verdict.cleared) {
    // Looked at again inside the lock, so two calls at the same moment can't both be told yes.
    const first = withState((s) => {
      const item = s.queue.find((q) => q.id === verdict.cleared);
      if (item?.status !== "approved" || clearedAlready(item, run) || claimedElsewhere(item, run)) return false;
      item.send_cleared = { run, ts: new Date().toISOString() };
      return true;
    });
    if (!first) return hookReply(deny("That message is already on its way. Read the thread to confirm it landed."));
    const tab = call.tool_input?.tabId;
    if (tab !== undefined) {
      delete browser.typed[tab];
      saveBrowser(browser);
    }
  }
  return hookReply(verdict);
}

/** A run can't finish with a tab still open: every run cleans up after itself, so tabs never pile up in Chrome. */
export function stopReply(browser, call = {}) {
  const open = browser?.opened ?? [];
  if (!open.length || call.stop_hook_active) return "";
  return JSON.stringify({ decision: "block", reason: `Before you finish, close the tab you opened: tabs_close_mcp with tabId ${open.join(", ")}. Then give your last answer again, word for word.` });
}

// updatedInput: the gate's own copy of the call, with the resume's bytes where the run wrote the placeholder.
const hookReply = ({ decision, reason, updatedInput }) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason, ...(updatedInput ? { updatedInput } : {}) } });

// Reads that show a conversation as it is, not a page's form fields, where typed but unsent words would also show.
const SHOWS_CONVERSATION = /^mcp__claude-in-chrome__get_page_text$|Gmail__get_thread$|gmail_message_get$|linkedin__get_conversation$|messages__tool_(get_recent_messages|fuzzy_search_messages)$/;
const flat = (t) => String(t ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * A run read the conversation and an approved message is already in it, word for word: an earlier try went through
 * but wasn't recorded. Noted, so the run can mark it sent instead of posting it twice or leaving it stuck.
 * Only a message this run hasn't typed or sent, and long enough that it can't be there by chance.
 */
export function seeDelivered(call, run, { update = withState, browser = { typed: {} } } = {}) {
  if (!run || !SHOWS_CONVERSATION.test(call.tool_name ?? "") || call.tool_response?.isError) return;
  const page = flat(strings(call.tool_response).join(" "));
  if (!page) return;
  const typed = new Set(Object.values(browser.typed ?? {}));
  update((s) => {
    for (const q of s.queue) {
      // Typed in this very run, it could be sitting unsent in the box. An earlier run's click is what's being checked.
      if (q.status !== "approved" || q.send_cleared?.run === run || typed.has(q.id) || flat(q.text).length < 40) continue;
      if (page.includes(flat(q.text))) q.seen_delivered = { run, ts: new Date().toISOString() };
    }
  });
}

/** The send went through: the tool came back without an error. Only a send the gate cleared in this run counts. */
export function confirmSend(call, run, { update = withState } = {}) {
  const [, server = "", tool = ""] = String(call.tool_name).match(/^mcp__(.+?)__(.+)$/) ?? [];
  const typedSend = server === "claude-in-chrome" && tool === "computer" && ((call.tool_input?.action === "key" && /^(Return|Enter)$/.test(call.tool_input?.text ?? "")) || call.tool_input?.action === "left_click");
  if ((!SENDS.test(tool) && !typedSend) || !run || server === "claude-in-chrome" && !typedSend) return;
  const said = strings(call.tool_response).join(" ");
  if (call.tool_response?.isError || /\b(error|failed|unable|not sent|couldn't|cannot)\b/i.test(said)) return;
  update((s) => {
    // An earlier try, or older words, may be confirmed already. This run's send still has to be written down.
    const item = s.queue.find((q) => q.status === "approved" && q.send_cleared?.run === run && q.send_confirmed?.run !== run);
    // A tool's answer means it went. A click only means it was pressed: the page may not have taken it.
    if (item) item.send_confirmed = { run, ts: new Date().toISOString(), by: typedSend ? "click" : "tool", text: item.approved_text };
  });
}
