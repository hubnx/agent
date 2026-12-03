// When a downloaded update restarts hubnx Agent (docs/decisions/v1-step6.md › Decided 1), apart from Electron so a test can
// read it. Never over work: only when nothing runs and no card waits. Then either because the person asked
// ("Restart when done"), or, for a security fix alone, once by itself in the person's quiet hours while nobody is at
// the computer. An update left waiting gets the menu-bar dot: after 7 days, or 2 for a security fix.
import { isQuietHour, type QuietHours } from "@surehand/core/running";

/**
 * How long a ready update waits before the menu-bar icon gets its dot: 7 days, or 2 for a security fix, which a laptop
 * closed every night never gets to restart for in its quiet hours (step 6's review, A9).
 */
export const overdueAfterMs = { ordinary: 7 * 86_400_000, security: 2 * 86_400_000 } as const;

/** How long the computer must have sat untouched before a security restart: never while someone is at it (A14). */
export const idleBeforeRestartSeconds = 10 * 60;

/** The hours a security update may restart hubnx Agent in: the person's quiet hours, or 1 to 5 AM where they have none. */
export function restartHours(quiet: QuietHours): QuietHours {
  return quiet.from === quiet.until ? { from: 1, until: 5 } : quiet;
}

export type RestartReason = "asked" | "security";

/**
 * Whether to restart into the ready update now, and why; null to wait. `restartedFor`: the version a security restart
 * was last made for, which is never made twice (if that install failed, the line stays and the person decides).
 */
export function restartNow(given: {
  readonly ready: { readonly version: string; readonly security: boolean } | null;
  readonly askedWhenDone: boolean;
  readonly idle: boolean;
  readonly cardsWaiting: number;
  readonly now: Date;
  readonly timeZone: string;
  readonly quietHours: QuietHours;
  readonly restartedFor: string | null;
  /** Seconds since the person last touched the computer. */
  readonly untouchedSeconds: number;
}): RestartReason | null {
  if (!given.ready || !given.idle || given.cardsWaiting > 0) return null;
  if (given.askedWhenDone) return "asked";
  if (given.ready.security && given.restartedFor !== given.ready.version && given.untouchedSeconds >= idleBeforeRestartSeconds && isQuietHour(given.now, given.timeZone, restartHours(given.quietHours))) return "security";
  return null;
}

/**
 * How long after a restart from behind began its new version still opens without a window: the updater's own
 * relaunch (Squirrel's install at quit, Windows' installer) comes well within it, a copy the person opens later never
 * does (step 6's Windows proof: a relaunch stopped before it cleared the record left the next open windowless).
 */
export const opensBehindForMs = 3 * 60_000;

/** Whether this version, just opened, opens without its window: the restart into it began from behind, moments ago. */
export function opensBehind(restart: { readonly version: string; readonly front: boolean; readonly at: string } | null, version: string, now: Date): boolean {
  return restart !== null && restart.version === version && !restart.front && now.getTime() - Date.parse(restart.at) < opensBehindForMs;
}

/** Whether a ready update has waited long enough for the dot. */
export function overdue(readySince: string | null, now: Date, kind: keyof typeof overdueAfterMs): boolean {
  return readySince !== null && now.getTime() - Date.parse(readySince) >= overdueAfterMs[kind];
}
