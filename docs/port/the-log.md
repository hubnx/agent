# Step 4, the log: what OpenClaw records and shows, and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): `src/audit`, `src/logging`, `src/agents/failover`, the cron
failure notices, `docs/{logging,gateway/audit,automation/cron-jobs/delivery}.md`. (`src/transcripts`, first listed
for this step, holds meeting transcripts, not conversations.) Competitors: Claude (Cowork, scheduled
tasks), ChatGPT Work and Codex, OpenAI's dots, Meta's Muse, Manus, Gemini's agent, Zapier and IFTTT; their
facts and quotes are summarized below with their sources. Ours: `core/src/agent/activity.ts` and
`failure-notice.ts` (built 2026-11-13).

## What OpenClaw does

- **Seven stores**: an audit ledger of metadata only (run and tool started or finished, a fixed error code),
  approval receipts with a reason code each, daily file logs, full transcripts, scheduled-job runs, usage
  and cost, meeting transcripts. About 33,000 non-test lines.
- **Seven surfaces**: `/status`, `/usage`, `/verbose` in chat; Logs, Activity (model-written recaps), a live
  feed lost when the tab closes, a run inspector ("attribution-only", "unsupported") and a Usage page on the web.
- **Failures in plain words**, fixed per classified cause ("⚠️ The AI service needs a short break…", "Some
  actions may have completed; check their results before continuing"), with two flaws: scheduled-job notices
  leak codes into chat (`Cause: semantic_stall`), and the scheduler "does not infer execution failure from
  assistant prose", so a run that did nothing counts as a success.
- **Its own traps**: "absence of a row proves nothing" (best-effort writes); raw provider errors are never
  shown ("can echo prompts, tool results, or masked credentials"); logs are masked when read but tool
  arguments and results never are; file logs are deleted after 24 hours.

## What competitors show, and what people say

| Product | Shows | Failures | Complaint |
|---|---|---|---|
| Gemini's agent | Each step: completed, current, planned; files read or changed | None described ("monitor your task regularly") | — |
| Claude scheduled tasks | "Last run failed, will try again", "Needs input", "Didn't run" | First failure and final outcome | A hung task spent $1,031.92 in 48 h with "no spend cap, no alert" (#85912); runs that did nothing report `succeeded` (#95272) |
| Meta's Muse | "A complete audit trail" (Meta) | Not described | Asked what it read, Muse answered wrongly; Meta: it "was confused and gave an incorrect explanation" (TechCrunch, 2026-09-30) |
| OpenAI's dots | An activity view of tasks and their steps | Not described | One dot used 307,000 tokens in a day unprompted (The Register, 2026-10-13) |
| Manus | Shareable replays of a run | — | — |
| Zapier | Runs newest first, a status per step, data in and out, 60 days | Error e-mails, immediately or hourly | "Both times a customer told me before Zapier did" (community, 2026-09-06) |

**What people praise**: watching each step, replaying a run, a status per step. **What they complain of**:
silent failures, runs marked successful that did nothing, spending with no alert, errors written for
engineers, an audit trail nobody can find, agents misexplaining their own actions.

## Decided (2026-11-13)

- **The person's log is built from recorded events in fixed wording, never written by the model.** One plain
  sentence per event, newest first: "Sent an e-mail to Ann · can't be undone", "Asked to pay $40 · you said
  no", "Replied · 2¢", "Stopped: the AI service didn't answer". An agent's account of itself is not a log
  (Muse); recorded facts in fixed words are the only version a person can trust.
- **Approvals become log events**: what was asked, where the instruction came from, and the answer (yes,
  no, always, no answer in time, or a standing yes used). Today the gate decides without leaving a trace.
- **Honest states**: "may have partly happened" for a stopped turn, "outcome unknown" where a tool can't say.
- **Money in every view**: each turn's cost and today's and this month's totals against the cap.
- **Secrets masked when shown**: keys and tokens in tool inputs and results are masked in the log the person
  reads (OpenClaw masks its logs but not tool arguments or results). The JSON Lines file itself is the person's
  own record on their own computer, kept whole.
- **Failures told once, in fixed plain words keyed to their kind**: what failed, what had already happened,
  one next step. Never a provider's raw text or a code. Written without calling the model, so a notice still
  arrives when the model is what failed.
- **Spending alerts**: half and four fifths of the cap, and the cap reached (the $1,031.92 and 307,000-token
  cases).
- **Small surfaces, in the chat**: `/log` (the latest actions, today by default) and `/cost`. No dashboard in v0;
  the app's view comes with v1. Scheduled jobs' grouped incidents and "didn't run" notices come with step 6.

## Built

- `activityLines` (`agent/activity.ts`): the person's log from recorded events, one fixed sentence each, newest
  first, in their time zone, with costs, the source of each request, honest part-way states and keys hidden.
- Approval events (`session-log.ts`, written by `agent/guard.ts`): every judgment, asked or not.
- `failureNotice` (`agent/failure-notice.ts`), on every `turn_ended` reply as `notice`: fixed words per kind of
  failure, what had already happened, one next step; never a provider's raw text.
- `SpendLedger.summary` for `/cost`: today and this month. The `/log` and `/cost` commands themselves bind
  when the first channel arrives (step 8).
