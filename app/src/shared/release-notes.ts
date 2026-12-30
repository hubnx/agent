/**
 * What each version changes, in a person's words: 1–4 lines a version, newest first (docs/decisions/v1-step6.md › 1).
 * The one place they're kept, read by:
 * - the update line's What's new before restarting, and the window's What's new once on a new version's first open;
 * - the updates' feed: scripts/package.ts writes the last FEED_VERSIONS into it (`feedText`) and electron/updates.ts
 *   reads them back (`notesFromFeed`), so a copy sees what's coming before it installs;
 * - GitHub's Releases and the Store's What's new, from launch.
 * `security`: the version fixes a security problem, so a copy that would get it restarts once by itself, in the
 * person's quiet hours, when nothing runs and no card waits (v1-step6.md › Decided 1). The packaging refuses
 * a version with no lines here (RELEASE_NOTES_MISSING). Adapted from Songbrew's.
 */
export type ReleaseNote = { readonly version: string; readonly lines: readonly string[]; readonly security?: true };

export const RELEASE_NOTES: readonly ReleaseNote[] = [
  {
    version: "0.3.2",
    lines: [
      "When hubnx Agent can't connect to its AI, for example because your computer is offline, that try no longer counts toward your spending limit. It cost you nothing, yet a few in a row could pause a daily brief until the next month.",
      "The first screen said hubnx Agent asks before it deletes anything. It doesn't for files in its own folder, so the screen now names what it does ask about: sending an email, adding a skill and setting up a schedule.",
      "Settings and the Help menu now link to hubnx Agent's page on GitHub.",
    ],
  },
  {
    version: "0.3.1",
    lines: [
      "Each reminder, brief and watch now shows a notice on your computer, with the window closed too. One you set for a time makes its sound then, at night as well. Settings turns notices on or off.",
      "More ways of writing a link are caught: one that came from an email or a file opens only on your yes.",
      "Once your agent has read an email, a file or your calendar, its web searches no longer visit pages by themselves.",
      "With a Claude key, a conversation that searched the web goes on: it no longer stops with an error until you start fresh.",
    ],
    security: true,
  },
  {
    version: "0.3.0",
    lines: [
      "Send your agent pictures, PDFs and text files in the window, on Telegram or on Discord: it reads them and keeps each one in your files folder.",
      "Talk to your agent on Discord: connect your own bot in Settings, pair it with a code, and answer its cards with Yes or No there.",
      "A link or an address inside a file you send is treated like one in an email: your agent asks before it opens or writes to it.",
    ],
  },
  {
    version: "0.2.0",
    lines: [
      "Replies appear as they're written, and pressing Stop no longer counts as a failed run.",
      "Amounts, dates and addresses are in bold on every card, and \"No, because…\" tells your agent why you said no.",
      "LM Studio's AIs are offered beside Ollama's, so any AI you run on your computer works.",
    ],
  },
  {
    version: "0.1.0",
    lines: [
      "hubnx Agent's first public release: your own AI agent, on your computer, that asks before it sends an email, adds a skill or sets up a schedule.",
      "Use your ChatGPT plan, a key from any AI company, or a free AI that runs on your computer, with a monthly spending limit it never passes without your yes.",
      "Reminders, page and price watching, a morning brief, research with sources, the weather, your email and calendar, and Telegram from your phone.",
      "Bring over your OpenClaw or Hermes setup, your ChatGPT history or any assistant's memory, and keep only the lines you tick.",
    ],
  },
];

/** How many versions' notes a feed carries: enough for a copy several versions behind. */
export const FEED_VERSIONS = 10;

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** Whether `text` is a version these notes can compare (X.Y.Z). */
export function isVersion(text: unknown): text is string {
  return typeof text === "string" && VERSION.test(text);
}

/** Below zero when `one` is the older version, above when it's the newer, zero when they're the same. */
export function compareVersions(one: string, other: string): number {
  const parts = (version: string) => {
    const match = VERSION.exec(version);
    if (!match) throw new Error(`RELEASE_VERSION_UNREADABLE: ${version}`);
    return match.slice(1).map(Number);
  };
  const [a, b] = [parts(one), parts(other)];
  return a.map((part, index) => part - b[index]!).find((difference) => difference !== 0) ?? 0;
}

/** The versions after `version`, newest first: what a found update brings to a copy at `version`. */
export function notesAfter(notes: readonly ReleaseNote[], version: string): ReleaseNote[] {
  return notes.filter((note) => compareVersions(note.version, version) > 0).sort((one, other) => compareVersions(other.version, one.version));
}

/** Whether any version an update brings fixes a security problem: a skipped fix still needs the restart. */
export function bringsSecurityFix(notes: readonly ReleaseNote[]): boolean {
  return notes.some((note) => note.security === true);
}

/**
 * What's new on `version`'s first open: every version after the one this copy last opened, up to `version`, and the
 * version to record as opened (null: leave the record). A fresh install (no record) shows nothing and records its
 * version; the record is only ever raised, so an older copy on the same data never makes a newer repeat its news.
 */
export function whatsNewOnOpen(notes: readonly ReleaseNote[], recorded: unknown, version: string): { readonly notes: ReleaseNote[]; readonly record: string | null } {
  if (!isVersion(recorded)) return { notes: [], record: version };
  if (compareVersions(version, recorded) <= 0) return { notes: [], record: null };
  return { notes: notesAfter(notes, recorded).filter((note) => compareVersions(note.version, version) <= 0), record: version };
}

/**
 * The feed's notes for `version` (electron-builder's releaseInfo.releaseNotes): its own and the versions before it,
 * FEED_VERSIONS in all, as "## 0.2.0" (or "## 0.2.0 (security)") followed by "- " lines.
 */
export function feedText(notes: readonly ReleaseNote[], version: string): string {
  if (!notes.some((note) => note.version === version)) throw new Error(`RELEASE_NOTES_MISSING: ${version} has no lines in app/src/shared/release-notes.ts; write what it changes first`);
  return notes
    .filter((note) => compareVersions(note.version, version) <= 0)
    .sort((one, other) => compareVersions(other.version, one.version))
    .slice(0, FEED_VERSIONS)
    .map((note) => [`## ${note.version}${note.security ? " (security)" : ""}`, ...note.lines.map((line) => `- ${line}`)].join("\n"))
    .join("\n\n");
}

/** Back from a feed's notes (feedText), as electron-updater hands them over: anything not in that shape is left out. */
export function notesFromFeed(text: unknown): ReleaseNote[] {
  if (typeof text !== "string") return [];
  const notes: { version: string; lines: string[]; security?: true }[] = [];
  for (const line of text.split("\n")) {
    const heading = /^## (\d+\.\d+\.\d+)( \(security\))?\s*$/.exec(line);
    if (heading) notes.push({ version: heading[1]!, lines: [], ...(heading[2] ? { security: true as const } : {}) });
    else if (line.startsWith("- ") && line.slice(2).trim()) notes.at(-1)?.lines.push(line.slice(2).trim());
  }
  return notes.filter((note) => note.lines.length > 0);
}
