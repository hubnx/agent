import { describe, expect, it } from "vitest";
import { credentialNeeded, modelRoutes, providerFor, routePayer, staysOnThisComputer } from "./routes.ts";

describe("routes", () => {
  it("says what each route needs and who pays", () => {
    expect([credentialNeeded("chatgpt"), routePayer("chatgpt")]).toEqual(["chatgpt_sign_in", "plan"]);
    expect([credentialNeeded("openai"), routePayer("openai")]).toEqual(["api_key", "per_call"]);
    expect([credentialNeeded("ollama"), routePayer("ollama")]).toEqual(["none", "this_computer"]);
  });

  it("never says what the AI reads stays here when it's one of Ollama's cloud models (step 5's review, E13)", () => {
    expect(staysOnThisComputer("ollama", "qwen3.5:4b")).toBe(true);
    expect(staysOnThisComputer("ollama", "kimi-k2:1t-cloud")).toBe(false);
    expect(staysOnThisComputer("ollama", "glm-4.6:cloud")).toBe(false);
    expect(staysOnThisComputer("openai", "gpt-5")).toBe(false);
  });

  it("refuses to build a provider without the credential its route needs", () => {
    expect(() => providerFor("anthropic", { kind: "none" })).toThrow("needs a key");
    expect(() => providerFor("chatgpt", { kind: "api_key", apiKey: "sk-x" })).toThrow("needs a ChatGPT sign-in");
  });

  it("builds a provider for every route given its credential", () => {
    for (const route of modelRoutes) {
      const needed = credentialNeeded(route);
      const credential =
        needed === "api_key" ? { kind: needed, apiKey: "sk-x" } : needed === "chatgpt_sign_in" ? { kind: needed, session: { accessToken: async () => "t" } } : { kind: needed };
      expect(providerFor(route, credential).displayName, route).not.toBe("");
    }
  });
});
