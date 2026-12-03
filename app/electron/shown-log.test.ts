// "Send the log" (shown-log.ts): step 8's fresh review, privacy 1.
import { describe, expect, it } from "vitest";
import { shownLogs } from "./shown-log.ts";

describe("step 8's review: the log as shown", () => {
  it("privacy 1: Send sends exactly the text shown, never a log read again or one still loading", () => {
    const logs = shownLogs();
    const first = logs.show("surehand_a: one");
    expect(logs.sent(first.token)).toBe("surehand_a: one");
    // Shown again (the sheet reopened, more lines since): only the newest shown text goes, by its own token.
    const second = logs.show("surehand_a: one\nsurehand_b: two");
    expect(logs.sent(first.token)).toBeNull();
    expect(logs.sent(second.token)).toBe("surehand_a: one\nsurehand_b: two");
    expect(logs.sent("not_shown")).toBeNull();
    expect(shownLogs().sent(second.token)).toBeNull();
  });
});
