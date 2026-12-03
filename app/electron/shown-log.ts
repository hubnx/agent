// "Send the log" sends exactly the text the person was shown (step 8's review, privacy 1): the last log shown is kept
// under a token, and Send names that token. A Send naming another (an older sheet, a log still loading) sends nothing.
import { randomUUID } from "node:crypto";
import type { ShownLog } from "../src/shared/protocol.ts";

export function shownLogs() {
  let last: ShownLog | null = null;
  return {
    show(text: string): ShownLog {
      last = { token: randomUUID(), text };
      return last;
    },
    /** The text shown under this token, or null when it isn't the log last shown. */
    sent(token: string): string | null {
      return last !== null && token === last.token ? last.text : null;
    },
  };
}
