// What one model call cost, in US dollars. The spending cap (roadmap step 3) adds these up, so a call is
// either priced, free (a runner on this computer), or unpriced: never a silent $0 for a model we have no
// price for.

import { priceOn, searchPrices, type ModelPrice, type TokenPrices } from "./prices.ts";
import { routePayer, type ModelRoute } from "./routes.ts";
import type { Usage } from "./types.ts";

export type CallCost =
  | {
      readonly kind: "priced";
      readonly usd: number;
      /** `price_table_at_most`: the reply didn't say how much it wrote to the cache, so every write was assumed. */
      readonly basis: "reported_by_provider" | "price_table" | "price_table_at_most";
    }
  | { readonly kind: "free" } // a runner on the person's own computer
  | { readonly kind: "included_in_plan" } // a ChatGPT plan's allowance: no money per call, the plan's own limits apply
  | { readonly kind: "unpriced" }; // no price for this model on this route on that day: the cap must not guess

export function callCost(route: ModelRoute, model: string, usage: Usage, at: Date): CallCost {
  const payer = routePayer(route);
  if (payer === "this_computer") return { kind: "free" };
  if (payer === "plan") return { kind: "included_in_plan" };
  // A provider's own figure (OpenRouter's) beats our table: it knows its discounts and its routing.
  if (usage.reportedCostUsd !== null) return { kind: "priced", usd: usage.reportedCostUsd, basis: "reported_by_provider" };
  const price = priceOn(route, model, at.toISOString().slice(0, 10));
  if (!price) return { kind: "unpriced" };
  const rates = rateFor(price, usage);
  const writesUnknown = usage.cacheWriteInputTokens === null && rates.cacheWrite > rates.input;
  // Searches are billed apart from their tokens (v1-step2.md › 2c).
  const searches = (usage.webSearches ?? 0) * (searchPrices[route]?.usdPerSearch ?? 0);
  return { kind: "priced", usd: costFromPrice(price, usage) + searches, basis: writesUnknown ? "price_table_at_most" : "price_table" };
}

export function costFromPrice(price: ModelPrice, usage: Usage): number {
  const rates = rateFor(price, usage);
  const written = usage.cacheWriteInputTokens ?? 0;
  const plainInput = usage.inputTokens - usage.cachedInputTokens - written;
  // Unreported writes: any uncached input may have been written, so it's priced at whichever rate is higher.
  const plainRate = usage.cacheWriteInputTokens === null ? Math.max(rates.input, rates.cacheWrite) : rates.input;
  const dollars = plainInput * plainRate + usage.cachedInputTokens * rates.cacheRead + written * rates.cacheWrite + usage.outputTokens * rates.output;
  return dollars / 1_000_000;
}

// The app's own reminder turn, measured 2026-11-17 (local/app-check/qwen3.5-4b/): two calls with about 2,700 tokens of
// instructions and tools each, the second read from the cache, and 350 written. Counted at the dearer reading: every
// first-call input written to the cache, and 30% more tokens, as other models' tokenizers count more than Qwen's.
const reminderTurn: readonly Usage[] = [
  { inputTokens: 2_700, outputTokens: 240, cachedInputTokens: 0, cacheWriteInputTokens: 2_700, reportedCostUsd: null },
  { inputTokens: 2_850, outputTokens: 110, cachedInputTokens: 2_700, cacheWriteInputTokens: 150, reportedCostUsd: null },
];
const tokenizerMargin = 1.3;

/**
 * What a reminder costs on this model, for "A reminder: about 2¢" (v1-step2.md › 2d): an estimate the receipts
 * correct, never a promise. Null where the model has no price; `price` is a catalog's own, for a model chosen from
 * OpenRouter's list.
 */
export function reminderCostUsd(route: ModelRoute, model: string, at: Date, price?: TokenPrices): number | null {
  const known = price ?? priceOn(route, model, at.toISOString().slice(0, 10));
  if (!known) return null;
  const asPrice: ModelPrice = { ...known, source: "", checked: "" };
  return reminderTurn.reduce((sum, usage) => sum + costFromPrice(asPrice, usage), 0) * tokenizerMargin;
}

function rateFor(price: ModelPrice, usage: Usage): TokenPrices {
  // Long-context rates apply to the whole call once its input passes the threshold, not only to the tokens above it.
  return price.longContext && usage.inputTokens > price.longContext.aboveInputTokens ? price.longContext : price;
}
