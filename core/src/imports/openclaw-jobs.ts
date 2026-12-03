// OpenClaw's scheduled jobs as hubnx Agent schedules (docs/port/imports.md › 5; formats under
// What OpenClaw keeps, and where). Read from `cron/jobs.json` (older installs) and the `cron_jobs`
// table (since 2026.6.1), their older shapes included. Only a job that asks the model or says a fixed message comes
// over, and only at a time hubnx Agent can say exactly; a job that runs a command never does.

import type { Action } from "../schedules/record.ts";
import { parseTiming, type ClockTime, type Timing } from "../schedules/timing.ts";
import { isTimeZone, wallTimeAt, type Weekday } from "../schedules/zoned.ts";
import { maskSecrets } from "../safety/secrets.ts";
import { objectOf, textOf } from "./source-files.ts";

/** One job, in one shape, whichever store and version it came from. */
export type OpenClawJob = {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly schedule: unknown;
  readonly payload: unknown;
  /** Set when OpenClaw or a plugin declared the job, not the person ("heartbeat:main", "memory-core:…"). */
  readonly declaredBy: string | null;
};

/** Jobs from `jobs.json`: a bare list or `{version, jobs: [...]}`. */
export function jobsFromFile(value: unknown): OpenClawJob[] {
  const list = Array.isArray(value) ? value : objectOf(value)?.["jobs"];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry, index) => {
    const job = objectOf(entry);
    return job ? [normalJob(job, textOf(job["id"]) ?? textOf(job["jobId"]) ?? `job-${index + 1}`)] : [];
  });
}

/** A job from a `cron_jobs` row: `job_json` with its id. */
export function jobFromRow(row: { readonly job_id: string; readonly job_json: string; readonly name: string; readonly enabled: number; readonly declaration_key?: string | null }, parsed: unknown): OpenClawJob | null {
  const job = objectOf(parsed);
  if (!job) return null;
  return normalJob({ ...job, name: job["name"] ?? row.name, enabled: job["enabled"] ?? row.enabled === 1, declarationKey: job["declarationKey"] ?? row.declaration_key ?? undefined }, row.job_id);
}

/** Older shapes made current: schedule fields at the top, a bare cron string, payload fields at the top. */
function normalJob(job: Record<string, unknown>, id: string): OpenClawJob {
  let schedule: unknown = job["schedule"];
  if (schedule === undefined && (job["cron"] !== undefined || job["expr"] !== undefined || job["everyMs"] !== undefined || job["at"] !== undefined || job["atMs"] !== undefined)) schedule = job;
  let payload: unknown = job["payload"];
  if (payload === undefined && (job["message"] !== undefined || job["text"] !== undefined || job["command"] !== undefined)) payload = job;
  return { id, name: textOf(job["name"]) ?? textOf(job["displayName"]) ?? "OpenClaw job", enabled: job["enabled"] !== false, schedule, payload, declaredBy: textOf(job["declarationKey"]) };
}

export type JobAsSchedule = { readonly timing: Timing; readonly zone: string; readonly action: Action } | { readonly leftBehind: string };

/** What a job becomes in hubnx Agent, or why it can't. */
export function scheduleOfJob(job: OpenClawJob, personZone: string, now: Date): JobAsSchedule {
  // OpenClaw's own jobs (found on the real install's run, 2026-11-14): its heartbeat, and its memory "dreaming". A
  // declared job can be the person's too (a template they applied, a heartbeat task they wrote, the agent's cron
  // tool): only these two are OpenClaw's (the 9c review).
  if (job.declaredBy && /^(?:heartbeat|memory-core):/.test(job.declaredBy)) return { leftBehind: declaredReason(job.declaredBy) };
  const action = actionOf(job.payload);
  if ("leftBehind" in action) return action;
  const timed = timingOf(job.schedule, personZone, now);
  if ("leftBehind" in timed) return timed;
  const valid = parseTiming(timed.timing);
  if (typeof valid === "string") return { leftBehind: `its time doesn't fit a hubnx Agent schedule (${valid})` };
  return { timing: valid, zone: timed.zone, action: action.action };
}

function actionOf(payload: unknown): { readonly action: Action } | { readonly leftBehind: string } {
  const object = objectOf(payload);
  if (!object) return { leftBehind: "it says nothing to do" };
  const kind = (textOf(object["kind"]) ?? (object["message"] !== undefined ? "agentturn" : object["text"] !== undefined ? "systemevent" : object["command"] !== undefined ? "command" : "")).toLowerCase();
  // Both are a turn of the agent in OpenClaw ("an ordinary turn in the owning agent's main session",
  // docs/automation/cron-jobs/payloads.md:20), so both ask the model here: a system event isn't a message to send.
  if (kind === "agentturn" || kind === "systemevent") {
    const words = textOf(object[kind === "agentturn" ? "message" : "text"])?.trim();
    if (!words) return { leftBehind: "it asks the model nothing" };
    // The model would be given the key at every run, and the preview couldn't show it.
    if (maskSecrets(words) !== words) return { leftBehind: "its instructions hold what looks like a key or password; set it up again without it" };
    return { action: { kind: "ask_model", instruction: words } };
  }
  if (kind === "command" || kind === "script" || kind === "plugincommand") return { leftBehind: "it runs a command or script on the computer, which hubnx Agent never brings in: set it up again if you still want it" };
  return { leftBehind: `hubnx Agent doesn't know its kind of job (${kind || "none given"})` };
}

function timingOf(schedule: unknown, personZone: string, now: Date): { readonly timing: Timing; readonly zone: string } | { readonly leftBehind: string } {
  if (typeof schedule === "string") return cronTiming(schedule, personZone);
  const object = objectOf(schedule);
  if (!object) return { leftBehind: "it has no time" };
  const kind = textOf(object["kind"]) ?? (object["expr"] !== undefined || object["cron"] !== undefined ? "cron" : object["everyMs"] !== undefined ? "every" : object["at"] !== undefined || object["atMs"] !== undefined ? "at" : "");
  const zone = textOf(object["tz"]);
  const usedZone = zone && isTimeZone(zone) ? zone : personZone;
  if (kind === "cron") {
    const expression = textOf(object["expr"]) ?? textOf(object["cron"]);
    return expression ? cronTiming(expression, usedZone) : { leftBehind: "its time is missing" };
  }
  if (kind === "every") {
    const everyMs = Number(object["everyMs"]);
    const minutes = everyMs / 60_000;
    if (!Number.isInteger(minutes)) return { leftBehind: "it repeats at an interval that isn't whole minutes" };
    return { timing: { kind: "every", minutes }, zone: usedZone };
  }
  if (kind === "at") {
    const given = object["at"] ?? object["atMs"];
    const instant = typeof given === "number" ? new Date(given) : typeof given === "string" ? new Date(/^\d+$/.test(given) ? Number(given) : given) : null;
    if (!instant || Number.isNaN(instant.getTime())) return { leftBehind: "its one-time date can't be read" };
    if (instant.getTime() <= now.getTime()) return { leftBehind: "a one-time job whose time has passed" };
    const wall = wallTimeAt(instant, usedZone);
    const pad = (value: number) => String(value).padStart(2, "0");
    return { timing: { kind: "once", date: `${wall.year}-${pad(wall.month)}-${pad(wall.day)}`, time: `${pad(wall.hour)}:${pad(wall.minute)}` as ClockTime }, zone: usedZone };
  }
  return { leftBehind: kind ? `it runs on ${kind === "event" || kind === "on-exit" || kind.includes("stream") ? "an event on the computer" : `a "${kind}" trigger`}, which hubnx Agent's schedules don't have` : "it has no time" };
}

const dayNames: Readonly<Record<string, number>> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** Why a job OpenClaw or a plugin set up for itself stays behind, by what declared it. */
function declaredReason(declaredBy: string): string {
  if (declaredBy.startsWith("heartbeat:")) return "OpenClaw's heartbeat, its own regular check-in; a hubnx Agent schedule does this, if you set one up";
  return "OpenClaw's memory \"dreaming\": its model rewriting MEMORY.md overnight, which hubnx Agent never does";
}

/** A cron time hubnx Agent can say exactly: daily times (on some weekdays), a day of the month, or every N minutes or hours. */
export function cronTiming(expression: string, zone: string): { readonly timing: Timing; readonly zone: string } | { readonly leftBehind: string } {
  let fields = expression.trim().split(/\s+/);
  // Six fields start with seconds; at second 0 they're the same as five.
  if (fields.length === 6 && fields[0] === "0") fields = fields.slice(1);
  const cannot = { leftBehind: `its time ("${expression.trim()}") is one hubnx Agent's schedules can't say exactly; set it up again in words` };
  if (fields.length !== 5) return cannot;
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string];
  // A step repeats evenly only when it divides the hour (or the day): "*/45" runs at :00 and :45, not every 45 minutes.
  const everyMinutes = /^\*\/(\d+)$/.exec(minute);
  if (everyMinutes && 60 % Number(everyMinutes[1]) === 0 && hour === "*" && day === "*" && month === "*" && weekday === "*") return { timing: { kind: "every", minutes: Number(everyMinutes[1]) }, zone };
  const everyHours = /^\*\/(\d+)$/.exec(hour);
  if (/^\d+$/.test(minute) && Number(minute) === 0 && everyHours && 24 % Number(everyHours[1]) === 0 && day === "*" && month === "*" && weekday === "*") return { timing: { kind: "every", minutes: Number(everyHours[1]) * 60 }, zone };
  if (!/^\d+$/.test(minute) || month !== "*") return cannot;
  const hours = numbers(hour, 0, 23);
  if (!hours) return cannot;
  const pad = (value: number) => String(value).padStart(2, "0");
  const times = hours.map((each) => `${pad(each)}:${pad(Number(minute))}` as ClockTime);
  if (day !== "*") {
    const days = numbers(day, 1, 31);
    if (!days || days.length !== 1 || times.length !== 1 || weekday !== "*") return cannot;
    return { timing: { kind: "monthly", day: days[0]!, time: times[0]! }, zone };
  }
  const weekdays = weekday === "*" ? [1, 2, 3, 4, 5, 6, 7] : numbers(weekday.toLowerCase().replace(/[a-z]{3}/g, (name) => String(dayNames[name] ?? name)), 0, 7)?.map((each) => (each === 0 ? 7 : each));
  if (!weekdays) return cannot;
  return { timing: { kind: "daily", times, weekdays: [...new Set(weekdays)].sort((a, b) => a - b) as Weekday[] }, zone };
}

/** "8", "8,12,18", "1-5" within bounds; null for anything else ("*", steps). */
function numbers(field: string, lowest: number, highest: number): number[] | null {
  const out: number[] = [];
  for (const part of field.split(",")) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!range) return null;
    const from = Number(range[1]);
    const to = range[2] !== undefined ? Number(range[2]) : from;
    if (from < lowest || to > highest || from > to) return null;
    for (let value = from; value <= to; value++) out.push(value);
  }
  return out;
}
