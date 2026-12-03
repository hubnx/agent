// What hubnx Agent is doing, in the words the menu bar's status line and the window's working line both use
// (docs/decisions/v1-app.md › 6): "Waiting for your yes (2)", "Working: <the task>", "Idle".
import type { Status } from "@surehand/core/running";
import type { CoreState } from "./protocol.ts";
import { words } from "./words.ts";

export function statusLine(state: CoreState, status: Status): string {
  if (state.kind === "starting") return words.status.starting;
  if (state.kind === "choose_ai") return words.status.notSetUp;
  if (state.kind === "failed") return words.status.notRunning;
  if (status.kind === "waiting") return words.status.waiting(status.cards);
  return status.kind === "working" ? words.status.working(status.task) : words.status.idle;
}
