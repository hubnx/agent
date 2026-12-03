// A ChatGPT data export for tests (docs/port/imports.md › What competitors show): split into two
// shards listed by `export_manifest.json`, one conversation repeated across them, one damaged, a conversation in a
// Project, custom instructions, and the files an export has beside them (account details, a group chat, a picture,
// the web page copy). Made up throughout.

import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const chatgptExpects = {
  conversations: 3,
  messages: 10,
  customInstructions: ["I live in Lisbon.", "I teach maths.", "Answer briefly."],
  broken: 1,
  doubled: 1,
} as const;

const node = (id: string, parent: string | null, role: string | null, text: string | null, time: number) => [id, { id, parent, message: role ? { author: { role }, create_time: time, content: { content_type: "text", parts: [text] } } : null }] as const;

function conversation(id: string, title: string, turns: readonly [string, string][], extra: Record<string, unknown> = {}) {
  const nodes: (readonly [string, unknown])[] = [node(`${id}-root`, null, null, null, 0)];
  let parent = `${id}-root`;
  turns.forEach(([asked, answered], index) => {
    nodes.push(node(`${id}-u${index}`, parent, "user", asked, 1_790_000_000 + index * 10));
    nodes.push(node(`${id}-a${index}`, `${id}-u${index}`, "assistant", answered, 1_790_000_005 + index * 10));
    parent = `${id}-a${index}`;
  });
  return { id, title, create_time: 1_790_000_000, current_node: parent, mapping: Object.fromEntries(nodes), ...extra };
}

const withInstructions = conversation("c1", "Lesson plan", [["Plan a lesson on fractions", "Start with pizza slices \ue200cite\ue202turn0\ue201."]]);
(withInstructions.mapping as Record<string, unknown>)["c1-ctx"] = { id: "c1-ctx", parent: "c1-root", message: { author: { role: "user" }, content: { content_type: "user_editable_context", user_profile: "I live in Lisbon.\nI teach maths.", user_instructions: "Answer briefly." } } };

const shardOne = [withInstructions, conversation("c2", "Porto weekend", [["Where to eat in Porto?", "Try a francesinha."], ["And dessert?", "Pastel de nata."]])];
const shardTwo = [conversation("c2", "Porto weekend", [["Where to eat in Porto?", "Try a francesinha."]]), conversation("c3", "Thesis", [["Outline chapter 2", "Here is an outline."], ["Shorter", "A shorter one."]], { gizmo_id: "g-p-thesis" })];

/** Writes the export unpacked into `folder`; with `zipTo`, also zips it there, as ChatGPT sends it. */
export async function chatgptExportFixture(folder: string, zipTo?: string): Promise<void> {
  await mkdir(join(folder, "file-attachments"), { recursive: true });
  await writeFile(join(folder, "conversations-000.json"), JSON.stringify(shardOne));
  // The second shard has a damaged conversation between two good ones.
  await writeFile(join(folder, "conversations-001.json"), JSON.stringify(shardTwo).replace('},{"id":"c3"', '},{"id": broken},{"id":"c3"'));
  await writeFile(join(folder, "export_manifest.json"), JSON.stringify({ logical_files: { "conversations.json": { files: ["conversations-000.json", "conversations-001.json"], shard_count: 2 } } }));
  await writeFile(join(folder, "user.json"), JSON.stringify({ email: "teacher@example.org", phone_number: "+351000000000" }));
  await writeFile(join(folder, "group_chats.json"), JSON.stringify([{ id: "g1", messages: [{ author: "someone else", text: "hello" }] }]));
  await writeFile(join(folder, "chat.html"), "<html><body>conversations</body></html>");
  await writeFile(join(folder, "file-attachments", "file_abc.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (zipTo) execFileSync("/usr/bin/zip", ["-q", "-r", zipTo, "."], { cwd: folder });
}
