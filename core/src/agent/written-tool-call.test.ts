// A call written as text is told apart from a reply that talks about tools, so a scheduled run that only wrote one
// isn't counted as done (OpenClaw 2026.11.12, #206441; 0.1.1).
import { describe, expect, it } from "vitest";
import { isWrittenToolCall } from "./written-tool-call.ts";

const tools = ["web_fetch", "send_email", "remember"];

describe("a tool call written as text", () => {
  it("is found in each model family's own wrapper", () => {
    expect(isWrittenToolCall('<tool_call>\n{"name": "web_fetch", "arguments": {"url": "https://example.com"}}\n</tool_call>', tools)).toBe(true);
    expect(isWrittenToolCall("<function=web_fetch>{\"url\": \"https://example.com\"}</function>", tools)).toBe(true);
    expect(isWrittenToolCall('[TOOL_CALLS] [{"name": "send_email", "arguments": {}}]', tools)).toBe(true);
    expect(isWrittenToolCall('<|python_tag|>{"name": "web_fetch"}', tools)).toBe(true);
    expect(isWrittenToolCall('<invoke name="web_fetch"><parameter name="url">x</parameter></invoke>', tools)).toBe(true);
  });

  it("is found as bare or fenced JSON naming one of the run's tools, or a list of them", () => {
    expect(isWrittenToolCall('```json\n{"name": "send_email", "arguments": {"to": "ann@example.com"}}\n```', tools)).toBe(true);
    expect(isWrittenToolCall('I will check it now. {"tool": "web_fetch", "input": {"url": "https://example.com/{id}"}}', tools)).toBe(true);
    expect(isWrittenToolCall('{"function": {"name": "remember", "arguments": "{}"}}', tools)).toBe(true);
    expect(isWrittenToolCall('[{"name": "web_fetch", "arguments": {}}]', tools)).toBe(true);
  });

  it("is found as a call at the start of a line", () => {
    expect(isWrittenToolCall('Checking the page:\nweb_fetch(url="https://example.com/price")', tools)).toBe(true);
    expect(isWrittenToolCall("`send_email(to=\"ann@example.com\")`", tools)).toBe(true);
  });

  it("isn't found in a plain reply, one that names a tool mid-sentence, or JSON naming something else", () => {
    expect(isWrittenToolCall("The price is still $129. Nothing changed since yesterday.", tools)).toBe(false);
    expect(isWrittenToolCall("I couldn't use web_fetch(…) on that page because it needs a sign-in.", tools)).toBe(false);
    expect(isWrittenToolCall('Your order: {"name": "Blue kettle", "price": 39}', tools)).toBe(false);
    expect(isWrittenToolCall("Prices [in dollars]: {low} to {high}", tools)).toBe(false);
    expect(isWrittenToolCall('{"name": "web_fetch"}', [])).toBe(false);
  });

  it("isn't found in a reply that quotes such text further down, as a briefing about an AI newsletter would (the 2026-11-29 review)", () => {
    const briefing = `Morning briefing:\n- Ann wants to move lunch to 1 PM.\n- The rates newsletter is out.\n- An AI newsletter explains how small models write <tool_call> tags or [TOOL_CALLS] instead of calling tools.`;
    expect(isWrittenToolCall(briefing, tools)).toBe(false);
    expect(isWrittenToolCall(`${"A long reply about the garden. ".repeat(5)}\n{"name": "web_fetch", "arguments": {}}`, tools)).toBe(false);
  });

  it("is found after a short preface, and for the memory tools when they're named", () => {
    expect(isWrittenToolCall('I\'ll check the page now:\n{"name": "web_fetch", "arguments": {"url": "https://example.com"}}', tools)).toBe(true);
    expect(isWrittenToolCall('{"name": "memory", "arguments": {"line": "Ann likes tea"}}', [...tools, "memory"])).toBe(true);
  });

  it("scans a very long reply only as far as a call could be, in one pass", () => {
    const prose = "word ".repeat(10_000);
    expect(isWrittenToolCall(`${prose}{"name": "web_fetch"}`, tools)).toBe(false);
    expect(isWrittenToolCall("{".repeat(50_000), tools)).toBe(false);
  });
});
