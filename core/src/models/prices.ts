// What each model costs per route, in US dollars per million tokens, copied from each provider's own
// pricing page on the date in `checked`. The one place a price lives; `cost.ts` does the arithmetic. A
// model missing here, or a date outside every one of its price windows, is unpriced, and the spending cap
// treats it as such, never as $0.
//
// To update: read the page in `source`, change the figures and `checked` together, and keep a dated copy
// of the page as read.
//
// Where a page leaves a rule open, the entry takes the reading that costs more, so the cap may overcount
// but never undercounts:
// - DeepSeek's peak price, though it charges half off-peak (the page doesn't say whether a call's start
//   or end sets the rate).
// - Long-context rates on the whole call once over the threshold (OpenAI's and Google's pages don't say).
// - A cache-read price the page doesn't give is the plain input price.

import type { ModelRoute } from "./routes.ts";

export type TokenPrices = {
  /** Input neither read from nor written to the cache. */
  readonly input: number;
  /** Includes reasoning (thinking) tokens, which every provider bills as output. */
  readonly output: number;
  readonly cacheRead: number;
  /**
   * Input written to the cache. Equal to `input` where writing costs nothing extra (written tokens are still
   * billed as input, never free). Anthropic's is its 5-minute cache, OpenAI's its 30-minute one.
   */
  readonly cacheWrite: number;
};

export type ModelPrice = TokenPrices & {
  /** Higher rates for the whole call once its input passes this many tokens. */
  readonly longContext?: TokenPrices & { readonly aboveInputTokens: number };
  /** First and last day (UTC, inclusive) the price holds, where the page dates it. */
  readonly from?: string;
  readonly until?: string;
  /** The pricing page the figures were read from. */
  readonly source: string;
  /** The date they were read, YYYY-MM-DD. */
  readonly checked: string;
};

type PriceList = Readonly<Record<string, readonly ModelPrice[]>>;

const rates = (input: number, output: number, cacheRead: number, cacheWrite = input): TokenPrices => ({ input, output, cacheRead, cacheWrite });

const read = (source: string) => ({ source, checked: "2026-11-13" });
const anthropicPage = read("https://platform.claude.com/docs/en/about-claude/pricing");
const openAIPage = read("https://developers.openai.com/api/docs/pricing");
const openAIPageNov17 = { source: "https://developers.openai.com/api/docs/pricing", checked: "2026-11-17" };
const xAIPage = read("https://docs.x.ai/developers/models");
const deepSeekPage = read("https://api-docs.deepseek.com/quick_start/pricing");
const mistralPage = read("https://docs.mistral.ai/inference/pricing");
const groqPage = read("https://console.groq.com/docs/models");

const anthropic: PriceList = {
  "claude-fable-5-2": [{ ...rates(8, 40, 0.2, 10), ...anthropicPage }],
  "claude-opus-5-5": [{ ...rates(4, 20, 0.2, 5), ...anthropicPage }],
  "claude-sonnet-5-5": [{ ...rates(2, 10, 0.1, 2.5), ...anthropicPage }],
  "claude-haiku-5-5": [{ ...rates(0.1, 0.5, 0.01, 0.125), longContext: { aboveInputTokens: 100_000, ...rates(0.5, 2.5, 0.05, 0.625) }, ...anthropicPage }],
  "claude-fable-5-1": [{ ...rates(10, 50, 0.25, 12.5), ...anthropicPage }],
  "claude-fable-5": [{ ...rates(10, 50, 1, 12.5), ...anthropicPage }],
  "claude-opus-5": [{ ...rates(5, 25, 0.5, 6.25), ...anthropicPage }],
  "claude-opus-4-8": [{ ...rates(5, 25, 0.5, 6.25), ...anthropicPage }],
  "claude-opus-4-7": [{ ...rates(5, 25, 0.5, 6.25), ...anthropicPage }],
  "claude-opus-4-6": [{ ...rates(5, 25, 0.5, 6.25), ...anthropicPage }],
  "claude-sonnet-5": [{ ...rates(2, 10, 0.2, 2.5), ...anthropicPage }],
  "claude-sonnet-4-6": [{ ...rates(3, 15, 0.3, 3.75), ...anthropicPage }],
  "claude-haiku-4-5-20251001": [{ ...rates(1, 5, 0.1, 1.25), ...anthropicPage }],
};

// Above 272K input tokens OpenAI's newer models charge long-context rates.
const openAILong = (input: number, output: number, cacheRead: number, cacheWrite = input) => ({ aboveInputTokens: 272_000, ...rates(input, output, cacheRead, cacheWrite) });
const openai: PriceList = {
  "gpt-6.2-astra": [{ ...rates(8, 40, 0.4, 10), longContext: openAILong(16, 60, 0.8, 20), ...openAIPageNov17 }],
  "gpt-6.2-sol": [{ ...rates(2, 10, 0.1, 2.5), longContext: openAILong(4, 15, 0.2, 5), ...openAIPageNov17 }],
  "gpt-6-astra": [{ ...rates(10, 50, 1, 12.5), longContext: openAILong(20, 75, 2, 25), ...openAIPage }],
  "gpt-6.1-sol": [{ ...rates(2, 10, 0.1, 2.5), longContext: openAILong(4, 15, 0.2, 5), ...openAIPage }],
  "gpt-6.1-terra": [{ ...rates(1, 5, 0.05, 1.25), longContext: openAILong(2, 7.5, 0.1, 2.5), ...openAIPage }],
  "gpt-6-luna": [{ ...rates(0.1, 0.5, 0.01, 0.125), longContext: openAILong(0.2, 0.75, 0.02, 0.25), ...openAIPage }],
  "gpt-6-sol": [{ ...rates(2, 10, 0.2, 2.5), longContext: openAILong(4, 15, 0.4, 5), ...openAIPage }],
  // A promotional price; the page gives none for after it ends.
  "gpt-5.6-sol": [{ ...rates(4, 20, 0.4, 5), longContext: openAILong(8, 30, 0.8, 10), until: "2026-11-30", ...openAIPage }],
  "gpt-5.6-terra": [{ ...rates(2, 12, 0.2, 2.5), longContext: openAILong(4, 18, 0.4, 5), ...openAIPage }],
  "gpt-5.6-luna": [{ ...rates(0.2, 1.2, 0.02, 0.25), longContext: openAILong(0.4, 1.8, 0.04, 0.5), ...openAIPage }],
  "gpt-5.5": [{ ...rates(5, 30, 0.5), longContext: openAILong(10, 45, 1), ...openAIPage }],
  "gpt-5.4": [{ ...rates(2.5, 15, 0.25), longContext: openAILong(5, 22.5, 0.5), ...openAIPage }],
  "gpt-5.4-mini": [{ ...rates(0.75, 4.5, 0.075), ...openAIPage }],
  "gpt-5.4-nano": [{ ...rates(0.2, 1.25, 0.02), ...openAIPage }],
  "gpt-5.2": [{ ...rates(1.75, 14, 0.175), ...openAIPage }],
  "gpt-5.1": [{ ...rates(1.25, 10, 0.125), ...openAIPage }],
  "gpt-5": [{ ...rates(1.25, 10, 0.125), ...openAIPage }],
  "gpt-5-mini": [{ ...rates(0.25, 2, 0.025), ...openAIPage }],
  "gpt-5-nano": [{ ...rates(0.05, 0.4, 0.005), ...openAIPage }],
  "gpt-4.1": [{ ...rates(2, 8, 0.5), ...openAIPage }],
  "gpt-4.1-mini": [{ ...rates(0.4, 1.6, 0.1), ...openAIPage }],
  "gpt-4o": [{ ...rates(2.5, 10, 1.25), ...openAIPage }],
  "gpt-4o-mini": [{ ...rates(0.15, 0.6, 0.075), ...openAIPage }],
  o3: [{ ...rates(2, 8, 0.5), ...openAIPage }],
};

// From 200k prompt tokens xAI charges double on the whole call.
const xAILong = (input: number, output: number, cacheRead: number) => ({ aboveInputTokens: 199_999, ...rates(input, output, cacheRead) });
const xai: PriceList = {
  "grok-4.7": [{ ...rates(2, 6, 0.5), longContext: xAILong(4, 12, 1), ...xAIPage }],
  "grok-4.6": [{ ...rates(2, 6, 0.5), longContext: xAILong(4, 12, 1), ...xAIPage }],
  "grok-4.5": [{ ...rates(2, 6, 0.3), longContext: xAILong(4, 12, 0.6), ...xAIPage }],
  "grok-4.3": [{ ...rates(1.25, 2.5, 0.2), longContext: xAILong(2.5, 5, 0.4), ...xAIPage }],
  "grok-4.20-0309-reasoning": [{ ...rates(1.25, 2.5, 0.2), longContext: xAILong(2.5, 5, 0.4), ...xAIPage }],
  "grok-4.20-0309-non-reasoning": [{ ...rates(1.25, 2.5, 0.2), longContext: xAILong(2.5, 5, 0.4), ...xAIPage }],
};

const deepseek: PriceList = {
  "deepseek-v4-pro": [{ ...rates(1.32, 3.96, 0.044), ...deepSeekPage }],
  "deepseek-flash": [{ ...rates(0.3, 1.2, 0.006), ...deepSeekPage }],
};

const mistral: PriceList = {
  "mistral-large-4": [{ ...rates(0.7, 2.1, 0.07), ...mistralPage }],
  "mistral-small-2603": [{ ...rates(0.15, 0.6, 0.015), ...mistralPage }],
  "ministral-14b-2512": [{ ...rates(0.2, 0.2, 0.02), ...mistralPage }],
  "ministral-8b-2512": [{ ...rates(0.15, 0.15, 0.015), ...mistralPage }],
  "ministral-3b-2512": [{ ...rates(0.1, 0.1, 0.01), ...mistralPage }],
  "codestral-2508": [{ ...rates(0.3, 0.9, 0.03), ...mistralPage }],
  // Deprecated 2026-10-31, served until 2027-04-30; no cache-read price on the page.
  "mistral-medium-3-5": [{ ...rates(1.5, 7.5, 1.5), until: "2027-04-30", ...mistralPage }],
  "mistral-large-2512": [{ ...rates(0.5, 1.5, 0.5), until: "2027-04-30", ...mistralPage }],
};

const groq: PriceList = {
  "openai/gpt-oss-120b": [{ ...rates(0.15, 0.6, 0.075), ...groqPage }],
  // The page's table rounds to $0.037; its stated rule (half the input price) gives $0.0375.
  "openai/gpt-oss-20b": [{ ...rates(0.075, 0.3, 0.0375), ...groqPage }],
  "qwen/qwen3.8-27b": [{ ...rates(0.8, 4, 0.8), ...groqPage }],
};

export const modelPrices: Partial<Record<ModelRoute, PriceList>> = { anthropic, openai, xai, deepseek, mistral, groq };

/**
 * What one web search costs apart from its tokens, on the routes that bill it so (v1-step2.md ›
 * 2c's research): $10 per 1,000 on both. OpenRouter's reported cost already holds
 * its searches; a ChatGPT plan's are in the plan.
 */
export const searchPrices: Partial<Record<ModelRoute, { readonly usdPerSearch: number; readonly source: string; readonly checked: string }>> = {
  openai: { usdPerSearch: 0.01, source: "https://developers.openai.com/api/docs/pricing", checked: "2026-11-14" },
  anthropic: { usdPerSearch: 0.01, source: "https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool", checked: "2026-11-14" },
  // OpenRouter passes on the model's own search ($0.01 on its named tiers' makers) or Exa's ($0.007, plus $0.001 a
  // result past ten): reserved at the dearer reading, settled at what OpenRouter reports (step 2's review, models 1).
  openrouter: { usdPerSearch: 0.02, source: "https://openrouter.ai/docs/guides/features/server-tools/web-search", checked: "2026-11-14" },
};

// OpenRouter passes on each maker's price and takes 5.5% on the credits a person buys (step 2c's research, A.4).
const openRouterFee = 1.055;

/** A model's price on OpenRouter: what its maker charges, plus OpenRouter's fee on credits. */
export function onOpenRouter(maker: ModelPrice): ModelPrice {
  const scaled = (prices: TokenPrices): TokenPrices => ({ input: prices.input * openRouterFee, output: prices.output * openRouterFee, cacheRead: prices.cacheRead * openRouterFee, cacheWrite: prices.cacheWrite * openRouterFee });
  return { ...maker, ...scaled(maker), ...(maker.longContext ? { longContext: { ...maker.longContext, ...scaled(maker.longContext) } } : {}), source: `${maker.source} (passed on by OpenRouter, plus its 5.5% fee)` };
}

/**
 * OpenRouter's models that hubnx Agent names (its tiers, choices.ts), by their maker's own name for them: kept here,
 * beside the prices, so the cap can price them before OpenRouter reports what a call cost.
 */
const openRouterMakers: Readonly<Record<string, { readonly route: ModelRoute; readonly model: string }>> = {
  "anthropic/claude-fable-5.2": { route: "anthropic", model: "claude-fable-5-2" },
  "openai/gpt-6.2-sol": { route: "openai", model: "gpt-6.2-sol" },
  "deepseek/deepseek-v4.1-flash": { route: "deepseek", model: "deepseek-flash" },
};

/** The price that holds for this model on this route on this day, if any. */
export function priceOn(route: ModelRoute, model: string, day: string): ModelPrice | undefined {
  if (route === "openrouter") {
    const maker = Object.hasOwn(openRouterMakers, model) ? openRouterMakers[model] : undefined;
    const price = maker ? priceOn(maker.route, maker.model, day) : undefined;
    return price ? onOpenRouter(price) : undefined;
  }
  const list = modelPrices[route];
  // Own keys only: a model called "constructor" is unpriced, not a crash.
  if (!list || !Object.hasOwn(list, model)) return undefined;
  return list[model]?.find((price) => (price.from === undefined || price.from <= day) && (price.until === undefined || day <= price.until));
}
