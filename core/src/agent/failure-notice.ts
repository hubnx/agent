// What the person is told when a turn ends without doing what they asked: fixed plain words for each kind of
// failure, what had already happened before it stopped, and one next step. Never a provider's raw text or a
// code (OpenClaw's scheduled-job notices leak `Cause: semantic_stall`); written without calling the model, so
// it still arrives when the model is what failed (docs/port/the-log.md).

import { chatGptUsagePage } from "../models/chatgpt-sign-in.ts";
import { cannotSeePicturesWords } from "../models/sees-pictures.ts";
import type { LogEvent } from "./session-log.ts";
import type { TurnOutcome } from "./turn.ts";

/** The notice for a turn's outcome, or null when the turn simply replied. `turnEvents` are the events the turn added. */
export function failureNotice(outcome: TurnOutcome, turnEvents: readonly LogEvent[], provider: string): string | null {
  const finished = turnEvents.filter((event) => event.type === "tool_result" && event.outcome === "succeeded").length;
  const sofar = finished === 0 ? "" : ` Before it stopped, ${finished === 1 ? "1 action had" : `${finished} actions had`} finished: check them before asking again.`;
  switch (outcome.ended) {
    case "replied":
      return null;
    case "empty":
      return "The AI finished without saying anything. Ask again, perhaps in other words.";
    case "cut_off":
      return `The reply reached its length limit before it finished.${sofar} Ask hubnx Agent to carry on.`;
    case "refused":
      return `The AI declined this request.${sofar} You can ask again in other words, or choose another AI.`;
    case "round_cap":
      return `hubnx Agent stopped after its limit of steps without finishing.${sofar || " Some actions may have happened."} Tell it how to go on.`;
    case "stopped":
      return `Stopped, as you asked.${sofar || " Anything it had started may have partly happened."}`;
    case "failed": {
      if (turnEvents.some((event) => event.type === "model_call_failed" && event.refusedPictures)) return cannotSeePicturesWords;
      const kind = outcome.error?.kind ?? "malformed_response";
      const message = outcome.error ? outcome.error.message.slice(outcome.error.provider.length + 2) : "";
      return `${failedWords(kind, provider, message)}${sofar}`;
    }
  }
}

function failedWords(kind: NonNullable<TurnOutcome["error"]>["kind"], provider: string, message: string): string {
  switch (kind) {
    case "auth":
      return `${provider} refused hubnx Agent's key or sign-in. Check it in hubnx Agent's settings.`;
    case "billing":
      return `${provider} says the account is out of credit. Add credit there, then ask again.`;
    case "spending_cap":
    case "needs_setup":
      // hubnx Agent's own words (the amounts it checked; what to change in the AI's app), not the provider's.
      return message;
    case "rate_limited":
      return `${provider} is limiting requests right now. Ask again in a few minutes.`;
    case "plan_limit":
      return `You've used your ChatGPT plan's allowance for now. ChatGPT's usage page shows when it comes back, and how to raise it: ${chatGptUsagePage}`;
    case "overloaded":
      return `${provider} is busy or down right now. Ask again in a few minutes.`;
    case "network":
      return `hubnx Agent couldn't reach ${provider}. Check the internet connection, then ask again.`;
    case "bad_request":
      return `${provider} refused the request, which is likely hubnx Agent's fault. The technical details are kept in this conversation's log file.`;
    case "malformed_response":
      return `${provider} sent a reply hubnx Agent couldn't read. Ask again; if it keeps happening, the technical details are kept in this conversation's log file.`;
    case "cancelled":
      return "Stopped, as you asked.";
  }
}
