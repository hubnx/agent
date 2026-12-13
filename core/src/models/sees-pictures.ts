// Whether the AI the person chose can read a picture (docs/decisions/0.3-features.md › 1), asked before a message with
// one goes anywhere, so a picture sent to an AI that can't see it is never lost in a failed call: the message stays in
// the conversation, the file stays saved, and the person is told what to do.

import { lmStudioModels } from "./lm-studio.ts";
import { ollamaSeesPictures } from "./ollama.ts";
import { openRouterCatalog } from "./openrouter.ts";
import type { ModelRoute } from "./routes.ts";
import { ModelError, type Message } from "./types.ts";

/** `unknown`: the service doesn't say, so the picture is tried (and a refusal is then told as `cannotSeePicturesWords`). */
export type PictureSight = "yes" | "no" | "unknown";

/** Said whenever an AI can't read a picture, whether it was found out before the call or the call was refused. */
export const cannotSeePicturesWords = "This AI can't see pictures. Choose one that can in Settings, or describe it.";

/**
 * Per route, from what each service itself says. ChatGPT, OpenAI and Anthropic read pictures on every model they offer
 * to us (OpenAI's GPT-6 and later too); OpenRouter's catalog, Ollama's `/api/show` and LM Studio's model list say it per
 * model; any other service isn't asked about, only tried.
 */
export async function seesPictures(route: ModelRoute, model: string, options: { readonly fetch?: typeof fetch } = {}): Promise<PictureSight> {
  switch (route) {
    case "chatgpt":
    case "openai":
    case "anthropic":
      return "yes";
    case "openrouter":
      return sight((await openRouterCatalog(options))?.find((each) => each.id === model)?.images);
    case "ollama":
      return sight(await ollamaSeesPictures(model, options));
    case "lmstudio":
      return sight((await lmStudioModels(options))?.find((each) => each.model === model)?.vision);
    default:
      return "unknown";
  }
}

const sight = (says: boolean | null | undefined): PictureSight => (says === undefined || says === null ? "unknown" : says ? "yes" : "no");

/**
 * Whether a failed call was the picture's doing: the service called the request wrong, and the request's newest message
 * (the person's, which opened the call) carried a picture. A service that was only tried can answer this way.
 */
export function pictureRefusal(error: ModelError, messages: readonly Message[]): boolean {
  if (error.kind !== "bad_request") return false;
  const newest = messages.at(-1);
  return newest?.role === "user" && newest.content.some((part) => part.type === "image");
}
