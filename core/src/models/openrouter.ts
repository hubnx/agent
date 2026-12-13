// OpenRouter's catalog (docs/decisions/v1-step2.md › 2d): its public list of models with each one's price, read
// without a key, for its tiers' estimates and "Any model". Each call's real cost comes from OpenRouter's own report
// (cost.ts), never from here.
import type { TokenPrices } from "./prices.ts";

export type CatalogModel = {
  readonly id: string;
  readonly name: string;
  readonly prices: TokenPrices;
  readonly tools: boolean;
  /** Whether it takes pictures as input; null when the catalog doesn't say. */
  readonly images: boolean | null;
};

type WireModel = { id?: unknown; name?: unknown; pricing?: { prompt?: unknown; completion?: unknown; input_cache_read?: unknown; input_cache_write?: unknown }; supported_parameters?: unknown; architecture?: { input_modalities?: unknown } };

const perMillion = (value: unknown): number | null => {
  const each = typeof value === "string" ? Number(value) : typeof value === "number" ? value : Number.NaN;
  return Number.isFinite(each) && each >= 0 ? each * 1_000_000 : null;
};

/** Null when OpenRouter can't be reached; models without a price or a name are left out. */
export async function openRouterCatalog(options: { readonly fetch?: typeof fetch } = {}): Promise<readonly CatalogModel[] | null> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: WireModel[] };
    return (body.data ?? []).flatMap((model) => {
      const input = perMillion(model.pricing?.prompt);
      const output = perMillion(model.pricing?.completion);
      if (typeof model.id !== "string" || typeof model.name !== "string" || input === null || output === null) return [];
      // A cache price the catalog doesn't give is the plain input price: the estimate may run high, never low.
      const prices: TokenPrices = { input, output, cacheRead: perMillion(model.pricing?.input_cache_read) ?? input, cacheWrite: perMillion(model.pricing?.input_cache_write) ?? input };
      return [{ id: model.id, name: model.name, prices, tools: Array.isArray(model.supported_parameters) && model.supported_parameters.includes("tools"), images: Array.isArray(model.architecture?.input_modalities) ? model.architecture.input_modalities.includes("image") : null }];
    });
  } catch {
    return null;
  }
}
