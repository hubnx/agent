// One set of marks wherever hubnx Agent says how something went: a reply's receipt on every channel, and the app's Log
// (docs/decisions/v1-step3.md › 3a's review). Plain text characters, not emoji, so they read the same in Telegram and
// in the window, light or dark.

export const marks = {
  done: "✓",
  /** Not done, or refused. */
  not_done: "✗",
  /** May have happened, or failed: check before trying again. */
  may_have_happened: "⚠",
  /** Waiting for the person, or still under way. */
  waiting: "◷",
} as const;

export type Mark = keyof typeof marks;
