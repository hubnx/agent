// What each version changes, and the security mark that lets a fix restart hubnx Agent once (docs/decisions/v1-step6.md › 1).
import { describe, expect, it } from "vitest";
import { bringsSecurityFix, feedText, notesAfter, notesFromFeed, RELEASE_NOTES, whatsNewOnOpen, type ReleaseNote } from "./release-notes.ts";

const notes: readonly ReleaseNote[] = [
  { version: "0.3.0", lines: ["Calendar invitations can be answered."] },
  { version: "0.2.1", lines: ["A link in an email can no longer open without its card."], security: true },
  { version: "0.2.0", lines: ["Updates restart only when hubnx Agent isn't working."] },
];

describe("release notes", () => {
  it("carry the security mark through the feed and back", () => {
    const text = feedText(notes, "0.3.0");
    expect(text).toContain("## 0.2.1 (security)\n- A link in an email can no longer open without its card.");
    expect(notesFromFeed(text)).toEqual(notes);
  });

  it("say an update brings a security fix when any version it skips over does", () => {
    expect(bringsSecurityFix(notesAfter(notes, "0.2.0"))).toBe(true);
    expect(bringsSecurityFix(notesAfter(notes, "0.2.1"))).toBe(false);
  });

  it("show What's new once after an update, and never on a fresh install or an older copy", () => {
    expect(whatsNewOnOpen(notes, null, "0.3.0")).toEqual({ notes: [], record: "0.3.0" });
    expect(whatsNewOnOpen(notes, "0.2.0", "0.3.0").notes.map((note) => note.version)).toEqual(["0.3.0", "0.2.1"]);
    expect(whatsNewOnOpen(notes, "0.3.0", "0.3.0")).toEqual({ notes: [], record: null });
    expect(whatsNewOnOpen(notes, "0.3.0", "0.2.0")).toEqual({ notes: [], record: null });
  });

  it("refuse to package a version with no lines, and every version listed has some", () => {
    expect(() => feedText(notes, "0.4.0")).toThrow("RELEASE_NOTES_MISSING");
    for (const note of RELEASE_NOTES) expect(note.lines.length).toBeGreaterThan(0);
  });
});
