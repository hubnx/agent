// What "Choose your AI" offers (docs/decisions/v1-step2.md › 2b), in one place: the AI a ChatGPT plan pays for, the
// companies whose key hubnx Agent takes (with where to get one and the model it starts on), and the model to run on
// this computer, chosen by its memory, with its size before the download starts (as Jan's fit badges and Msty's
// slider do: v1-step2.md › Notes on the plan). Each model named here is priced (prices.ts) or runs here for nothing.

import { execFileSync } from "node:child_process";
import type { ModelRoute } from "./routes.ts";

/** Which AI from the company (docs/decisions/v1-step2.md › 2d), in plain words. */
export type ModelTier = "best" | "balanced" | "lowest_cost";
export type TierChoice = { readonly tier: ModelTier; readonly model: string; readonly name: string };
export type KeyedChoice = { readonly route: ModelRoute; readonly company: string; readonly keyPage: string; readonly tiers: readonly TierChoice[] };

/** The ChatGPT plan's model when the account's own list can't be read (the docs' example). */
export const planModel = "gpt-6.1-sol";

const tier = (kind: ModelTier, model: string, name: string): TierChoice => ({ tier: kind, model, name });

// Each named model is priced in prices.ts, read from the company's own page; OpenRouter's at its maker's price plus
// its fee (prices.ts › onOpenRouter; the names checked in its catalog, 2026-11-17), so no
// call to OpenRouter is made to show them. A company that sells two distinct models, not three, offers two.
/** The two most people already have a key for, first; the rest under "More". */
export const keyedChoices: readonly KeyedChoice[] = [
  { route: "anthropic", company: "Anthropic (Claude)", keyPage: "https://console.anthropic.com/settings/keys", tiers: [tier("best", "claude-fable-5-2", "Claude Fable 5.2"), tier("balanced", "claude-sonnet-5-5", "Claude Sonnet 5.5"), tier("lowest_cost", "claude-haiku-5-5", "Claude Haiku 5.5")] },
  { route: "openai", company: "OpenAI", keyPage: "https://platform.openai.com/api-keys", tiers: [tier("best", "gpt-6.2-astra", "GPT-6.2 Astra"), tier("balanced", "gpt-6.2-sol", "GPT-6.2 Sol"), tier("lowest_cost", "gpt-6-luna", "GPT-6 Luna")] },
  { route: "openrouter", company: "OpenRouter (many AIs, one key)", keyPage: "https://openrouter.ai/keys", tiers: [tier("best", "anthropic/claude-fable-5.2", "Claude Fable 5.2"), tier("balanced", "openai/gpt-6.2-sol", "GPT-6.2 Sol"), tier("lowest_cost", "deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash")] },
  { route: "xai", company: "xAI (Grok)", keyPage: "https://console.x.ai", tiers: [tier("best", "grok-4.7", "Grok 4.7"), tier("lowest_cost", "grok-4.3", "Grok 4.3")] },
  { route: "mistral", company: "Mistral", keyPage: "https://console.mistral.ai/api-keys", tiers: [tier("best", "mistral-large-4", "Mistral Large 4"), tier("balanced", "mistral-small-2603", "Mistral Small"), tier("lowest_cost", "ministral-8b-2512", "Ministral 8B")] },
  { route: "deepseek", company: "DeepSeek", keyPage: "https://platform.deepseek.com/api_keys", tiers: [tier("best", "deepseek-v4-pro", "DeepSeek V4 Pro"), tier("lowest_cost", "deepseek-flash", "DeepSeek Flash")] },
  { route: "groq", company: "Groq", keyPage: "https://console.groq.com/keys", tiers: [tier("best", "qwen/qwen3.8-27b", "Qwen 3.8 (27B)"), tier("lowest_cost", "openai/gpt-oss-120b", "gpt-oss (120B)")] },
];

/** A key starts on Balanced (the person's money, under the cap), or the cheaper one where a company sells two. */
export function startingTier(choice: KeyedChoice): TierChoice {
  return choice.tiers.find((each) => each.tier === "balanced") ?? choice.tiers.find((each) => each.tier === "lowest_cost")!;
}

/** Schedules and background work start on the company's lowest-cost model (v1-step2.md › 2d, after Nod 0.8). */
export function lowestCostModel(route: ModelRoute): string | null {
  return keyedChoices.find((each) => each.route === route)?.tiers.find((each) => each.tier === "lowest_cost")?.model ?? null;
}

export type LocalModel = {
  /** Ollama's tag for this computer: Apple silicon pulls a tag's MLX build (Ollama 0.40), its own size. */
  readonly model: string;
  /** As the person reads it, in small text under the plain words: "Qwen 3.5 (9B)". */
  readonly name: string;
  /** "Light", "Balanced", "Strong": how much it can take on. */
  readonly fit: "light" | "balanced" | "strong";
  readonly downloadGb: number;
  /** The least memory it runs well in. */
  readonly needsMemoryGb: number;
  /** The context hubnx Agent sets for it (ollama.ts): Ollama's own default is 4K below 24 GB of video memory, too
   *  short for an agent's instructions and tools; Ollama's docs ask 64K for agents. */
  readonly contextTokens: number;
  /** Seconds a reply takes on a processor alone, from the app's own turn on a 16-core Intel Xeon W-3245 (2026-11-17/18):
   *  what "Slow on this computer" says before this computer has measured its own (local-speed.ts). */
  readonly cpuReplySeconds: number;
};

type Tier = Omit<LocalModel, "model" | "downloadGb"> & { readonly appleSilicon: { readonly model: string; readonly downloadGb: number }; readonly other: { readonly model: string; readonly downloadGb: number } };

// Chosen per memory tier on tool-call evidence, every one Apache-2.0 (docs/decisions/v1-step2.md › Review of 2b, 4):
// Artificial Analysis's τ² and τ-Banking runs, the vendors' BFCL-V4, the
// one independent agent test run through Ollama; the smallest also on the app's own turn here (2026-11-17,
// local/app-check/: Qwen 3.5's 4B and 9B set up a schedule from the person's own words; gpt-oss:20b asked in words
// instead of calling the tool, so 24 GB keeps the 9B). Qwen 2.5 is gone: its 3B is under a non-commercial license.
// The 8 GB tier gets 32K, as its memory can't hold more beside the system's own needs (the 9B at 64K took 8.8 GB).
const tiers: readonly Tier[] = [
  { name: "Qwen 3.5 (4B)", fit: "light", needsMemoryGb: 8, contextTokens: 32_768, cpuReplySeconds: 53, appleSilicon: { model: "qwen3.5:4b", downloadGb: 4.0 }, other: { model: "qwen3.5:4b", downloadGb: 3.3 } },
  { name: "Qwen 3.5 (9B)", fit: "balanced", needsMemoryGb: 16, contextTokens: 65_536, cpuReplySeconds: 86, appleSilicon: { model: "qwen3.5:9b", downloadGb: 7.6 }, other: { model: "qwen3.5:9b", downloadGb: 6.6 } },
  { name: "Qwen 3.8 (27B)", fit: "strong", needsMemoryGb: 32, contextTokens: 65_536, cpuReplySeconds: 241, appleSilicon: { model: "qwen3.8:27b", downloadGb: 18 }, other: { model: "qwen3.8:27b", downloadGb: 18 } },
  // Not run on that processor: the 27B's time by its size (a processor reads every weight for each word: 30 GB / 18 GB).
  { name: "Qwen 3.8 (27B, 8-bit)", fit: "strong", needsMemoryGb: 64, contextTokens: 65_536, cpuReplySeconds: 402, appleSilicon: { model: "qwen3.8:27b-mxfp8", downloadGb: 30 }, other: { model: "qwen3.8:27b-q8_0", downloadGb: 30 } },
];

const resolved = (tier: Tier, appleSilicon: boolean): LocalModel => {
  const { appleSilicon: apple, other, ...rest } = tier;
  return { ...rest, ...(appleSilicon ? apple : other) };
};

/**
 * This computer: an Apple-silicon Mac gets a tag's MLX build. The Intel copy run on an Apple chip (Rosetta) is still on
 * an Apple chip, and Ollama, native, uses its graphics: asked of macOS, not of this process (step 8's review, speed 6).
 */
export const isAppleSilicon = process.platform === "darwin" && (process.arch === "arm64" || appleChipUnderRosetta());

function appleChipUnderRosetta(): boolean {
  try {
    return execFileSync("/usr/sbin/sysctl", ["-in", "hw.optional.arm64"], { encoding: "utf8", timeout: 2_000 }).trim() === "1";
  } catch {
    return false;
  }
}

/** The strongest model this computer's memory runs well, or the lightest when even that's tight. */
export function localModelFor(memoryBytes: number, appleSilicon = isAppleSilicon): LocalModel {
  const memoryGb = memoryBytes / 1024 ** 3;
  return resolved([...tiers].reverse().find((each) => memoryGb >= each.needsMemoryGb * 0.95) ?? tiers[0]!, appleSilicon);
}

/** Every tier this computer's memory runs well, lightest first, for Settings' choice (v1-step2.md › 2d). */
export function localModelsFitting(memoryBytes: number, appleSilicon = isAppleSilicon): readonly LocalModel[] {
  const memoryGb = memoryBytes / 1024 ** 3;
  const fitting = tiers.filter((each) => memoryGb >= each.needsMemoryGb * 0.95).map((each) => resolved(each, appleSilicon));
  return fitting.length > 0 ? fitting : [resolved(tiers[0]!, appleSilicon)];
}

/**
 * The model the first run starts on: the quickest good tier, never a long download before the first reply (v1-step2.md ›
 * Review of 2b, 4): the light one on 8 GB, the balanced one everywhere above. A stronger tier that fits is
 * offered later, downloaded while this one works (`localModelFor`).
 */
export function firstLocalModel(memoryBytes: number, appleSilicon = isAppleSilicon): LocalModel {
  const best = localModelFor(memoryBytes, appleSilicon);
  const balanced = tiers.find((tier) => tier.fit === "balanced")!;
  return best.needsMemoryGb > balanced.needsMemoryGb ? resolved(balanced, appleSilicon) : best;
}

/** The context to set for a model: its tier's, or 32K for one hubnx Agent doesn't offer (the headless command's). */
export function contextTokensFor(model: string): number {
  const bare = model.replace(/:latest$/, "");
  return tiers.find((tier) => tier.appleSilicon.model === bare || tier.other.model === bare)?.contextTokens ?? 32_768;
}

/** Minutes a download takes at about 50 Mbit/s, said as an honest estimate, never a promise. */
export function downloadMinutes(gigabytes: number): number {
  const bytesPerSecond = (50 * 1_000_000) / 8;
  return Math.max(1, Math.round((gigabytes * 1024 ** 3) / bytesPerSecond / 60));
}
