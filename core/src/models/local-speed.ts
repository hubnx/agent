// How fast the free AI answers on this computer (v1-step8.md › 3): each local reply measured with where the model sat,
// the last five kept per model in the data folder, and from them whether a tier is slow here, about how long a reply
// takes, and whether a stronger AI may be offered unasked. Measured, never guessed from a chip's name: before any
// reply, only a computer known to have no graphics chip the AI can use (an Intel Mac) is called slow, from the
// processor measurement each tier carries (choices.ts › cpuReplySeconds). Step 8's fresh review (speed 1–11) shaped
// what counts and what's offered.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalModel } from "./choices.ts";
import { writeWhole } from "../storage/index.ts";
import type { ModelProvider } from "./types.ts";

/**
 * Where the model sat when Ollama was asked after the call: wholly in a graphics chip's memory, partly (the rest on the
 * processor: about as slow), on the processor, or not said (unloaded already, Ollama not answering).
 */
export type Place = "graphics_chip" | "partly" | "processor";
/** One reply: its whole time, its output's words a second over that whole time, and where the model sat. */
export type SpeedSample = { readonly seconds: number; readonly tokensPerSecond: number | null; readonly place: Place | null };
export type ModelSpeed = { readonly samples: readonly SpeedSample[] };
export type LocalSpeeds = Readonly<Record<string, ModelSpeed>>;

/** Calls kept per model: enough for a median that one slow start (the model loading) doesn't move. */
const kept = 5;
/** Quick enough not to be called slow, and to be offered a stronger AI unasked (decided 2026-11-18). */
export const quickTokensPerSecond = 10;
/** A reply this quick isn't slow to anyone, whatever its words a second (speed 4: "slow" of a 6-second reply). */
export const slowFromSeconds = 20;
/** Replies before the stronger AI may be offered: the first one carries the model's loading (speed 7). */
const offerAfterReplies = 3;

/**
 * The local route's provider, timing each reply in a conversation or a schedule's run: a call that gives the AI tools.
 * Compaction and the handover give none, and aren't a reply anyone waits on (speed 11). The words a second are over the
 * call's whole time, reading the conversation included: on a graphics chip that reading is quick and the figure is the
 * model's speed; on a processor it's slow and the figure lower, so the measure errs towards calling it slow, never
 * towards offering more. Kept before the turn hears it's done, so the offer under that reply reads it.
 */
export function withLocalSpeed(inner: ModelProvider, onMeasured: (model: string, seconds: number, tokensPerSecond: number | null) => Promise<void>, now: () => number = () => performance.now()): ModelProvider {
  return {
    ...inner,
    async *stream(request) {
      const started = now();
      for await (const event of inner.stream(request)) {
        if (event.type === "done" && request.tools.length > 0) {
          const seconds = (now() - started) / 1000;
          await onMeasured(request.model, seconds, seconds > 0 && event.usage.outputTokens > 0 ? event.usage.outputTokens / seconds : null);
        }
        yield event;
      }
    },
  };
}

const fileOf = (dataFolder: string) => join(dataFolder, "local-speed.json");
const places: readonly (Place | null)[] = ["graphics_chip", "partly", "processor", null];

const isSample = (value: unknown): value is SpeedSample => {
  const sample = value as SpeedSample;
  return typeof sample === "object" && sample !== null && Number.isFinite(sample.seconds) && sample.seconds >= 0 && (sample.tokensPerSecond === null || Number.isFinite(sample.tokensPerSecond)) && places.includes(sample.place);
};

/** What was measured here, read back checked: a damaged file reads as nothing measured yet. */
export async function readLocalSpeeds(dataFolder: string): Promise<LocalSpeeds> {
  let saved: unknown;
  try {
    saved = JSON.parse(await readFile(fileOf(dataFolder), "utf8"));
  } catch {
    return {};
  }
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return {};
  const speeds: Record<string, ModelSpeed> = {};
  for (const [model, value] of Object.entries(saved)) {
    const speed = value as ModelSpeed;
    if (typeof speed !== "object" || speed === null || !Array.isArray(speed.samples)) continue;
    const samples = speed.samples.filter(isSample).slice(-kept);
    if (samples.length > 0) speeds[model] = { samples };
  }
  return speeds;
}

const noting = new Map<string, Promise<void>>();

/**
 * One reply's measure added, the last five kept. Read, added and written one at a time in this process: a
 * conversation's reply and a schedule's ending together had written over each other (speed 5).
 */
export function noteLocalSpeed(dataFolder: string, model: string, sample: SpeedSample): Promise<void> {
  const note = (noting.get(dataFolder) ?? Promise.resolve()).then(async () => {
    const speeds = await readLocalSpeeds(dataFolder);
    const next: LocalSpeeds = { ...speeds, [model]: { samples: [...(speeds[model]?.samples ?? []), sample].slice(-kept) } };
    await writeWhole(fileOf(dataFolder), `${JSON.stringify(next)}\n`);
  });
  noting.set(dataFolder, note.catch(() => undefined));
  return note;
}

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export type Measured = { readonly replySeconds: number; readonly tokensPerSecond: number | null; readonly place: Place | null; readonly replies: number };

/**
 * A model's speed here: where it sat last, and the medians of its replies that sat there (four on the graphics chip
 * then one on the processor reads as the processor's, never a mix: speed 3d). On a computer known to have no graphics
 * chip the AI can use, a reply whose place wasn't said was on the processor (speed 3e). Null when it hasn't run here.
 */
export function measured(speeds: LocalSpeeds, model: string, withoutGraphicsChip: boolean): Measured | null {
  const samples = speeds[model]?.samples ?? [];
  if (samples.length === 0) return null;
  const placeOf = (sample: SpeedSample): Place | null => sample.place ?? (withoutGraphicsChip ? "processor" : null);
  const place = placeOf(samples.at(-1)!);
  const there = samples.filter((sample) => placeOf(sample) === place);
  return { replySeconds: median(there.map((sample) => sample.seconds))!, tokensPerSecond: median(there.flatMap((sample) => (sample.tokensPerSecond === null ? [] : [sample.tokensPerSecond]))), place, replies: there.length };
}

/** Slow: a reply of 20 seconds or more, on the processor (wholly or partly) or under 10 words a second. */
const isSlow = (run: Measured) => run.replySeconds >= slowFromSeconds && (run.place === "processor" || run.place === "partly" || (run.tokensPerSecond !== null && run.tokensPerSecond < quickTokensPerSecond));

/**
 * About how long a reply from this tier takes here, when it's slow; null when it isn't, or when nothing measured says
 * (decided 2026-11-18: never a speed not measured). A tier not yet run here is judged from the tier in use only, never
 * an older run of another (speed 3b, 3c):
 * - in use on the processor (wholly or partly), or slow: its time scaled by the tiers' processor times (this computer's
 *   9B took 129 s where the Xeon's took 86: every tier about 1.5 times the Xeon's);
 * - in use quickly, wholly on an Apple chip, whose memory the bigger tier shares: its words a second scaled by the
 *   tiers' sizes, slow when that falls under 10 (speed 1c). Off Apple chips a bigger tier may not fit the graphics
 *   chip's own memory, which Ollama doesn't say: nothing until it's run;
 * - nothing in use measured: an Intel Mac's tiers take the processor times; elsewhere nothing is said.
 */
export function slowReplySeconds(tier: LocalModel, tiers: readonly LocalModel[], speeds: LocalSpeeds, computer: { readonly inUse: string | null; readonly withoutGraphicsChip: boolean; readonly appleSilicon: boolean }): number | null {
  const own = measured(speeds, tier.model, computer.withoutGraphicsChip);
  if (own) return isSlow(own) ? own.replySeconds : null;
  const usedTier = tiers.find((each) => each.model === computer.inUse);
  const used = usedTier ? measured(speeds, usedTier.model, computer.withoutGraphicsChip) : null;
  const atLeast = (seconds: number) => (seconds >= slowFromSeconds ? seconds : null);
  if (!usedTier || !used) return computer.withoutGraphicsChip ? atLeast(tier.cpuReplySeconds) : null;
  if (used.place === "processor" || used.place === "partly" || isSlow(used)) return atLeast(tier.cpuReplySeconds * (used.replySeconds / usedTier.cpuReplySeconds));
  if (computer.appleSilicon && used.place === "graphics_chip" && used.tokensPerSecond !== null) {
    const sizes = tier.downloadGb / usedTier.downloadGb;
    return used.tokensPerSecond / sizes < quickTokensPerSecond ? atLeast(used.replySeconds * sizes) : null;
  }
  return null;
}

/**
 * About how long a reply from an AI whose runner doesn't say where it sits takes here (LM Studio's), when it's slow:
 * from its own replies only, slow at 20 seconds or more under 10 words a second (roadmap › Now and next 6). Null when
 * it isn't slow, or hasn't run here: nothing is said from another AI's speed.
 */
export function slowReplySecondsUnplaced(speeds: LocalSpeeds, model: string): number | null {
  const own = measured(speeds, model, false);
  return own && isSlow(own) ? own.replySeconds : null;
}

/**
 * The stronger AI is offered unasked only where it will answer quickly too (speed 1): on an Apple chip, whose memory
 * the graphics chip shares, so a model that fits the memory fits the chip; the one in use wholly there, over three
 * replies or more; and its words a second, scaled down by the stronger one's size, still 10 or more.
 */
export function strongerQuickHere(speeds: LocalSpeeds, inUse: LocalModel, stronger: LocalModel, appleSilicon: boolean): boolean {
  const run = measured(speeds, inUse.model, false);
  if (!appleSilicon || !run || run.place !== "graphics_chip" || run.replies < offerAfterReplies || run.tokensPerSecond === null) return false;
  return run.tokensPerSecond * (inUse.downloadGb / stronger.downloadGb) >= quickTokensPerSecond;
}

/** A Mac without an Apple chip: Ollama uses no graphics chip there, so the AI runs on the processor. */
export function knownWithoutGraphicsChip(platform: NodeJS.Platform, appleSilicon: boolean): boolean {
  return platform === "darwin" && !appleSilicon;
}
