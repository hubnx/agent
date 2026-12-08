// What a slow local tier says (v1-step8.md › 3): its time said roughly, and "Slower still" for a tier above a slow one.
import { describe, expect, it } from "vitest";
import type { TierOffer } from "./protocol.ts";
import { aboutAReply, tierCost, tierName, tierSpeed } from "./words.ts";

const local = (model: string, slowReplySeconds: number | null): TierOffer => ({ model, name: model, offer: { kind: "local", fit: "balanced", downloadGb: 6.6, downloaded: true, slowReplySeconds } });

describe("a slow local tier's words", () => {
  it("says a reply's time roughly, from seconds to minutes", () => {
    expect(aboutAReply(28)).toBe("about 30 seconds a reply");
    expect(aboutAReply(53)).toBe("about a minute a reply");
    expect(aboutAReply(86)).toBe("about 1½ minutes a reply");
    expect(aboutAReply(120)).toBe("about 2 minutes a reply");
    expect(aboutAReply(150)).toBe("about 2½ minutes a reply");
    expect(aboutAReply(241)).toBe("about 4 minutes a reply");
  });

  it("calls the slow tier in use slow, the stronger ones slower still, a lighter one slow, and one that isn't nothing", () => {
    const tiers = [local("light", 53), local("balanced", 86), local("strong", 241)];
    expect(tierSpeed(tiers[0]!, tiers, "balanced")).toBe("Slow on this computer: about a minute a reply");
    expect(tierSpeed(tiers[1]!, tiers, "balanced")).toBe("Slow on this computer: about 1½ minutes a reply");
    expect(tierSpeed(tiers[2]!, tiers, "balanced")).toBe("Slower still: about 4 minutes a reply");
    // The one in use quick on its graphics chip: a slower tier above it is just slow, and a quick one says nothing.
    const quick = [local("balanced", null), local("strong", 241)];
    expect(tierSpeed(quick[0]!, quick, "balanced")).toBeNull();
    expect(tierSpeed(quick[1]!, quick, "balanced")).toBe("Slow on this computer: about 4 minutes a reply");
  });
});

describe("an AI from LM Studio, as the chooser and Settings say it (roadmap › Now and next 6)", () => {
  const lmStudio = (loaded: boolean, slowReplySeconds: number | null): TierOffer => ({ model: "qwen/qwen3-8b", name: "Qwen3 8B", offer: { kind: "lm_studio", loaded, toolUse: true, slowReplySeconds } });
  it("is named as LM Studio names it, with whether it's loaded under it", () => {
    expect(tierName(lmStudio(true, null))).toBe("Qwen3 8B");
    expect(tierCost(lmStudio(true, null))).toBe("Loaded in LM Studio");
    expect(tierCost(lmStudio(false, null))).toBe("LM Studio loads it when you start");
  });
  it("is called slow only as measured", () => {
    expect(tierSpeed(lmStudio(true, null), [lmStudio(true, null)], "")).toBeNull();
    expect(tierSpeed(lmStudio(true, 42), [lmStudio(true, 42)], "")).toBe("Slow on this computer: about 40 seconds a reply");
  });
});
