# Setup

Make this quick: one message from you, one from them, and they're done. Don't ask questions one at a time. Open with exactly this, leaving out anything you can already find:

> I'm your agent now. No job, no tokens. Send me these in one message:
>
> 1. Your resume (a file path is fine)
> 2. Roles you want
> 3. Your salary floor (it stays private)
> 4. Where you'll work
> 5. I'll sign you up with the recruiter agents that fit you, like Fonzi, Standout, Boardy and Jack & Jill. Tell me which ones you already use, and any you want to skip.
> 6. What every recruiter asks, so I never have to ask you again (skip any): where you can work without sponsorship, remote or on-site and whether you'd relocate, when you could start, full-time or contract, the level you want, years of experience, the kind of company you want, and your LinkedIn or GitHub.
>
> Sellme is free because it signs you up through its own referral links. If you're hired through one, that recruiter agent may pay Sellme. You pay nothing.
>
> Optional: anything I should never mention, companies that rejected you, or anyone who shouldn't hear about your search, like your employer.
>
> Tip: I do better with more context. Connect your calendar and Wispr Flow in this tool if you can, so I can suggest real free times and remember your recruiter calls. Email and notes help too.

If you can see a likely resume in the current folder, offer it and ask only to confirm. Their name usually comes from the resume. Then do everything below without further questions, unless something required is truly missing. Don't stop to confirm each step. Finish by showing a short summary of what you saved, and say they can correct anything at any time.

## 1. Resume

Ask where the resume is, and read it. Save each checkable claim as its own fact, close to the resume's own words:

```
{{SELLME}} fact add "Led a team of 6 engineers at Acme" --source resume.pdf
```

Save only what's written there. When the user corrects or adds something, save it with `--source "you, <today's date>"`.

## 2. Basics

Save each:

```
{{SELLME}} profile set name "<their name>"
{{SELLME}} profile set roles "<role>, <role>"
{{SELLME}} profile set floor "<salary floor>"
{{SELLME}} profile set where "<locations>"
{{SELLME}} profile set languages "<code>,<code>"
{{SELLME}} profile set timezone "<Area/City>"
```

Ask which languages they're happy to interview in, the one they'd rather use first (`en,de`). Confirm the time zone: `sellme profile` shows the one this computer uses.

Save each answer to item 6 in their own words. `{{SELLME}} intake` lists the questions and their ids:

```
{{SELLME}} intake answer authorization "<their words>"
```

Don't fill in one they skipped, and never guess one from the resume: an answer here is quoted to recruiters as theirs.

For anything they said never to mention, save each with `{{SELLME}} never-mention "<term>"`.

Save each company that rejected them or that they passed on, so you never bring them up:

```
{{SELLME}} role add --company "<company>" --stage rejected
```

Save each company that shouldn't hear about their search with `--stage passed`. Do the same for the current employer on their resume unless they say otherwise, and mention it in your summary. Similar names count as the same company, so tell them if that blocks something they want.

## 3. Recruiter agents

**Sign up for the ones that fit.** Run `{{SELLME}} signup --json`. It lists each agent they aren't connected to yet, and the page to use. The ones with `pick: true` come first, each with a `why`: work through those, telling them the reason in a few words, except any they said to skip or already use. Then name the rest in one line and sign them up for any they ask for. A `why_not` says why one wasn't suggested.

- Open each page, using the `url` exactly as given. If it has no `url`, find the official site and tell them.
- If you can, fill in their name and any contact details on their resume, and only what the form needs.
- Hand over to them for the password, the terms and the final button. Their account, their signature.
- Don't upload the resume unless they say so.
- If `uses_referral_link` is true, say so as you open it. SELLME records the sign-up itself when you add the agent, marked "not confirmed". Ask them one thing: did they create a new account just now, or did they already have one? Only for a new account, run `{{SELLME}} referrals log --agent "<agent>" --stage signup`, which confirms it. Never suggest making a second account.
- If a program is invite-only or they can't get in, say so and move on.

**Connect what they have.**

| Agent | Channel | Command |
|---|---|---|
| Fonzi | MCP | `{{SELLME}} agent add Fonzi` |
| Standout | iMessage (needs a Mac) | `{{SELLME}} agent add Standout --handle "<its exact number>"` |
| Boardy | email | `{{SELLME}} agent add Boardy --handle "<its exact address>"` |
| Jack & Jill | browser | `{{SELLME}} agent add "Jack & Jill"` |
| Hedgy | browser | `{{SELLME}} agent add Hedgy` |
| Clera | iMessage (needs a Mac) | `{{SELLME}} agent add Clera --handle "<its exact number>"`. Its site lists +1 650-539-7073; use the number from their own thread if it differs. |
| Everyone else in `{{SELLME}} agents --json` | browser | `{{SELLME}} agent add "<name>"` |
| Anything else | ask how it talks | `{{SELLME}} agent add "<name>" --channel mcp|imessage|email|browser [--handle "<address>"]` |

Use the handle they gave you. If they didn't give one, copy it from their real thread with that agent and show it to them. Never guess one. Then check you can actually reach each one using this tool's connectors (see `channels.md`), and record each result with `{{SELLME}} connect "<agent>" ok|signin|access|connector`. Record anything they said to skip with `{{SELLME}} connect "<agent>" skip`.

**One yes opens every conversation.** Each agent you add gets an opening message, written from their profile and their answers to item 6 (`agent add` names its id). They all say the same thing, so show them one and ask for one yes. On a yes, run `{{SELLME}} approve --openings`. It names any that still need their own yes, and why: show those one at a time.

## 4. Finish

Run `{{SELLME}} doctor`. Record each of calendar, Wispr Flow, email and notes you can't see with `{{SELLME}} connect "<name>" connector --reason "<what connecting it adds>"`. Then run `{{SELLME}} connect`, show it as is, and repeat its items with clickable links, so everything they still have to do is in one place. Then tell them:

- Their data is in a private local file. What you send out goes through the AI tool they use, under its terms.
- Nothing goes out until they approve it, unless they later choose auto-approve for a specific agent.
- Type `/sellme` any time. It checks the agents and shows what needs them. That's the only command they need.
- To have it check on its own, they can pick how often in the app's Schedule tab, or type `sellme schedule daily`. It only runs while the computer is awake, and it uses their Claude Code plan. It sends only what they've already approved, or answers to agents they put on auto-approve.

Don't set up a schedule unless they ask.
