// The person's assistant as the conversation shows it (docs/decisions/v1-step3.md › 3b): its name and picture, for
// every view that speaks in its voice (words.assistant). Loaded as the window starts and changed by Settings › Your
// assistant; views told of a change put the new name and picture in place.
import type { Assistant, DrawnPicture } from "@surehand/core/running";
import bloom from "../../brand/assistants/bloom.svg";
import drop from "../../brand/assistants/drop.svg";
import hill from "../../brand/assistants/hill.svg";
import leaf from "../../brand/assistants/leaf.svg";
import moon from "../../brand/assistants/moon.svg";
import spark from "../../brand/assistants/spark.svg";
import sun from "../../brand/assistants/sun.svg";
import wave from "../../brand/assistants/wave.svg";

export const drawnPictureUrls: Readonly<Record<DrawnPicture, string>> = { leaf, sun, wave, spark, drop, hill, moon, bloom };

export type AssistantShown = { readonly name: string; readonly pictureUrl: string };

let shown: AssistantShown = { name: "hubnx Agent", pictureUrl: leaf };
const listeners = new Set<(assistant: AssistantShown) => void>();

/** The picture's address: a drawn one's, or the person's own (a data URL from the main process), falling back to the leaf. */
export function pictureUrlOf(assistant: Assistant, ownPicture: string | null): string {
  return assistant.picture.kind === "own" ? (ownPicture ?? leaf) : drawnPictureUrls[assistant.picture.id];
}

export function assistantShown(): AssistantShown {
  return shown;
}

export function showAssistant(next: AssistantShown): void {
  shown = next;
  for (const listener of listeners) listener(next);
}

export function onAssistantShown(listener: (assistant: AssistantShown) => void): void {
  listeners.add(listener);
}
