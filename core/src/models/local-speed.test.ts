// The free AI's speed on this computer (v1-step8.md › 3): measured per reply with where the model sat, kept per model,
// slow only as measured (or, before any reply, on a computer known to have no graphics chip the AI can use), and the
// stronger AI offered only where it will be quick too. The tests named "speed N" are step 8's fresh review's findings.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { localModelsFitting } from "./choices.ts";
import { knownWithoutGraphicsChip, measured, noteLocalSpeed, readLocalSpeeds, slowReplySeconds, strongerQuickHere, withLocalSpeed, type LocalSpeeds, type Place, type SpeedSample } from "./local-speed.ts";
import { ollamaPlace } from "./ollama.ts";
import type { ModelEvent, ModelProvider, ModelRequest } from "./types.ts";

const usage = (outputTokens: number) => ({ inputTokens: 1_000, outputTokens, cachedInputTokens: 0, cacheWriteInputTokens: null, reportedCostUsd: null });
const request = (model: string, tools: readonly unknown[] = [{ name: "set_schedule" }]): ModelRequest => ({ model, system: "", messages: [], tools, maxOutputTokens: 1_000 }) as unknown as ModelRequest;

const folders: string[] = [];
const freshFolder = async () => {
  const folder = await mkdtemp(join(tmpdir(), "surehand-speed-"));
  folders.push(folder);
  return folder;
};
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

// Not an Apple chip, 32 GB: the light 4B, the balanced 9B and the strong 27B fit; and the same on an Apple chip.
const fitting = localModelsFitting(32 * 1024 ** 3, false);
const [light, balanced, strong] = [fitting.find((tier) => tier.fit === "light")!, fitting.find((tier) => tier.fit === "balanced")!, fitting.find((tier) => tier.fit === "strong")!];
const appleFitting = localModelsFitting(32 * 1024 ** 3, true);
const [appleBalanced, appleStrong] = [appleFitting.find((tier) => tier.fit === "balanced")!, appleFitting.find((tier) => tier.fit === "strong")!];
const ran = (seconds: number[], place: Place | null, tokensPerSecond: number | null = 5): { samples: SpeedSample[] } => ({ samples: seconds.map((each) => ({ seconds: each, tokensPerSecond, place })) });
const pc = (inUse: string | null) => ({ inUse, withoutGraphicsChip: false, appleSilicon: false });
const intelMac = (inUse: string | null) => ({ inUse, withoutGraphicsChip: true, appleSilicon: false });
const appleMac = (inUse: string | null) => ({ inUse, withoutGraphicsChip: false, appleSilicon: true });

describe("measuring each reply", () => {
  it("times a reply's whole call and its words a second, kept before the turn hears it's done", async () => {
    let clock = 0;
    const order: string[] = [];
    const inner: ModelProvider = {
      displayName: "Ollama",
      async *stream() {
        clock += 2_000;
        yield { type: "text", delta: "Hi" } satisfies ModelEvent;
        clock += 8_000;
        yield { type: "done", stopReason: "finished", usage: usage(50) } satisfies ModelEvent;
      },
    };
    const kept: [string, number, number | null][] = [];
    const provider = withLocalSpeed(
      inner,
      async (model, seconds, tokensPerSecond) => {
        kept.push([model, seconds, tokensPerSecond]);
        order.push("kept");
      },
      () => clock,
    );
    for await (const event of provider.stream(request("qwen3.5:9b"))) order.push(event.type);
    expect(kept).toEqual([["qwen3.5:9b", 10, 5]]);
    expect(order).toEqual(["text", "kept", "done"]);
  });

  it("speed 11: a call without tools (compaction, the handover) isn't a reply anyone waits on, so it isn't kept", async () => {
    const inner: ModelProvider = {
      displayName: "Ollama",
      async *stream() {
        yield { type: "done", stopReason: "finished", usage: usage(4_000) } satisfies ModelEvent;
      },
    };
    const kept: string[] = [];
    for await (const _ of withLocalSpeed(inner, async (model) => void kept.push(model)).stream(request("qwen3.5:9b", []))) void _;
    expect(kept).toEqual([]);
  });

  it("speed 10: asks Ollama where hubnx Agent's own copy sits, never the person's copy of the same model", async () => {
    const ps = (models: object[]): typeof fetch => (async () => new Response(JSON.stringify({ models }), { status: 200 })) as typeof fetch;
    const copy = "surehand-qwen3.5-9b-64k:latest";
    expect(await ollamaPlace("qwen3.5:9b", { fetch: ps([{ name: copy, size: 100, size_vram: 100 }]) })).toBe("graphics_chip");
    expect(await ollamaPlace("qwen3.5:9b", { fetch: ps([{ name: copy, size: 100, size_vram: 60 }]) })).toBe("partly");
    expect(await ollamaPlace("qwen3.5:9b", { fetch: ps([{ name: copy, size: 100, size_vram: 0 }]) })).toBe("processor");
    expect(await ollamaPlace("qwen3.5:9b", { fetch: ps([{ name: "qwen3.5:9b", size: 100, size_vram: 100 }, { name: copy, size: 100, size_vram: 0 }]) })).toBe("processor");
    expect(await ollamaPlace("qwen3.5:9b", { fetch: ps([{ name: "qwen3.5:9b", size: 100, size_vram: 100 }]) })).toBeNull();
    expect(await ollamaPlace("qwen3.5:9b", { fetch: (async () => Promise.reject(new Error("ECONNREFUSED"))) as typeof fetch })).toBeNull();
  });
});

describe("what's kept", () => {
  it("keeps each model's last five replies, each with where it sat", async () => {
    const folder = await freshFolder();
    for (const seconds of [90, 80, 70, 60, 50, 40]) await noteLocalSpeed(folder, "qwen3.5:9b", { seconds, tokensPerSecond: 3, place: "processor" });
    expect((await readLocalSpeeds(folder))["qwen3.5:9b"]!.samples.map((sample) => sample.seconds)).toEqual([80, 70, 60, 50, 40]);
  });

  it("speed 5: replies ending together are all kept, the file whole, nothing left beside it", async () => {
    const folder = await freshFolder();
    await Promise.all(Array.from({ length: 8 }, (_, index) => noteLocalSpeed(folder, index % 2 === 0 ? "qwen3.5:9b" : "qwen3.5:4b", { seconds: index + 1, tokensPerSecond: 12, place: "graphics_chip" })));
    const speeds = await readLocalSpeeds(folder);
    expect(speeds["qwen3.5:9b"]!.samples).toHaveLength(4);
    expect(speeds["qwen3.5:4b"]!.samples).toHaveLength(4);
    expect(JSON.parse(await readFile(join(folder, "local-speed.json"), "utf8"))).toBeTypeOf("object");
    expect((await readdir(folder)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("reads a damaged file as nothing measured, and leaves out what isn't a measure", async () => {
    const folder = await freshFolder();
    await writeFile(join(folder, "local-speed.json"), "{not json");
    expect(await readLocalSpeeds(folder)).toEqual({});
    await writeFile(join(folder, "local-speed.json"), JSON.stringify({ a: { samples: [{ seconds: "fast", place: null }, { seconds: 12, tokensPerSecond: null, place: "elsewhere" }, { seconds: 12, tokensPerSecond: null, place: null }] }, b: "nonsense" }));
    expect(await readLocalSpeeds(folder)).toEqual({ a: { samples: [{ seconds: 12, tokensPerSecond: null, place: null }] } });
  });
});

describe("slow on this computer, only as measured", () => {
  it("a tier measured on the processor is slow, at the median of its replies", () => {
    expect(slowReplySeconds(balanced, fitting, { [balanced.model]: ran([200, 90, 80, 85, 120], "processor") }, pc(balanced.model))).toBe(90);
  });

  it("on a graphics chip, slow only under 10 words a second: slowness is the point, not the chip", () => {
    expect(slowReplySeconds(balanced, fitting, { [balanced.model]: ran([28, 29, 30], "graphics_chip", 40) }, pc(balanced.model))).toBeNull();
    expect(slowReplySeconds(balanced, fitting, { [balanced.model]: ran([60, 70, 65], "graphics_chip", 6) }, pc(balanced.model))).toBe(65);
  });

  it("speed 4: a reply under 20 seconds is never called slow, wherever it ran", () => {
    expect(slowReplySeconds(light, fitting, { [light.model]: ran([6, 5, 7], "processor") }, pc(light.model))).toBeNull();
    expect(slowReplySeconds(balanced, fitting, { [balanced.model]: ran([3, 4, 3], "graphics_chip", 8) }, pc(balanced.model))).toBeNull();
  });

  it("speed 3a: a model partly on the graphics chip is as slow as the processor, and so are the tiers above it", () => {
    const speeds: LocalSpeeds = { [balanced.model]: ran([120], "partly", 6) };
    expect(slowReplySeconds(balanced, fitting, speeds, pc(balanced.model))).toBe(120);
    expect(slowReplySeconds(strong, fitting, speeds, pc(balanced.model))).toBeCloseTo(241 * (120 / 86));
  });

  it("speed 3b, 3c: an untried tier is judged from the tier in use, never an older run of another", () => {
    // The 27B tried once on the processor; the 9B in use quick on the chip: the lighter 4B isn't called slow.
    const speeds: LocalSpeeds = { [strong.model]: ran([400], "processor"), [balanced.model]: ran([6, 7, 6], "graphics_chip", 40) };
    expect(slowReplySeconds(light, fitting, speeds, pc(balanced.model))).toBeNull();
    // In use on the processor at 129 s, where the Xeon's took 86: the 27B scaled the same, about 361 s.
    expect(slowReplySeconds(strong, fitting, { [balanced.model]: ran([129], "processor") }, pc(balanced.model))).toBeCloseTo(241 * 1.5);
  });

  it("speed 3d: where a model sat last decides which of its replies count, never a mix", () => {
    const speeds: LocalSpeeds = { [balanced.model]: { samples: [...ran([8, 8, 9, 8], "graphics_chip", 40).samples, ...ran([95], "processor").samples] } };
    expect(measured(speeds, balanced.model, false)).toMatchObject({ place: "processor", replySeconds: 95, replies: 1 });
    expect(slowReplySeconds(balanced, fitting, speeds, pc(balanced.model))).toBe(95);
  });

  it("speed 3e: on an Intel Mac, a reply whose place Ollama didn't say ran on the processor", () => {
    expect(slowReplySeconds(balanced, fitting, { [balanced.model]: ran([70, 75, 80], null, 12) }, intelMac(balanced.model))).toBe(75);
  });

  it("before any reply, an Intel Mac's tiers take the processor measurement; elsewhere nothing is said", () => {
    expect(slowReplySeconds(balanced, fitting, {}, intelMac(null))).toBe(86);
    expect(slowReplySeconds(strong, fitting, {}, intelMac(null))).toBe(241);
    expect(slowReplySeconds(balanced, fitting, {}, pc(null))).toBeNull();
  });

  it("speed 1c: on an Apple chip, an untried bigger tier is called slow when its size would bring it under 10 words a second", () => {
    const speeds: LocalSpeeds = { [appleBalanced.model]: ran([30, 32, 31], "graphics_chip", 12) };
    const sizes = appleStrong.downloadGb / appleBalanced.downloadGb;
    expect(slowReplySeconds(appleStrong, appleFitting, speeds, appleMac(appleBalanced.model))).toBeCloseTo(31 * sizes);
    // Off an Apple chip the bigger tier may not fit the graphics chip's own memory: nothing until it's run.
    expect(slowReplySeconds(strong, fitting, { [balanced.model]: ran([30, 32, 31], "graphics_chip", 12) }, pc(balanced.model))).toBeNull();
  });
});

describe("the stronger AI, offered only where it will be quick too", () => {
  const quick = (seconds: number[], place: Place, tokensPerSecond: number) => ({ [appleBalanced.model]: ran(seconds, place, tokensPerSecond) });

  it("speed 1: on an Apple chip, the one in use wholly on it over three replies, and quick enough at the stronger one's size", () => {
    expect(strongerQuickHere(quick([5, 5, 5], "graphics_chip", 60), appleBalanced, appleStrong, true)).toBe(true);
    // 12 words a second on the 9B is about 5 on the 27B: slow there, so not offered.
    expect(strongerQuickHere(quick([5, 5, 5], "graphics_chip", 12), appleBalanced, appleStrong, true)).toBe(false);
  });

  it("speed 1: never off an Apple chip, where the stronger one may not fit the graphics chip's memory", () => {
    expect(strongerQuickHere({ [balanced.model]: ran([5, 5, 5], "graphics_chip", 60) }, balanced, strong, false)).toBe(false);
  });

  it("speed 1, 7: never partly on the chip, on the processor, or before three replies (the first carries the loading)", () => {
    expect(strongerQuickHere(quick([5, 5, 5], "partly", 60), appleBalanced, appleStrong, true)).toBe(false);
    expect(strongerQuickHere(quick([5, 5, 5], "processor", 60), appleBalanced, appleStrong, true)).toBe(false);
    expect(strongerQuickHere(quick([5, 5], "graphics_chip", 60), appleBalanced, appleStrong, true)).toBe(false);
    expect(strongerQuickHere({}, appleBalanced, appleStrong, true)).toBe(false);
  });

  it("knows only a Mac without an Apple chip has no graphics chip the AI can use", () => {
    expect(knownWithoutGraphicsChip("darwin", false)).toBe(true);
    expect(knownWithoutGraphicsChip("darwin", true)).toBe(false);
    expect(knownWithoutGraphicsChip("win32", false)).toBe(false);
    expect(knownWithoutGraphicsChip("linux", false)).toBe(false);
  });
});
