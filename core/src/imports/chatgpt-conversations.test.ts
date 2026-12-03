// One ChatGPT conversation from its export (chatgpt-conversations.ts): the branch ChatGPT showed, in order.
import { describe, expect, it } from "vitest";
import { chatgptConversation } from "./chatgpt-conversations.ts";
import { renderConversation, type LeftOut } from "./conversations.ts";

const node = (id: string, parent: string | null, message: Record<string, unknown> | null) => [id, { id, parent, message }] as const;
const said = (role: string, parts: unknown[], time: number, extra: Record<string, unknown> = {}) => ({ author: { role }, create_time: time, content: { content_type: "text", parts }, ...extra });

const conversation = (currentNode: string | undefined) => ({
  id: "c1",
  title: "Trip to Porto",
  create_time: 1_790_000_000.5,
  gizmo_id: "g-p-abc",
  ...(currentNode ? { current_node: currentNode } : {}),
  mapping: Object.fromEntries([
    node("root", null, null),
    node("sys", "root", { author: { role: "system" }, content: { content_type: "text", parts: [""] }, metadata: { is_visually_hidden_from_conversation: true } }),
    node("ctx", "sys", { author: { role: "user" }, content: { content_type: "user_editable_context", user_profile: "I live in Lisbon.\nI have two children.", user_instructions: "- Answer briefly." } }),
    node("u1", "ctx", said("user", ["Plan a day in Porto"], 1_790_000_001)),
    // An edit: the first try, then the one ChatGPT showed.
    node("a-old", "u1", said("assistant", ["An old answer"], 1_790_000_002)),
    node("a1", "u1", { author: { role: "assistant" }, create_time: 1_790_000_003, content: { content_type: "thoughts", thoughts: [] } }),
    node("a2", "a1", said("assistant", ["Start at the Ribeira \ue200cite\ue202turn0search0\ue201 and walk.", { content_type: "image_asset_pointer", asset_pointer: "sediment://x" }], 1_790_000_004)),
    node("t1", "a2", { author: { role: "tool" }, create_time: 1_790_000_005, content: { content_type: "execution_output", text: "ok" } }),
    node("u2", "t1", said("user", [`Thanks \ud83d`], 1_790_000_006)),
  ]),
});

describe("a ChatGPT conversation", () => {
  it("keeps the shown branch's words, the custom instructions apart, and counts the rest", () => {
    const leftOut: LeftOut = new Map();
    const read = chatgptConversation(conversation("u2"), leftOut)!;
    expect(read.customInstructions).toEqual(["I live in Lisbon.", "I have two children.", "Answer briefly."]);
    expect(read.project).toBe("g-p-abc");
    expect(read.conversation.said.length).toBe(3);
    expect(renderConversation(read.conversation)).toContain("# Trip to Porto (2026-09-21)");
    expect(renderConversation(read.conversation)).toContain("**ChatGPT** (2026-09-21 14:13 UTC): Start at the Ribeira and walk.\n\n[a picture]");
    expect(renderConversation(read.conversation)).not.toContain("An old answer");
    expect(renderConversation(read.conversation)).toContain("Thanks \ufffd");
    expect(Object.fromEntries(leftOut)).toEqual({ "context ChatGPT added and didn't show": 1, "steps of the model's reasoning": 1, "tool results": 1 });
  });

  it("finds the newest leaf when the shown one is missing, and survives a loop in the tree", () => {
    const read = chatgptConversation(conversation(undefined), new Map())!;
    expect(renderConversation(read.conversation)).toContain("Thanks");
    const looped = conversation("u2");
    (looped.mapping as Record<string, { parent: string | null }>)["root"]!.parent = "u2";
    expect(chatgptConversation(looped, new Map())!.conversation.said.length).toBe(3);
  });
});
