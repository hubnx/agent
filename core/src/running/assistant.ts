// Your assistant (docs/decisions/v1-screens.md › Step 3, v1-step3.md › 3b): the name the person gives it, its picture
// and how it talks. Kept in hubnx Agent's settings; the name and the tone also reach the AI as one block of SOUL.md that
// Settings keeps, so a change reaches a conversation under way as any edit of SOUL.md does, and every other line the
// person wrote there stays as it is. The name is the assistant's, never the app's: the app, its rules, cards and
// receipts always say "hubnx Agent" (v1-step3.md › 3b: your assistant, built).
import { personaBlockOf, writePersonaBlock } from "../memory/files.ts";

export const defaultAssistantName = "hubnx Agent";
const longestName = 40;

/** The drawn pictures, in the app's style (app/brand/assistants/<id>.svg). */
export const drawnPictures = ["leaf", "sun", "wave", "spark", "drop", "hill", "moon", "bloom"] as const;
export type DrawnPicture = (typeof drawnPictures)[number];

/** A drawn one, or the person's own image, copied into the data folder by the app (assistant/picture.png). */
export type AssistantPicture = { readonly kind: "drawn"; readonly id: DrawnPicture } | { readonly kind: "own" };

export const tones = ["plain", "warm", "detailed"] as const;
export type Tone = (typeof tones)[number];

/** What each way of talking writes, in plain sentences to the AI. */
const toneLines: Readonly<Record<Tone, string>> = {
  plain: "Keep replies short and plain: the answer first, no small talk, no exclamation marks.",
  warm: "Be warm and friendly, like a thoughtful friend: a kind word where it fits, and still clear and to the point.",
  detailed: "Give fuller answers: explain your reasoning, mention the options and their trade-offs, and say what you'd check next.",
};

export type Assistant = { readonly name: string; readonly picture: AssistantPicture; readonly tone: Tone | null };

export const defaultAssistant: Assistant = { name: defaultAssistantName, picture: { kind: "drawn", id: "leaf" }, tone: null };

export function isAssistant(value: unknown): value is Assistant {
  if (typeof value !== "object" || value === null) return false;
  const { name, picture, tone } = value as Record<string, unknown>;
  const pictureOk = typeof picture === "object" && picture !== null && ((picture as { kind?: unknown }).kind === "own" || ((picture as { kind?: unknown }).kind === "drawn" && drawnPictures.includes((picture as { id?: unknown }).id as DrawnPicture)));
  return typeof name === "string" && nameProblem(name) === null && pictureOk && (tone === null || tones.includes(tone as Tone));
}

/**
 * Only what's checked, rebuilt from the fields hubnx Agent knows, so nothing else a caller sends is kept; or why not, in
 * plain words (step 3's review, app 18 and 22).
 */
export function checkedAssistant(value: unknown): Assistant | string {
  const given = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const problem = typeof given["name"] === "string" ? nameProblem(given["name"]) : "Give it a name, or keep hubnx Agent.";
  if (problem !== null) return problem;
  if (!isAssistant(value)) return "That picture or way of talking isn't one hubnx Agent offers.";
  const picture: AssistantPicture = value.picture.kind === "own" ? { kind: "own" } : { kind: "drawn", id: value.picture.id };
  return { name: value.name, picture, tone: value.tone };
}

/** Why a name can't be used, in plain words; null when it can. */
export function nameProblem(name: string): string | null {
  if (name.trim() === "") return "Give it a name, or keep hubnx Agent.";
  if (name !== name.trim() || /[\r\n\t]/.test(name)) return "A name is one line, with no spaces at either end.";
  if (Array.from(name).length > longestName) return `A name is ${longestName} characters at most.`;
  return null;
}

/** The block SOUL.md carries for these choices; null when there's nothing to say (the default name, no tone chosen). */
export function assistantBlock(assistant: Assistant): string | null {
  const lines = [...(assistant.name === defaultAssistantName ? [] : [`Your name is ${assistant.name}. The person chose it; the app you run in is still called hubnx Agent.`]), ...(assistant.tone ? [toneLines[assistant.tone]] : [])];
  return lines.length === 0 ? null : lines.join("\n");
}

/** Whether SOUL.md's block is what Settings last wrote, or the person changed it by hand since. */
export async function toneState(dataFolder: string, assistant: Assistant): Promise<"as_set" | "edited"> {
  return (await personaBlockOf(dataFolder)) === assistantBlock(assistant) ? "as_set" : "edited";
}

export type AssistantChange = { readonly kind: "done" } | { readonly kind: "edited_by_you" };

/**
 * Writes the new choices' block into SOUL.md. A block the person edited by hand is never replaced without their yes
 * (`replaceEdited`), except its name line, which follows a new name wherever it still reads as Settings wrote it.
 */
export async function applyAssistant(dataFolder: string, before: Assistant, after: Assistant, options: { readonly replaceEdited: boolean }): Promise<AssistantChange> {
  const current = await personaBlockOf(dataFolder);
  const edited = current !== assistantBlock(before);
  if (!edited || options.replaceEdited) {
    await writePersonaBlock(dataFolder, assistantBlock(after));
    return { kind: "done" };
  }
  if (after.tone !== before.tone) return { kind: "edited_by_you" };
  if (current !== null && after.name !== before.name) {
    // A function, so a "$" in the name is the name's, never a replacement pattern (step 3's review, core 9).
    const line = assistantBlock({ ...after, tone: null }) ?? "";
    const renamed = current.replace(/^Your name is .*$/m, () => line).replace(/^\n/, "");
    await writePersonaBlock(dataFolder, renamed.trim() === "" ? null : renamed);
  }
  return { kind: "done" };
}
