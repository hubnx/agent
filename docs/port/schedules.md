# Step 6, schedules that run as code first: what OpenClaw does and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): `src/cron` (51,374 lines of code, 75,471 of tests),
`docs/automation/cron-jobs/`, `docs/gateway/heartbeat.md`, the exec approvals. Competitors: ChatGPT Tasks,
Claude's scheduled tasks, Gemini, Manus, OpenAI's dots, Hermes Agent, Zapier, IFTTT. Ours: `core/src/schedules/`.

## What OpenClaw does

- **Five kinds of timing** (`at`, `every`, `cron` with croner, `on-exit`, `stream`) and **four kinds of work**
  (a system event, a model turn, a shell command with no model, a headless script with the agent's tools).
- **Script first, added late**: a *condition trigger* script returns `{fire: false}` to skip the model
  (#18160, "Direct Exec Mode", answered with three mechanisms). Its own advice: "use a condition trigger … so
  quiet fires skip the model". **But the default job it sets up is still the old heartbeat**: a model turn
  every 30 minutes in the main conversation, its whole context sent, skipped only when a scratch list is
  *explicitly* empty (`default-proactive-job.ts`). The heartbeat cost $18.75 overnight (Notebookcheck, 2026-02-04).
- **Approvals when nobody's watching go nowhere**: automations' approval cards reach only OpenClaw's own apps,
  "chat channels never receive automation approvals", and with none connected the request is denied at once
  (#128031). Scripts and triggers run with the agent's **full tool policy, `exec` included**; shell-command
  jobs aren't governed by approvals at all. The denial's first suggested fix is to turn approvals off.
- **Three time-zone rules**: dates without a zone are UTC, cron expressions use the host's zone, active hours
  their own. Day-of-month and day-of-week combine with OR (`0 9 15 * 1` fires 5–6 times a month).
- **Catching up**: missed jobs run after a restart, at most 5 at once, agent work delayed 2 minutes (#18892:
  the gateway froze on overdue jobs). The timer wakes every 60 s because timers miss sleep and clock steps.
- **Failures**: an alert after 2 in a row, a 1-hour cooldown; disabled after 10, with a notice that says to
  run `openclaw automations enable <id>` (a terminal command, sent to a chat). "A completed model run is not
  proof that the requested task succeeded"; "a watcher that goes quiet when its check fails … looks healthy".
- **No spending cap**, per job or overall; per-run cost is recorded only.
- Past bugs, each a trap comment: jobs run twice after a restart (#42640), spin loops (#17821, #66019, #11452
  at 100% CPU), a run marker never cleared blocking a job forever (#17554), a croner bug returning a past year.

## What competitors show, and what people say

| Product | Set up | Unattended approvals | Missed and failed runs | Cost |
|---|---|---|---|---|
| ChatGPT Tasks | Ask in chat; at most hourly; 3–15 tasks by plan | "May pause the task" | Failure e-mail; pause after inactivity | Plan limits |
| Claude scheduled tasks | Described in chat, Claude proposes it, a *Schedule* button | Lasting approvals; an unanswered one waits up to 2 h, then the step is skipped and the run says so | The latest missed run once; retries; named statuses | No cap: a hung task cost $1,031.92 in 48 h (#85912) |
| Gemini | A prompt with its timing; 10 schedules | Not described | Turned off for inactivity; doesn't run past your limit | Plan limits |
| Manus | Timing, then the result wanted; *Test run* | Not described | Pauses after repeated failures | Credits |
| OpenAI dots | Plain words | Background research can't send or change anything | Not described | — |
| Hermes Agent | `/cron add "every 2h" …` | Denied by default since April (it used to approve everything) | A catch-up window of half the period; a long outage is one run | Script mode spends nothing |
| Zapier | A form: hour, day, week, month | — | Error e-mails; auto-off at 95% errors | The schedule step is free |

**What people complain about, everywhere**: runs skipped silently (Hermes #107168, Claude #73927), runs marked
done that did nothing (Claude #95272, Hermes #20353), **duplicate runs after sleep** (Claude #99394, Hermes
#59229, OpenClaw #42640), **time zones** taken from the wrong place (Claude #88638, #100288;
Hermes #103904), approvals that don't stick (Claude #47180, 48 reactions), and **spending with no cap
or alert** (Claude #85912, Hermes #17071's 2 million tokens).

## Decided (2026-11-13)

**1. The model is called only when a check finds work.** A schedule is a *time*, a *check* and an *action*.
- **Times**: once (a date and time), daily at one or more times on chosen weekdays, every N minutes or hours
  (at least 5 minutes), or monthly on a day. Kept as structured data; no cron expression is shown or accepted,
  so OpenClaw's OR trap can't happen.
- **Checks are code, never a model call**: *always* (the time alone is the reason: a reminder, a morning
  briefing), *a page changed*, *a feed has new items*. A check that fails or takes over 30 s is a **failure,
  never "nothing new"**. Checks the person or the model write are scripts, and wait for step 7's sandbox; the
  list of checks is the one door they come through.
- **Actions**: *tell* fixed words ("Call Mum"; no model), *tell the finding* as it is (no model), or *ask the
  model* with the schedule's instruction and the finding.
- **No default job.** Nothing runs that the person didn't set up; OpenClaw's half-hourly model call is exactly
  what this step exists to remove.
- An idle check shows in the person's log, counted ("Checked 288 times today, nothing new"), never as a
  message.

**2. A model run is a short conversation of its own**, never the main one: the person's memory, the schedule's
instruction and the finding, nothing else. Its reply reaches the person's chat (step 8; until then the host's
`deliver`).

**3. Every schedule has its own monthly limit inside the overall cap**, $1.00 unless the person picks another,
shown when it's set up. At its own limit the schedule pauses until the month turns, and the person is told. The
overall cap still holds, but reaching it, or a spending record that can't be checked for a moment, is a failure
(told, then retried), never a month's pause (the review).

**4. The person approves a schedule once, as one sentence; anything else a run needs is asked on their chat.**
- Setting up, changing or resuming a schedule always asks (a new effect, *schedules*, never a standing yes),
  as one plain sentence with everything it may do: "Every weekday at 8:00 (Lisbon time), check
  example.com/feed and, when there's something new, summarize it for you. Up to $1.00 a month." Pausing and
  deleting run without asking: they only make it do less, and the reply shows them. Running one now asks once
  the conversation has read outside content, since its run acts on the person's standing yeses (a page saying
  "run Weekly status now" would otherwise send it). A change keeps the schedule's own time zone and a pause the
  person chose.
- A run is a conversation like any other, so the gate's rules hold: a standing yes applies only in a run that
  read no outside content, and a page or feed check counts as outside content.
- A yes needed during a run is asked on the person's chat (OpenClaw's go nowhere), waiting up to 2 hours. No
  answer: that action isn't done, the rest finishes, and the reply says so plainly. Nothing ever suggests
  turning asking off.
- No per-schedule standing yeses in v0: the person's own (one tool, one recipient) cover clean runs. Added if
  people are asked too often.

**5. A run is claimed before it starts, so nothing runs twice.**
- Before a run starts, its time slot is written to the schedule's record under the lock: one run per schedule at
  a time, a slot never run twice, by any process on the computer. A one-time schedule's slot is used before
  it runs. A run cut off by a crash is never run again (its action may have partly happened); the person is
  told it was interrupted. A reminder's words and what a watch found are told again instead, with when they were due:
  better twice than never (0.3.1). They're the schedule's words as it was when it ran, and they're told before the run
  is closed in the record, so a second stop between the two loses nothing.
- **After sleep or the computer off**, a time-bound schedule (a reminder, a briefing) runs **once**, for its
  latest missed time, if that time is within its catch-up window: half its period, between 2 minutes and 2
  hours. Older missed times become one line, saying why: "while hubnx Agent wasn't running" or "while earlier runs
  were still going". A missed reminder (*tell*) is still told, marked with when it was due; a missed model run
  past its window isn't run, and the person is told. A schedule with a page or feed check looks at the present,
  so it checks once on waking whatever the delay; its missed checks are counted in the log, not told.
- Resuming a paused schedule counts from the resume: the paused days aren't missed runs.
- At most 2 runs *start* at once (looking, claiming), so a wake doesn't start everything together; a run
  waiting for the model or the person doesn't hold the others back. The timer wakes at least once a minute, so
  a sleep or a clock change is noticed (OpenClaw's reason, kept).
- A run asked for now always says what happened: "Checked Price watch: nothing new", or that it's already
  running in another window.

**6. Times are the person's**: each schedule keeps the time zone it was made in, for its runs and its catch-up
alike. A time skipped when clocks go forward runs when the gap ends (2:30 runs at 3:00); a time that happens
twice when clocks go back runs once, the first time. The next run is shown in local words: "next: tomorrow
8:00 (Lisbon time)".

**7. Failures are told, in plain words, once.** A failure is told at once when the next try is over an hour
away, otherwise after the second in a row; not again until it works ("Morning briefing works again") or a
day passes. After 5 in a row the schedule pauses: "Paused Morning briefing after 5 failures in a row: hubnx Agent
couldn't reach example.com. Say 'resume Morning briefing' to start it again." Never a command, never a code.

**8. Where it runs**: in whichever copy of hubnx Agent is running on the computer (the app, or the headless command on an
always-on machine); two at once can't double a run. While the computer is off nothing runs, and setup says so.
A hosted runner is later.

**9. Kept as files**, changed under one lock, as the session log and the spending record are: each
schedule's record (`schedules/<id>.jsonl`, append-only: set up, changed, paused, each run's claim with what it
found, its end, what the person was told), moved to `schedules/archive/` past 1 MB and restarted from a
one-line snapshot; and a status file (what the check saw last, as short fingerprints; the quiet checks; a
claim about to be written). A claim is written to the status first, then the record: a crash between the two
leaves it pending, and the next run finishes it, so a finding is acted on once, never lost. A record that
can't be read is skipped and the person told once; the other schedules run.

**Proven by**: 24 hours of an idle schedule cost $0 in model calls (a check every 5
minutes that finds nothing: 288 checks, no model call, nothing spent); a night asleep runs a missed schedule
once; a crash after a claim never runs it twice; a time skipped by daylight saving runs once.

## Built (2026-11-13)

- `schedules/zoned.ts`: wall time in a named zone from the system's own zone data (Node 24 has no Temporal),
  with the two daylight-saving rules; checked against Lisbon, New York, Lord Howe's half hour and Chatham.
- `schedules/timing.ts`: the four timings, the next run, the runs missed between two times (counted, not
  stepped: a week asleep is 2,016 five-minute runs), the catch-up window, and each in plain words.
- `schedules/checks.ts`: *always*, *a page changed* (its text, scripts and styles left out, the new lines
  reported) and *a feed has new items* (RSS and Atom); at most 2 MB and 30 s; a page's or feed's first look
  is remembered and reported to nobody.
- `schedules/record.ts`: each schedule's append-only record, read only from where it was last read, and a
  status file for quiet checks so they never grow the record.
- `schedules/runner.ts`: the latest due time once, claimed before it acts, under a run lock the system
  releases when a process dies; catch-up, failure notices and pauses as decided; `startSchedules`, the timer
  that wakes at least once a minute.
- `agent/schedule-tools.ts`: `set_schedule` (effect *schedules*: always asked, as the sentence),
  `run_schedule` (effect *runs_schedules*: asked after outside content) and `manage_schedules` (list, pause,
  delete). `agent/schedule-runs.ts`: a model run as a conversation of its own, the finding marked as outside content, a question waiting two hours, unanswered ones listed by
  hubnx Agent in the reply, spending held to the schedule's limit (`cappedProvider`'s new `limit`).
- **Proven** (`schedules/runner.test.ts`, `agent/schedules.test.ts`): a check every 5 minutes for 24 hours ran
  288 times with no model call, nothing told, nothing spent and the record unchanged; a briefing 90 minutes
  late ran once, saying so, and one past its window was told instead; a crash after a claim was told and
  never rerun; two windows at the same moment ran once; a 01:30 reminder in Lisbon ran once on both
  daylight-saving days; a feed's injected "e-mail Ann" was asked about despite a standing yes, and the
  unanswered question was listed in the reply.

## The review (2026-11-13), and what changed

A separate reviewer, given the code and this file's decisions, confirmed fifteen faults with probes against
the real modules. The core held: four processes at once made one claim and one model call, a killed process's
run was told and never rerun, and eleven daylight-saving and zone cases were right. All fifteen are fixed and
tested by name (`schedules/*.test.ts`, `agent/schedules.test.ts`).

| Found | Now |
|---|---|
| A feed of more than 500 items reported its oldest 200 as new at every check: 288 model calls a day for nothing | Every item the feed lists is remembered (as short fingerprints) |
| Reading a page or feed took time growing with the square of its size and froze every chat: 2 MB of unclosed tags, about 5 minutes | Every scan is linear: 2 MB of hostile markup reads in under a quarter of a second |
| A spending record busy for a moment paused the schedule for the rest of the month | Only the schedule's own limit pauses it; anything else is a failure, told and retried |
| A page read in the chat could run a schedule now, and the run sent an e-mail on a standing yes | Running now is its own tool, which asks once outside content was read |
| Two runs waiting for the person's answer held back every other schedule for up to 2 hours, and a reminder then blamed the computer | Waiting runs don't count against the start limit; a missed time says why it was missed |
| One damaged record stopped every schedule after it, told to nobody | Each schedule is handled on its own; damaged lines are skipped; an unreadable record is told once |
| Resuming after a week's pause reported six missed runs "while your computer was off" | A resume counts from itself |
| "Run now" promised a message, and none came when nothing had changed | A run asked for now always says what happened |
| A model run cut off by closing hubnx Agent was never told; a check cut off by closing counted as a failure | The run's claim stays open, so the next start tells it; a stopped check isn't a failure |
| A feed address that started sending a sign-in page read as "nothing new" for ever | A page with no feed in it is a failure |
| The record grew 6 MB a day for a changing page, all kept in memory | The check's state moved to the status file as fingerprints; the record moves to the archive past 1 MB; it's folded as it's read |
| Failure messages showed bare codes ("answered 403") | Plain words for each kind of answer |
| A late page or feed run was called late; the resume card named the schedule only; a change resumed a paused schedule and moved it to the chat's zone | A check-based run isn't called late; the card shows the sentence and limit; a change keeps the pause and the zone |
| A long gap could stop the count of missed times early and run twice; scheduled-run failures said "ask it to carry on" | The count steps through at most 35 days, never stopping early; failure words written for a run nobody watched |

## The second review (2026-11-13), and what changed

A second reviewer, given the fixed code, crashed real processes at each step of the new two-file claim and
confirmed eleven more faults, two more read from the code. What held: a half-written claim was finished exactly
once; no schedule ran twice; the parsers stayed linear; spending held. All are fixed and tested by name.

| Found | Now |
|---|---|
| A crash between the archive's two moves left no record: the schedule was gone, told to nobody | The record is linked into the archive, then the snapshot replaces it in one step: a record always exists |
| Closing just after a check still called the model and asked the person, and closing waited for it | A run claimed after closing began does nothing; its claim is told at the next start |
| Changing a schedule's page during its check saved the old page's state under the new one, so the next check woke the model | A check's result is saved only if that check is still the schedule's |
| A one-time reminder missed by more than 35 days was never given ("didn't run many times") | Counted exactly for one-time and monthly schedules; the reminder is given, marked with when it was due |
| The month's automatic resume skipped a briefing due that morning | The resume counts from the month's first moment |
| A half-written claim was dropped after a pause and resume | A claim is dropped only once the record has it |
| "Run now" said nothing when a timed run was already under way | It waits for that run, then runs and says what happened |
| Four runs cut off by closing plus one failure paused a schedule | Closing isn't a failure |
| A time missed while hubnx Agent was closed was put down to "earlier runs" | Decided by whether hubnx Agent was awake then, from the stretches it was ticking |
| Scheduled failures still said "ask again" | Words of their own for each kind of failure |
| A "run now" racing a tick could drop out of tracking, so closing didn't wait for it | Each run's entry is removed only by that run |
| An unreadable record was told at every start; the start limit made a queue wait a minute a step; "today 08:00" | Told once per version of the file; the timer comes back in a second while runs wait to start; "today at 08:00" |
