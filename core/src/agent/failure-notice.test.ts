import { describe, expect, it } from "vitest";
import { ModelError } from "../models/index.ts";
import { failureNotice } from "./failure-notice.ts";
import type { LogEvent } from "./session-log.ts";

const done: LogEvent = { type: "tool_result", at: "t", toolCallId: "c", toolName: "send_email", output: "sent", outcome: "succeeded" };

describe("failureNotice", () => {
  it("says nothing when the turn simply replied", () => {
    expect(failureNotice({ ended: "replied", text: "Hi" }, [], "Anthropic")).toBeNull();
  });

  it("sends a ChatGPT plan's used-up allowance to ChatGPT's usage page, never with a guessed time (OpenAI's guidelines; 0.1.1)", () => {
    const error = new ModelError({ kind: "plan_limit", provider: "ChatGPT", message: "subscription_sharing_usage_limit_exceeded" });
    const notice = failureNotice({ ended: "failed", text: "", error }, [], "ChatGPT")!;
    expect(notice).toBe("You've used your ChatGPT plan's allowance for now. ChatGPT's usage page shows when it comes back, and how to raise it: https://chatgpt.com/settings/usage");
    expect(notice).not.toMatch(/minute|hour/);
  });

  it("names the failure in plain words, never the provider's raw text", () => {
    const error = new ModelError({ kind: "overloaded", provider: "Anthropic", message: 'HTTP 529: {"type":"error","error":{"type":"overloaded_error"}}' });
    const notice = failureNotice({ ended: "failed", text: "", error }, [], "Anthropic")!;
    expect(notice).toBe("Anthropic is busy or down right now. Ask again in a few minutes.");
    expect(notice).not.toContain("529");
  });

  it("says what had already happened before it stopped", () => {
    expect(failureNotice({ ended: "stopped", text: "" }, [done, done], "Anthropic")).toBe("Stopped, as you asked. Before it stopped, 2 actions had finished: check them before asking again.");
  });

  it("uses hubnx Agent's own words for the spending cap, which carry the amounts", () => {
    const error = new ModelError({ kind: "spending_cap", provider: "Anthropic", message: "This call could cost up to $0.0080, which would go over your monthly cap of $5.00 ($4.99 spent). Raise the cap to carry on." });
    expect(failureNotice({ ended: "failed", text: "", error }, [], "Anthropic")).toBe("This call could cost up to $0.0080, which would go over your monthly cap of $5.00 ($4.99 spent). Raise the cap to carry on.");
  });

  it("says what to change in the AI's own app as it was said: LM Studio's room for hubnx Agent (roadmap › Now and next 6)", () => {
    const error = new ModelError({ kind: "needs_setup", provider: "LM Studio", message: "LM Studio has Qwen3 8B loaded with room for 4,096 tokens, and hubnx Agent needs 32,768." });
    expect(failureNotice({ ended: "failed", text: "", error }, [], "LM Studio")).toBe("LM Studio has Qwen3 8B loaded with room for 4,096 tokens, and hubnx Agent needs 32,768.");
  });

  it("is honest about a turn that hit its limit of steps", () => {
    expect(failureNotice({ ended: "round_cap", text: "" }, [], "Anthropic")).toContain("Some actions may have happened");
  });
});
