// Ollama on this computer, for "Choose your AI" (docs/decisions/v1-step2.md › 2b): whether it runs, which models it
// has, a model's download with its progress (Ollama's own pull), and the context hubnx Agent needs. Only ever
// 127.0.0.1: nothing leaves the computer.
import { contextTokensFor } from "./choices.ts";
import type { Place } from "./local-speed.ts";
import { ModelError, type ModelProvider } from "./types.ts";

const base = "http://127.0.0.1:11434";

/** Null when Ollama isn't running (or isn't installed); otherwise the models it has. */
export async function ollamaModels(options: { readonly fetch?: typeof fetch } = {}): Promise<readonly string[] | null> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(`${base}/api/tags`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: { name?: string }[] };
    return (body.models ?? []).flatMap((model) => (typeof model.name === "string" ? [model.name] : []));
  } catch {
    return null;
  }
}

/**
 * Whether Ollama says a model reads pictures: its own `/api/show` lists what the model can do ("completion", "tools",
 * "vision"). Null when Ollama isn't running, doesn't know the model, or is too old to list capabilities.
 */
export async function ollamaSeesPictures(model: string, options: { readonly fetch?: typeof fetch } = {}): Promise<boolean | null> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(`${base}/api/show`, { method: "POST", body: JSON.stringify({ model }), signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const { capabilities } = (await response.json()) as { capabilities?: unknown };
    return Array.isArray(capabilities) ? capabilities.includes("vision") : null;
  } catch {
    return null;
  }
}

/** Ollama's models with their size on disk; null when it isn't running. */
export async function ollamaModelSizes(options: { readonly fetch?: typeof fetch } = {}): Promise<readonly { readonly name: string; readonly bytes: number }[] | null> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(`${base}/api/tags`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: { name?: string; size?: number }[] };
    return (body.models ?? []).flatMap((model) => (typeof model.name === "string" ? [{ name: model.name, bytes: typeof model.size === "number" ? model.size : 0 }] : []));
  } catch {
    return null;
  }
}

/** Removes a model from Ollama ("Delete all of hubnx Agent's data", for the ones hubnx Agent downloaded); false if it couldn't. */
export async function deleteOllamaModel(model: string, options: { readonly fetch?: typeof fetch } = {}): Promise<boolean> {
  const send = options.fetch ?? fetch;
  const response = await send(`${base}/api/delete`, { method: "DELETE", body: JSON.stringify({ model }), signal: AbortSignal.timeout(30_000) }).catch(() => null);
  return response?.ok === true;
}

/** Downloads a model, reporting bytes as they come; throws in plain words when it can't. */
export async function pullOllamaModel(model: string, onProgress: (completed: number, total: number) => void, options: { readonly fetch?: typeof fetch; readonly signal?: AbortSignal } = {}): Promise<void> {
  const send = options.fetch ?? fetch;
  const response = await send(`${base}/api/pull`, { method: "POST", body: JSON.stringify({ model, stream: true }), ...(options.signal ? { signal: options.signal } : {}) }).catch(() => null);
  if (!response?.ok || !response.body) throw new Error("Ollama didn't answer: check it's running, then try again.");
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      const event = JSON.parse(line) as { status?: string; completed?: number; total?: number; error?: string };
      if (event.error) throw new Error(`Ollama couldn't download ${model}: ${event.error}`);
      if (typeof event.total === "number" && typeof event.completed === "number") onProgress(event.completed, event.total);
      if (event.status === "success") return;
    }
  }
  throw new Error(`The download of ${model} stopped before it finished: try again.`);
}

/** The copy of a model hubnx Agent calls: the same files, with its context set ("surehand-qwen3.5-9b-64k"). */
export function contextModelName(model: string, contextTokens: number): string {
  return `surehand-${model.replace(/:latest$/, "").replace(/[^a-z0-9._-]/gi, "-").toLowerCase()}-${Math.round(contextTokens / 1024)}k`;
}

/**
 * The local route's provider, calling a copy of the chosen model with its context set: Ollama's OpenAI-compatible
 * address can't set one, and its own default (4K below 24 GB of video memory) cuts an agent's instructions and tools
 * short. The copy is made once per model before its first call (Ollama's create, which shares the model's files), and
 * again on a later call if making it failed, so Ollama started after hubnx Agent is still set right.
 */
export function withOllamaContext(inner: ModelProvider, options: { readonly fetch?: typeof fetch } = {}): ModelProvider {
  const send = options.fetch ?? fetch;
  const made = new Map<string, Promise<string>>();
  const copyOf = (model: string, signal: AbortSignal | undefined): Promise<string> => {
    let copy = made.get(model);
    if (!copy) {
      const contextTokens = contextTokensFor(model);
      const name = contextModelName(model, contextTokens);
      copy = (async () => {
        const limit = AbortSignal.timeout(60_000);
        const response = await send(`${base}/api/create`, { method: "POST", body: JSON.stringify({ model: name, from: model, parameters: { num_ctx: contextTokens }, stream: false }), signal: signal ? AbortSignal.any([signal, limit]) : limit }).catch(() => null);
        if (!response?.ok) {
          const said = response ? ((await response.json().catch(() => ({}))) as { error?: string }).error : undefined;
          throw new ModelError({ kind: "network", provider: inner.displayName, message: said ? `Ollama couldn't prepare ${model}: ${said}` : "Ollama didn't answer: check it's running, then try again." });
        }
        return name;
      })();
      made.set(model, copy);
      // Tried again on the next call, never left failed.
      copy.catch(() => made.delete(model));
    }
    return copy;
  };
  return {
    ...inner,
    async *stream(request) {
      try {
        yield* inner.stream({ ...request, model: await copyOf(request.model, request.signal) });
      } catch (error) {
        // The copy was removed since it was made (`ollama rm`): it's made again on the next call (models 9).
        if (/not found/i.test(error instanceof Error ? error.message : String(error))) made.delete(request.model);
        throw error;
      }
    },
  };
}

/**
 * Where hubnx Agent's copy of a model sits now, by Ollama's list of loaded models (`/api/ps`: `size_vram` against
 * `size`): asked after a call, while it's still loaded. Only hubnx Agent's copy is looked for, never the person's own of
 * the same model, which may sit elsewhere (step 8's review, speed 10). Null when Ollama doesn't say.
 */
export async function ollamaPlace(model: string, options: { readonly fetch?: typeof fetch } = {}): Promise<Place | null> {
  const send = options.fetch ?? fetch;
  const copy = contextModelName(model, contextTokensFor(model));
  try {
    const response = await send(`${base}/api/ps`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const { models } = (await response.json()) as { models?: readonly { name?: string; model?: string; size?: number; size_vram?: number }[] };
    const loaded = models?.find((each) => [each.name, each.model].some((name) => name === copy || name === `${copy}:latest`));
    if (!loaded || typeof loaded.size_vram !== "number" || typeof loaded.size !== "number") return null;
    // A sliver on the processor (Ollama's own buffers) still counts as wholly on the chip.
    return loaded.size_vram === 0 ? "processor" : loaded.size_vram >= loaded.size * 0.98 ? "graphics_chip" : "partly";
  } catch {
    return null;
  }
}
