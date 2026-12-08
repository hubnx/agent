// Every route to a model hubnx Agent offers, and the provider for each. A route is a way of paying for a model
// (a service and its key, a ChatGPT plan, or a runner on this computer), so the same model can be reached by
// several routes at different prices. The settings screen, the price table and the live check read this list.

import { anthropicProvider } from "./anthropic.ts";
import { openAICompatibleProvider } from "./openai-compatible.ts";
import { openAICompatiblePresets, type OpenAICompatiblePresetName } from "./openai-compatible-presets.ts";
import { openAIResponsesProvider } from "./openai-responses.ts";
import { withLmStudioContext } from "./lm-studio.ts";
import { withOllamaContext } from "./ollama.ts";
import type { ModelProvider } from "./types.ts";

/** A route with a provider of its own; every other route is an OpenAI-compatible preset. */
type NativeRoute = "anthropic" | "openai" | "chatgpt";
export type ModelRoute = NativeRoute | OpenAICompatiblePresetName;

const nativeRoutes: readonly NativeRoute[] = ["anthropic", "openai", "chatgpt"];
export const modelRoutes: readonly ModelRoute[] = [...nativeRoutes, ...(Object.keys(openAICompatiblePresets) as OpenAICompatiblePresetName[])];

export function isModelRoute(name: string): name is ModelRoute {
  return (modelRoutes as readonly string[]).includes(name);
}

/** The route's name as the person reads it: "Anthropic", "your ChatGPT plan", "Ollama". */
export function routeName(route: ModelRoute): string {
  if (route === "anthropic") return "Anthropic";
  if (route === "openai") return "OpenAI";
  if (route === "chatgpt") return "your ChatGPT plan";
  return openAICompatiblePresets[route].displayName;
}

/** What a route needs before it can call a model. */
export type RouteCredential =
  | { readonly kind: "none" }
  | { readonly kind: "api_key"; readonly apiKey: string }
  /** A signed-in ChatGPT plan; `chatGPTSession` keeps its access token fresh. */
  | { readonly kind: "chatgpt_sign_in"; readonly session: { accessToken(): Promise<string> } };

export function credentialNeeded(route: ModelRoute): RouteCredential["kind"] {
  if (route === "chatgpt") return "chatgpt_sign_in";
  if (route === "anthropic" || route === "openai") return "api_key";
  return openAICompatiblePresets[route].needsKey ? "api_key" : "none";
}

/** Who pays for a call on this route, which decides how the spending cap counts it (cost.ts). */
export function routePayer(route: ModelRoute): "per_call" | "plan" | "this_computer" {
  if (route === "chatgpt") return "plan";
  if (route === "anthropic" || route === "openai") return "per_call";
  return openAICompatiblePresets[route].runsOnThisComputer ? "this_computer" : "per_call";
}

/**
 * Whether what the AI reads stays on this computer: a local route running a model of its own. Ollama also runs
 * models on its cloud, named "-cloud" (`kimi-k2:1t-cloud`, `glm-4.6:cloud`), and those are sent (step 5's review, E13).
 */
export function staysOnThisComputer(route: ModelRoute, model: string): boolean {
  return routePayer(route) === "this_computer" && !/(^|[-:])cloud$/i.test(model.trim());
}

export function providerFor(route: ModelRoute, credential: RouteCredential): ModelProvider {
  const needed = credentialNeeded(route);
  if (needed !== "none" && credential.kind !== needed) throw new Error(`The ${route} route needs ${needed === "api_key" ? "a key" : "a ChatGPT sign-in"}`);
  const apiKey = credential.kind === "api_key" ? credential.apiKey : undefined;
  switch (route) {
    case "anthropic":
      return anthropicProvider({ apiKey: apiKey! });
    case "openai":
      return openAIResponsesProvider({ displayName: "OpenAI", payer: "api_key", credential: async () => apiKey! });
    case "chatgpt": {
      const { session } = credential as Extract<RouteCredential, { kind: "chatgpt_sign_in" }>;
      return openAIResponsesProvider({ displayName: "ChatGPT plan", payer: "chatgpt_plan", credential: () => session.accessToken() });
    }
    case "ollama":
      return withOllamaContext(openAICompatibleProvider(openAICompatiblePresets.ollama));
    case "lmstudio":
      return withLmStudioContext(openAICompatibleProvider(openAICompatiblePresets.lmstudio));
    default:
      return openAICompatibleProvider({ ...openAICompatiblePresets[route], ...(apiKey ? { apiKey } : {}) });
  }
}
