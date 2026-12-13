// LM Studio on this computer, found as Ollama is (roadmap › Now and next 6, agreed 2026-11-18): whether its server
// runs, which AIs it has to pick from, and the context hubnx Agent needs, set when it loads one. Only ever its own
// address on 127.0.0.1: nothing leaves the computer. Its native API (LM Studio 0.4 and later,
// https://lmstudio.ai/docs/developer/rest/list, read 2026-11-29) says each model's name, whether it was trained to use
// tools and the context it's loaded with; an older LM Studio answers only the OpenAI-compatible list, read instead.
import { contextTokensFor } from "./choices.ts";
import { openAICompatiblePresets } from "./openai-compatible-presets.ts";
import { ModelError, type ModelProvider } from "./types.ts";

const openAIBase = openAICompatiblePresets.lmstudio.baseUrl;
const nativeBase = `${new URL(openAIBase).origin}/api/v1`;
/** A second at most: the chooser asks it on every open, and LM Studio closed must cost nothing. */
const askedFor = 1_000;

/**
 * An AI LM Studio has. `toolUse`: whether it was trained to call tools, which hubnx Agent needs to do anything; null when
 * an older LM Studio doesn't say. `vision`: whether it reads pictures, null likewise. `loadedContext`: the context it's
 * loaded with now, null when it isn't loaded (or not said).
 */
export type LmStudioModel = { readonly model: string; readonly name: string; readonly toolUse: boolean | null; readonly vision: boolean | null; readonly loadedContext: number | null };

type NativeModel = {
  readonly type?: string;
  readonly key?: string;
  readonly display_name?: string;
  readonly max_context_length?: number | null;
  readonly capabilities?: { readonly trained_for_tool_use?: boolean; readonly vision?: boolean };
  readonly loaded_instances?: readonly { readonly config?: { readonly context_length?: number } }[];
};

/**
 * Null when LM Studio's server isn't running (or refuses: its API token is on); otherwise the AIs hubnx Agent can run
 * there: language models only (never an embedding model), and none whose largest context is under what hubnx Agent sets.
 */
export async function lmStudioModels(options: { readonly fetch?: typeof fetch } = {}): Promise<readonly LmStudioModel[] | null> {
  const send = options.fetch ?? fetch;
  const native = await nativeModels(send);
  if (native !== null) return native;
  const listed = await readJson(send, `${openAIBase}/models`);
  if (listed === null || !Array.isArray((listed as { data?: unknown }).data)) return null;
  // The OpenAI-compatible list says nothing but each id: an embedding model is known only by its name.
  return ((listed as { data: readonly { id?: unknown }[] }).data).flatMap((each) => (typeof each.id === "string" && !/embed/i.test(each.id) ? [{ model: each.id, name: shortName(each.id), toolUse: null, vision: null, loadedContext: null }] : []));
}

/**
 * The AIs hubnx Agent offers from LM Studio's: those that can use tools, or whose older LM Studio doesn't say, loaded
 * ones first (no wait for them); and how many it left out because they can't use tools, so the chooser can say why it
 * offers none.
 */
export function usableLmStudioModels(models: readonly LmStudioModel[]): { readonly usable: readonly LmStudioModel[]; readonly withoutTools: number } {
  const usable = models.filter((each) => each.toolUse !== false).sort((a, b) => Number(b.loadedContext !== null) - Number(a.loadedContext !== null));
  return { usable, withoutTools: models.length - usable.length };
}

/** From LM Studio's native list (0.4 and later), which says what's loaded and with what context; null without it. */
async function nativeModels(send: typeof fetch): Promise<readonly LmStudioModel[] | null> {
  const native = await readJson(send, `${nativeBase}/models`);
  if (native === null || !Array.isArray((native as { models?: unknown }).models)) return null;
  return ((native as { models: readonly NativeModel[] }).models).flatMap((each) => {
    if (each.type !== "llm" || typeof each.key !== "string") return [];
    if (typeof each.max_context_length === "number" && each.max_context_length < contextTokensFor(each.key)) return [];
    const loaded = (each.loaded_instances ?? []).flatMap((instance) => (typeof instance.config?.context_length === "number" ? [instance.config.context_length] : []));
    const toolUse = each.capabilities?.trained_for_tool_use;
    const vision = each.capabilities?.vision;
    return [{ model: each.key, name: typeof each.display_name === "string" && each.display_name.trim() !== "" ? each.display_name : shortName(each.key), toolUse: typeof toolUse === "boolean" ? toolUse : null, vision: typeof vision === "boolean" ? vision : null, loadedContext: loaded.length > 0 ? Math.max(...loaded) : null }];
  });
}

/** "qwen/qwen3-8b" is shown as "qwen3-8b": the publisher is LM Studio's folder, not the AI's name. */
function shortName(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1);
}

async function readJson(send: typeof fetch, url: string): Promise<unknown> {
  try {
    const response = await send(url, { signal: AbortSignal.timeout(askedFor) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/**
 * The LM Studio route's provider, with the chosen AI loaded at the context hubnx Agent sets (as Ollama's copy is,
 * ollama.ts): LM Studio loads a model on its first call with its own default, often 4,096 tokens, which can't hold
 * hubnx Agent's instructions and tools. Before a model's first call: loaded with enough already, nothing is done; not
 * loaded, it's loaded with hubnx Agent's context; loaded with less, it's left as the person loaded it (it may be in use
 * in LM Studio's own chat) and they're told how to fix it. An LM Studio without the native API is called as it is.
 */
export function withLmStudioContext(inner: ModelProvider, options: { readonly fetch?: typeof fetch } = {}): ModelProvider {
  const send = options.fetch ?? fetch;
  const ready = new Map<string, Promise<void>>();
  const readyFor = (model: string, signal: AbortSignal | undefined): Promise<void> => {
    let made = ready.get(model);
    if (!made) {
      made = loadWithContext(send, model, inner.displayName, signal);
      ready.set(model, made);
      // Tried again on the next call: LM Studio may be fixed (or started) by then.
      made.catch(() => ready.delete(model));
    }
    return made;
  };
  return {
    ...inner,
    async *stream(request) {
      await readyFor(request.model, request.signal);
      yield* inner.stream(request);
    },
  };
}

async function loadWithContext(send: typeof fetch, model: string, provider: string, signal: AbortSignal | undefined): Promise<void> {
  const needed = contextTokensFor(model);
  // Only the native list says what's loaded: not running, or an older LM Studio, is called as it is, and the call
  // itself says what's wrong, in the provider's words.
  const found = (await nativeModels(send))?.find((each) => each.model === model);
  if (!found) return;
  if (found.loadedContext !== null) {
    if (found.loadedContext >= needed) return;
    throw new ModelError({ kind: "needs_setup", provider, message: lmStudioContextTooSmall(found.name, found.loadedContext, needed) });
  }
  const response = await send(`${nativeBase}/models/load`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, context_length: needed }), ...(signal ? { signal } : {}) }).catch(() => null);
  if (!response?.ok) throw new ModelError({ kind: "needs_setup", provider, message: `LM Studio couldn't load ${found.name}. Check in LM Studio that it has room for it, then ask again.` });
}

/** Said when the person loaded the AI with too little room; the fix is theirs, in LM Studio. */
export function lmStudioContextTooSmall(name: string, loaded: number, needed: number): string {
  return `LM Studio has ${name} loaded with room for ${loaded.toLocaleString("en-US")} tokens, and hubnx Agent needs ${needed.toLocaleString("en-US")}. In LM Studio, eject it and hubnx Agent loads it with enough, or load it yourself with a context length of ${needed.toLocaleString("en-US")} or more.`;
}
