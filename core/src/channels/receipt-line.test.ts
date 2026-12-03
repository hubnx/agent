// Telegram's receipt, one line under a reply that acted (v1-screens.md › Step 3): the done steps in one list, a few by
// name and then "and N more", each step not done or unsure with its reason and the receipts' mark, then the cost.
import { describe, expect, it } from "vitest";
import type { ReceiptLine } from "../agent/receipt.ts";
import { receiptOneLine } from "./channel.ts";

const done = (what: string): ReceiptLine => ({ kind: "done", what, when: "9:16 AM", why: null });

describe("a one-line receipt", () => {
  it("lists what was done, then what wasn't and why, then the cost", () => {
    const lines: ReceiptLine[] = [done("Sent an email to Ann"), { kind: "not_done", what: "Not sent: an email to Bo", when: "9:17 AM", why: "you said no" }, { kind: "may_have_run", what: "May have partly happened: a post to X", when: "9:18 AM", why: "check before trying again" }];
    expect(receiptOneLine({ lines, cost: "2¢ · $4.10 of your $20 this month" })).toBe("✓ Did: sent an email to Ann · ✗ Not sent: an email to Bo (you said no) · ⚠ May have partly happened: a post to X (check before trying again) · 2¢ · $4.10 of your $20 this month");
  });

  it("names a few done steps, then how many more, and has no 'Did' when nothing was done", () => {
    expect(receiptOneLine({ lines: ["A", "B", "C", "D", "E"].map((name) => done(`Wrote ${name}`)), cost: "Ran on this computer · $0" })).toBe("✓ Did: wrote A, wrote B, wrote C, and 2 more · Ran on this computer · $0");
    expect(receiptOneLine({ lines: [{ kind: "failed", what: "Failed: the file notes.txt", when: "9:16 AM", why: "the disk is full" }], cost: "1¢" })).toBe("⚠ Failed: the file notes.txt (the disk is full) · 1¢");
  });
});
