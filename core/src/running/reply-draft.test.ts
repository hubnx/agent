// The growing reply in the window (0.1.1): sent at most every 80 ms, whole so far; withdrawn when it won't be the
// reply or the turn ends; never a copied time stamp.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replyDraft } from "./reply-draft.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the reply as it's written", () => {
  it("sends the whole reply so far, at most every 80 ms, however many pieces come", () => {
    const sent: (string | null)[] = [];
    const draft = replyDraft((text) => sent.push(text));
    for (const piece of ["The ", "price ", "is ", "$129."]) draft.add(piece);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(80);
    expect(sent).toEqual(["The price is $129."]);
    draft.add(" Nothing changed.");
    vi.advanceTimersByTime(80);
    expect(sent).toEqual(["The price is $129.", "The price is $129. Nothing changed."]);
  });

  it("withdraws what it showed, once, and sends nothing still waiting", () => {
    const sent: (string | null)[] = [];
    const draft = replyDraft((text) => sent.push(text));
    draft.add("Let me look that up.");
    vi.advanceTimersByTime(80);
    draft.add(" One moment");
    draft.withdraw();
    vi.advanceTimersByTime(200);
    draft.withdraw();
    expect(sent).toEqual(["Let me look that up.", null]);
  });

  it("says nothing when nothing was shown: a turn that only took steps, or ended before the first send", () => {
    const sent: (string | null)[] = [];
    const draft = replyDraft((text) => sent.push(text));
    draft.withdraw();
    draft.add("Done");
    draft.withdraw();
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
  });

  it("starts fresh after a withdrawal: the next round's reply doesn't carry the last one's words", () => {
    const sent: (string | null)[] = [];
    const draft = replyDraft((text) => sent.push(text));
    draft.add("Checking the page.");
    vi.advanceTimersByTime(80);
    draft.withdraw();
    draft.add("It's back in stock.");
    vi.advanceTimersByTime(80);
    expect(sent).toEqual(["Checking the page.", null, "It's back in stock."]);
  });

  it("holds back a copied time stamp until it's whole, then shows the reply without it", () => {
    const sent: (string | null)[] = [];
    const draft = replyDraft((text) => sent.push(text));
    draft.add("[Tuesday 17 Nov");
    vi.advanceTimersByTime(80);
    expect(sent).toEqual([]);
    draft.add("ember 2026 at 14:06, Europe/Lisbon]\nGood afternoon");
    vi.advanceTimersByTime(80);
    expect(sent).toEqual(["Good afternoon"]);
  });
});
