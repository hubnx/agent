// Decides whether a tool call a model streamed may go to the agent loop at all. One rule for every
// provider: a call is passed on only when its input is complete, valid JSON and an object. Anything else
// becomes a bad_tool_call, which the loop answers with an error and never runs. An agent that runs a
// half-written command is the failure hubnx Agent exists to prevent.

import type { ModelEvent, StopReason } from "./types.ts";

export type StreamedToolCall = { readonly id: string; readonly name: string; readonly rawInput: string };

export function settleToolCall(call: StreamedToolCall, stopReason: StopReason): ModelEvent & { type: "tool_call" | "bad_tool_call" } {
  const bad = (problem: string) => ({ type: "bad_tool_call" as const, id: call.id, name: call.name, rawInput: call.rawInput, problem });
  // A reply cut off at the output limit can end mid-input in a way that still parses ({"path": "/tmp"} of
  // a longer call), so the stop reason decides, not the parse.
  if (stopReason === "max_tokens") return bad("The reply hit its output limit before the call was complete");
  if (stopReason === "refused") return bad("The model declined partway through the reply");
  if (call.name === "") return bad("The tool call had no tool name");
  // An empty input means a tool that takes none.
  if (call.rawInput.trim() === "") return { type: "tool_call", call: { id: call.id, name: call.name, input: {} } };
  let input: unknown;
  try {
    input = JSON.parse(call.rawInput);
  } catch {
    return bad("The tool call's input wasn't valid JSON");
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) return bad("The tool call's input wasn't a JSON object");
  return { type: "tool_call", call: { id: call.id, name: call.name, input } };
}
