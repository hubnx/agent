import { describe, expect, it } from "vitest";
import { settleToolCall } from "./tool-calls.ts";

const call = (rawInput: string, name = "weather") => ({ id: "c1", name, rawInput });

describe("settleToolCall: only a complete call with an object input reaches the loop", () => {
  it("passes on a complete call", () => {
    expect(settleToolCall(call('{"city":"Paris"}'), "tool_calls")).toEqual({ type: "tool_call", call: { id: "c1", name: "weather", input: { city: "Paris" } } });
  });

  it("reads an empty input as a tool that takes none", () => {
    expect(settleToolCall(call(""), "tool_calls")).toMatchObject({ type: "tool_call", call: { input: {} } });
  });

  it.each([
    ["a reply cut off at its output limit, even when the input parses", call('{"path":"/tmp"}'), "max_tokens"],
    ["a reply the model declined partway", call('{"city":"Paris"}'), "refused"],
    ["a call with no tool name", call("{}", ""), "tool_calls"],
    ["input that isn't JSON", call("{city: Paris}"), "tool_calls"],
    ["input that is JSON but not an object", call('["Paris"]'), "tool_calls"],
  ] as const)("holds back %s", (_, streamed, stopReason) => {
    expect(settleToolCall(streamed, stopReason)).toMatchObject({ type: "bad_tool_call", id: "c1", rawInput: streamed.rawInput });
  });
});
