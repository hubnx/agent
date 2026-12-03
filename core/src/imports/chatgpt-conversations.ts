// One ChatGPT conversation from its export (docs/port/imports.md › What competitors show, from
// convoviz's format notes, 2026-11-10): the branch ChatGPT showed, as said messages; what was around them counted.
// A conversation is a tree (`mapping`: node id → {message, parent}); `current_node` is the shown leaf, but may be
// missing or point nowhere, then the newest leaf stands in. Custom instructions (`user_editable_context`) are the
// person's own words about themselves and how to answer: offered as memory lines, never kept as a message.

import { countLeftOut, dateOf, type Conversation, type LeftOut, type SaidMessage } from "./conversations.ts";
import { objectOf, textOf } from "./source-files.ts";

export type ChatgptConversation = { readonly conversation: Conversation; readonly customInstructions: readonly string[]; readonly project: string | null };

/** ChatGPT's citation markers: private-use characters around a reference ("\ue200cite\ue202turn0search0\ue201"). */
const citations = /[ \t]*\ue200[^\ue201]*\ue201|[\ue200-\ue204]/g;

export function chatgptConversation(value: unknown, leftOut: LeftOut): ChatgptConversation | null {
  const conversation = objectOf(value);
  const mapping = objectOf(conversation?.["mapping"]);
  const id = textOf(conversation?.["id"]) ?? textOf(conversation?.["conversation_id"]);
  if (!conversation || !mapping || !id) return null;
  const nodes = new Map(Object.entries(mapping).flatMap(([key, node]) => (objectOf(node) ? [[key, objectOf(node)!] as const] : [])));
  const branch = shownBranch(nodes, textOf(conversation["current_node"]));
  const said: SaidMessage[] = [];
  const customInstructions: string[] = [];
  // Custom instructions, wherever the tree holds them (on the shown branch or beside it).
  for (const node of nodes.values()) {
    const content = objectOf(objectOf(node["message"])?.["content"]);
    if (textOf(content?.["content_type"]) !== "user_editable_context") continue;
    for (const field of ["user_profile", "user_instructions"]) {
      const text = textOf(content?.[field])?.trim();
      if (text) customInstructions.push(...personsWords(text).split(/\n+/).map((line) => line.replace(/^\s*(?:[-*+\u2022\u2013\u2014\u00b7]|\d+[.)])\s+/, "").trim()).filter((line) => /[\p{L}\p{N}]/u.test(line)));
    }
  }
  for (const node of branch) {
    const message = objectOf(node["message"]);
    if (!message) continue;
    const role = textOf(objectOf(message["author"])?.["role"]);
    const content = objectOf(message["content"]);
    const kind = textOf(content?.["content_type"]) ?? "text";
    if (kind === "user_editable_context") continue;
    if (objectOf(message["metadata"])?.["is_visually_hidden_from_conversation"] === true) {
      countLeftOut(leftOut, "context ChatGPT added and didn't show");
      continue;
    }
    if (role !== "user" && role !== "assistant") {
      countLeftOut(leftOut, role === "tool" ? "tool results" : "system messages");
      continue;
    }
    if (kind === "thoughts" || kind === "reasoning_recap") {
      countLeftOut(leftOut, "steps of the model's reasoning");
      continue;
    }
    if (kind === "execution_output" || kind.startsWith("tether_")) {
      countLeftOut(leftOut, kind === "execution_output" ? "code results" : "quotes from web pages");
      continue;
    }
    const text = kind === "code" ? `\`\`\`\n${textOf(content?.["text"]) ?? ""}\n\`\`\`` : textOfParts(content?.["parts"]);
    if (text.trim() === "") continue;
    const time = typeof message["create_time"] === "number" ? dateOf(message["create_time"] * 1000) : null;
    said.push({ who: role === "user" ? "You" : "ChatGPT", at: time, text: text.replace(citations, "").trim() });
  }
  const created = typeof conversation["create_time"] === "number" ? (dateOf(conversation["create_time"] * 1000)?.toISOString() ?? null) : null;
  const gizmo = textOf(conversation["gizmo_id"]);
  return {
    conversation: { id, title: textOf(conversation["title"]), startedAt: created, fallbackTitle: "A conversation with ChatGPT", said },
    customInstructions,
    // A Project's conversations carry its id ("g-p-…"); other custom GPTs aren't Projects.
    project: gizmo?.startsWith("g-p-") ? gizmo : null,
  };
}

/**
 * The person's own words in a custom-instructions field. ChatGPT stores them inside its own preamble to the model
 * ("The user provided the following information about themselves… User profile: ```…```"): only the fenced text
 * after "User profile:" or "…respond:" is theirs (the second review). Plain text with no fence is all theirs.
 */
function personsWords(text: string): string {
  const fenced = [...text.matchAll(/(?:user profile|respond)\s*:\s*```([\s\S]*?)```/gi)].map((match) => match[1]!.trim());
  if (fenced.length > 0) return fenced.join("\n");
  const anyFence = [...text.matchAll(/```([\s\S]*?)```/g)].map((match) => match[1]!.trim());
  return anyFence.length > 0 ? anyFence.join("\n") : text;
}

/** The nodes from the root to the shown leaf, in order; a loop in the tree ends the walk. */
function shownBranch(nodes: ReadonlyMap<string, Record<string, unknown>>, current: string | null): Record<string, unknown>[] {
  let leaf = current && nodes.has(current) ? current : null;
  if (!leaf) {
    // The newest message whose node no other node names as its parent.
    const parents = new Set([...nodes.values()].map((node) => textOf(node["parent"])).filter((parent): parent is string => parent !== null));
    let newest = -Infinity;
    for (const [key, node] of nodes) {
      if (parents.has(key)) continue;
      const time = Number(objectOf(node["message"])?.["create_time"] ?? 0);
      if (time >= newest) {
        newest = time;
        leaf = key;
      }
    }
  }
  const branch: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (let key = leaf; key && nodes.has(key) && !seen.has(key); key = textOf(nodes.get(key)!["parent"])) {
    seen.add(key);
    branch.push(nodes.get(key)!);
  }
  return branch.reverse();
}

/** A message's parts as text: strings and text parts as they are, a picture or file named, anything else skipped. */
function textOfParts(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  const out: string[] = [];
  for (const part of parts) {
    if (typeof part === "string") out.push(part);
    else {
      const object = objectOf(part);
      const kind = textOf(object?.["content_type"]);
      if (kind === "text" && textOf(object?.["text"])) out.push(textOf(object!["text"])!);
      else if (kind === "image_asset_pointer") out.push("[a picture]");
      else if (kind) out.push(`[${kind.replace(/_/g, " ")}]`);
    }
  }
  return out.join("\n\n");
}
