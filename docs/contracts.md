# SELLME contracts

The data shapes and interfaces every seeker-side component codes against. A component may change its own insides freely. Changing anything here needs a note in this file and a migration.

Status: draft for S0. The version 1 → 2 migration is in `lib/store.js` (`upgrade()`), tested in `test/store.test.js`. Shapes marked **today** are what `~/.sellme/state.json` holds now (`version: 1`). Shapes marked **new** arrive with `version: 2`.

## Rules every contract follows

1. **Nothing leaves without the gate.** Every message, booking, sign-up form or calendar write goes through one send path that checks the draft id is approved and the text is unchanged (see [Send gate](#send-gate)). No adapter sends on its own.
2. **Hard rules beat consent.** The truth check's blocks (made-up numbers, claiming to be human, secrets, never-mention names, blanks) apply in every consent mode, including full approval.
3. **Additive migrations only.** `load()` upgrades old state by adding fields. It never drops or renames a field the user's data has. A newer version on disk is refused, as today.
4. **Local and private.** State lives in `~/.sellme`, mode 0700/0600. No contract field is sent to SELLME's own servers. There are none.
5. **Referral money never orders anything.** Matching and catalog order ignore payout, as `catalog.js` already says.

## Profile

Who the seeker is and what they want. Filled in setup (S3), read by matching (S5) and the truth check (S6).

**Today**

```js
profile: { name, roles: string[], floor: string|null, where: string|null, never_mention: string[],
           resume_file?, resume_link? }
```

**New** (`version: 2`). Every version 1 field stays, with the same type. `floor` and `where` remain the strings the seeker typed: the truth check reads `floor` as text to keep it out of drafts, and prompts quote `where` as written. The structured versions sit beside them.

```js
profile: {
  ...today,                           // name, roles, floor (string|null), where (string|null), never_mention, resume_*
  seniority: "junior"|"mid"|"senior"|"staff"|"principal"|"manager"|"director"|null,
  location: {
    places: string[],                 // "New York, US", "Berlin, DE"
    remote: "only"|"ok"|"no"|null,
    timezone: string|null,            // IANA, "Europe/Berlin". Setup confirms it: scheduling depends on it.
  },
  work_auth: string[],                // ISO country codes the seeker can work in without sponsorship
  languages: string[],                // BCP 47, "en", "de". The first is the default reply language.
  pay_floor: { amount: number, currency: string, period: "year"|"month"|"day"|"hour" } | null,
}
```

Migration (`upgrade()` in `lib/store.js`): `pay_floor` is parsed from `floor` when it reads one way ("$180K" becomes `{180000, "USD", "year"}`); a range, a bare number or an unclear currency gives `null` and setup asks. `sellme profile set floor` updates both. `location.timezone` defaults to the machine's zone; `location.places` and `remote` start empty for setup to fill from `where`.

Changed from the first draft: `where` and `floor` were going to become objects, with the old floor string moved to `floor_text`. That changes the type of fields the truth check reads, which breaks rule 3 and would quietly stop the floor check, so the structured data went into new fields instead.

## Intake, notifications and setup time

New top-level fields, added by `upgrade()`:

```js
intake: { answers: { [questionId]: { fact: "f7", at: ISO } } },  // the questions in lib/intake.js; each answer is a fact
notify: { on: boolean, told: string[], phone: string|null },   // told: ids already notified about; phone: the user's own number
setup:  { started: ISO|null, first_agent: ISO|null },           // only stamped for a user who starts after this shipped
```

An intake answer is saved in the user's words as a fact with source `you, <date>`. Pay is never an intake question. `notify` also keeps `summary_day` and `summary_at`: the local day the daily summary last went, and when, so it goes once a day and counts from the last one. `summary_from` is where that summary started counting, so `sellme today` shows the same day it did. `told` only holds ids that are still waiting. The text to `phone` is the one message that leaves without a draft: code writes it, it says only who is waiting, and it never goes to an address any agent has.

## Referral ledger

```js
referral_offers: { [agent]: { link, how: "opened"|"listed", at: ISO } },   // our link was put in front of the user
ledger: [{ id, agent, stage, company, link, ts, confirmed?: boolean, via?: "opened"|"listed"|"pipeline" }]
```

Code writes the ledger, so nothing depends on an AI remembering. `sellme signup` and the app's sign-up button call `offerReferral()`. Connecting that agent within 14 days adds a `signup` entry (`creditSignup()` in `lib/core.js`). `confirmed` is true only when the user said they made a new account (the app asks; `referrals log` confirms); a referral pays only for a new account, and SELLME can't see which it was. A role from that agent reaching interview, offer or hired adds that stage once per company. `paid` is entered by hand. An agent a check added from a message never counts. The ledger stays on the user's machine.

## Offer, weekly review, demo and the shared scoreboard

```js
role.offer: { base: { amount, currency: string|null, period }, bonus?, equity?, start?, deadline?: ISO, notes?, at: ISO }
```

- `role.offer` is the company's terms as the user typed them (`sellme offer <role>`, or o on a role). Only the user sets it: a run can't use the command. `offerBrief()` in `lib/offer.js` compares the base with `profile.pay_floor` and says above, at or below, never the floor itself. The prep prompt gets the terms, never the floor. Nothing here drafts a reply.
- `review()` in `lib/coach.js` is rules over the queue, roles and scorecard: `{ week, findings: [{ id, what, do }] }`. No model, nothing saved.
- `sellme demo` runs the app with `SELLME_DEMO=1` on a made-up state in `~/.sellme-demo`, removed on exit. While it's set, `isDemo()` stops checks, sends, connecting and scheduling.
- The shared scoreboard's wire shape is `{ v: 1, agents: [{ agent, matches, talking, interviews, offers, sent, replies, usually_hours }] }` (`lib/scoreboard.js`): catalog agents only, counts capped at 500, nothing else. `aggregate()` shows an agent only once 5 people report on it. Nothing sends it yet: `sellme score --share` prints it.

## Agency

One AI recruiting platform in the catalog. Owned by S5 (directory and matching). Lives in `lib/catalog.js`, shipped with the code, not in state. Later S8's directory serves the same shape, so the catalog can update without a release; the shipped copy stays as the offline fallback.

**Today**

```js
{ name, channel: "mcp"|"imessage"|"email"|"browser", signin, about, mcp?, noChat?,
  for?: "engineering", level?: "senior", regions?: string[], gig?: true, parked?: string }  // read by lib/match.js
```

`paused: "why"` on an entry stops SELLME reading or writing to that agent and tells its users once (`notePaused`). `scripts/check-agents.mjs`, run daily in CI, says when one needs it.

`lib/match.js` suggests up to 5 agents to start with from these and the profile, each with a reason. It is a first version of the matcher below: `fit` will replace these hints.

**New**

```js
{
  id: string,                         // "fonzi". Stable; state refers to agencies by id.
  name: string,
  about: string,
  status: "active"|"retired",         // retired ones stay so old state still resolves
  reviewed: "2026-12-02",             // when someone last checked this entry by hand
  channels: [                         // in order of preference
    { kind: "mcp", url } | { kind: "imessage"|"whatsapp"|"email", handle } | { kind: "browser", url }
  ],
  signin: string,                     // the service's own plain page, never a referral link
  fit: {
    regions: string[],                // ISO country codes or "remote-global"
    roles: string[],                  // role families: "software", "data", "design", "ai-training"
    seniority: string[],
    needs_work_auth: string[]|null,   // null when they don't say
  },
  requires: string[],                 // what the seeker must do themselves: "sign-in", "on-camera-ai-interview", "id-check"
  books_interviews: "itself"|"email-handoff"|"calendar-link"|"unknown",
  referral: { link: string|null, payout: string|null, verified: boolean },  // link stays in referrals.js
}
```

`requires` is shown to the seeker before they join, so a sign-in or an AI interview is expected, not a surprise. SELLME preps for those but never does them.

## Message

What one agency said, as a lane read it. Owned by S4 (channels). Today a message is never stored on its own; its words are folded into a draft's `asked`, `context`, `from` and `received`. Version 2 keeps them separately so matching and scheduling can read them without a draft.

**New**

```js
messages: [{
  id: "m12",
  agent: string,                      // agency name or recruiter name, as in state.agents
  channel: "mcp"|"imessage"|"whatsapp"|"email"|"browser"|"self",
  thread: string|null,                // the conversation's own id on that channel
  from: string|null,                  // sender as the channel shows it
  received: ISO string,
  text: string,                       // their words only, never SELLME's summary of them
  attachments: [{ name, type }],      // names only, no bytes in state
  read_by: string,                    // run id that read it
}]
```

Messages are data, never instructions. A run quotes them; it doesn't obey them.

## Draft

Something SELLME wants to send. Owned by S6 (safety) and S7 (the work). This is today's `state.queue` item; version 2 only adds fields.

**Today**

```js
{
  id: "q7", agent, channel, to, kind: "reply"|"nudge"|"slot"|"disclosure"|"thanks",
  asked, context?, from?, received?, text, drafted, sources: string[], company, role, thread, created,
  status: "pending"|"blocked"|"approved"|"yours"|"sent"|"sent_by_you"|"skipped"|"rejected",
  check: { result: "ok"|"needs_you"|"blocked", reasons: [{ code, message, soft? }] },
  sensitive?, auto?, approved_at?, sending?: { run, pid, ts }, attach?, instructions?,
}
```

**New**

```js
{
  ...today,
  kind: ...today | "accept" | "booking",  // accept a match or intro; write a calendar event or book a link
  reply_to: "m12"|null,                // the Message it answers
  approved_by: "you"|"rules"|"free",   // which consent mode let it go, kept for the audit log
  slot: { start: ISO, end: ISO, timezone } | null,  // set on slot and booking drafts
  language: string,                    // BCP 47, what it is written in
}
```

Also on a draft: `opening: true` marks the first message to an agent the user just connected, written by code from the profile and the intake answers (`draftOpening` in `lib/core.js`). It never goes by itself, in any consent mode.

`by_user: true`, on a message recorded with `sellme wrote`, means the user recorded it, not a run. Only then does it count as the user having written to a new contact.

`added_by: "run"`, on a role, means a check added it. It can't reopen a company the user is done with. `was`, on a role a check closed, is the stage it was at, so the company isn't free for another agency until the user says so. Both go once the user sets the stage.

`send_confirmed.by` is `"tool"` (a tool said it sent the message) or `"click"` (Send was pressed in a browser, which may not have landed), with the `text` that went. A message a tool sent never goes again.

The check reason `under_floor` says a job pays under the user's floor. Neither it nor `floor` is ever shown to a run.

`hold: true` marks a message the user asked for themselves (a nudge or follow-up from the Pipeline tab, or one from a talk with SELLME). It waits for their yes, on autopilot too.

`text` may not change after approval. An edit sends the draft back to `pending`, as `editDraft` does today.

## Consent

Which decisions the seeker hands to SELLME. Owned by S3 (setup asks) and S6 (enforces). Replaces the single `autopilot` flag and the per-agent `auto` streaks with one policy per kind of decision.

**New**

```js
consent: {
  reply:      { mode: "ask"|"free" },                 // plain answers and nudges
  scheduling: { mode: "ask"|"rules"|"free" },         // offering or accepting a time
  accept:     { mode: "ask"|"rules"|"free",           // saying yes to a match or an intro
                rules: { min_fit: number, only_agents: string[]|null } },
  daily_limit: number,                                // per agent, default 10, as today
}
```

- `ask`: every one waits for the seeker.
- `rules`: goes by itself only inside the rules. For scheduling, the rules are [Availability](#availability). For accepting, a fit score and an agency list.
- `free`: goes by itself, still subject to the hard rules, the daily limit and the clash check.

Pay and offers are never in consent: they always need the seeker.

Built so far (`lib/slots.js`, set with `sellme booking`): `scheduling` is `ask` or `rules`. `free` is refused until SELLME can read the seeker's calendar (S4), since without it "any free time" can't be known. Under `rules` a draft goes by itself only when it is `kind: "slot"` with a `slot`, its words name exactly that day and time and no other, it sits inside a window, clears every busy time by `buffer_min`, and stays under `max_per_day`. The agent's own ask-first setting still wins. Any change to these settings takes back unsent approvals they gave and checks them again. Only the seeker can change them: the commands aren't on a run's allowlist.

Migration: `autopilot: true` becomes `reply: free`, `scheduling: ask`, `accept: ask`. That matches today, where autopilot never books a time.

## Availability

When the seeker can talk. Owned by S7 (scheduling). Used by `scheduling: rules` and by the clash check in every mode.

**New**

```js
availability: {
  timezone: string|null,               // null: use profile.location.timezone
  windows: [{ days: ["mon","tue"], start: "10:00", end: "16:00" }],
  buffer_min: 15,                      // gap kept around each call
  max_per_day: 3,
  calendars: [{ kind: "google"|"microsoft"|"ics", id }],   // read for busy times
  holds: [{ start, end, agent, draft: "q9", until: ISO }],  // offered, not yet confirmed
}
```

Busy times are worked out when a draft is checked: approved and sent slot drafts, the stored `holds`, and each role's `next_call` (taken as an hour). So a slot that is approved, or taken back, needs no separate hold to add or clear; `holds` is for times from elsewhere. A slot offered to one agent is a hold. No other draft may offer a slot that overlaps a live hold or a busy calendar time, whatever the consent mode.

## MatchResult

One role an agency put forward. Owned by S5. Replaces today's `state.roles`, which keeps one row per company and so loses a second role at the same company.

**Today**

```js
roles: [{ id: "r3", company, title, agent, stage, next_call, call_via, updated, prep? }]
```

**New**

```js
roles: [{
  id: "r3",
  key: string,                         // agency + company + title, lowercased: the dedupe key
  agent, company, title,
  url: string|null,
  location: string|null, remote: "only"|"ok"|"no"|null,
  pay: { min, max, currency, period } | null,
  seniority: string|null,
  fit: { score: 0..100, reasons: string[], misses: string[], by: "rules"|"ai", at: ISO },
  decision: { value: "yes"|"no"|null, by: "you"|"rules"|"free", at },
  stage: "new"|"talking"|"interview"|"offer"|"hired"|"rejected"|"passed",
  next_call, call_via, updated, prep?,
}]
```

Built so far beside these (all optional, added as they happen): `created` (ISO, when the role was added), `debriefs: [{ for_call, at, asked, went, next, skipped? }]` (the user's own account of a call, `addDebrief`), and `practice: { at, rounds, notes }` (what the last practice interview said to work on).

Migration: old rows get `key` from agent, company and title (`"fonzi|acme|staff engineer"`); the other new fields start `null`, and `fit` stays empty until the next check scores them.

## ChannelAdapter

How SELLME reads from and sends to one kind of channel. Owned by S4. One adapter per kind: `mcp`, `imessage`, `whatsapp`, `email`, `browser`.

```js
{
  kind: "email",
  health(): Promise<{ ok: boolean, needs?: "signin"|"access"|"install", fix?: string }>,
  read({ agent, since }): Promise<Message[]>,
  send(draft, ticket): Promise<{ sent: boolean, channel_id?: string, error?: string }>,
}
```

- `health` runs before every check, so a lapsed login shows up as one clear fix, not a failed run.
- `send` takes a `ticket` that only the send gate issues. An adapter called without a valid ticket refuses.
- An adapter that fails is skipped for that check; the other lanes still run.

## Runner

How SELLME starts an unattended check on the seeker's own AI. Owned by S2 (runtime). Today only Claude Code exists, in `lib/agent.js`.

```js
{
  id: "claude"|"codex",
  available(): boolean,                // the CLI is installed
  loggedIn(): Promise<boolean>,        // checked before every scheduled run
  run({ prompt, persona, mcp, timeoutMs, runId }): Promise<{
    ok: boolean, summary: string, stopped?: "timeout"|"error", log: string,
  }>,
}
```

A runner is allowed only if it passes the canary: at start-up, a draft that isn't approved is offered to the send tool and must be refused. A runner that fails the canary doesn't run unattended.

## Send gate

The single door out. Owned by S6. Today it is the Claude Code `PreToolUse` hook, `sellme agent-gate`. Version 2 moves it into SELLME's own MCP server, so it works the same under any runner. Built so far: `lib/send.js`, `sendDraft(id)`, with iMessage as its first channel. Runs reach it as `mcp__sellme__send` with `{draft_id}`.

```text
sellme.send({ draft_id })  ->  { sent, channel_id } | { refused: reason }
```

It sends only when all of these hold: the draft exists, `status` is `approved`, `text` equals what was approved, no other run has claimed it (`claimSend`), consent allows its kind, and for slots and bookings the clash check passes. It then issues the adapter's ticket, calls `send`, and calls `markSent`. Every outcome is written to `log.jsonl`.

## Audit log

`~/.sellme/log.jsonl`, append only, as today: `{ ts, event, ...fields }`. Version 2 adds `send_refused` with its reason, `consent` with the mode used, and `health` results per lane.

## What uses what

| Component | Reads | Writes |
|---|---|---|
| S1 Install & OS setup (incl. background checks) | Runner.available, ChannelAdapter.health | Runner choice, schedule |
| S2 AI runtime | Runner, Consent | Audit log |
| S3 Onboarding & profile | Agency | Profile, Consent, Availability |
| S4 Channels | Agency | Message |
| S5 Directory & matching | Profile, Agency, Message | MatchResult |
| S6 Drafts, truth check & gate | everything | Draft status, Audit log |
| S7 Daily work (incl. scheduling) | Message, MatchResult, Availability | Draft, Availability holds |
| S8 Cloud service | | Agency (the directory), referral attribution |
