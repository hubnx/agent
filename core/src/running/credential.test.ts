// The model's credential from where it's kept: a key, a kept ChatGPT sign-in, or what's missing.
import { describe, expect, it } from "vitest";
import type { ChatGPTCredential } from "../models/index.ts";
import type { SecretStore } from "../safety/index.ts";
import { credentialFrom } from "./credential.ts";
import { defaultSettings, secretNames } from "./settings.ts";

const store = (kept: Record<string, string> = {}): SecretStore & { kept: Record<string, string> } => ({
  kept,
  get: async (name) => kept[name] ?? null,
  set: async (name, value) => void (kept[name] = value),
  delete: async (name) => void delete kept[name],
});
const signIn: ChatGPTCredential = { clientId: "oaiapp_1", hostId: "urn:uuid:1", subject: "user-1", email: null, accessToken: "access", refreshToken: "refresh", idToken: "id", expiresAt: Date.now() + 3_600_000, scopes: ["openid"] };

describe("the model's credential", () => {
  it("is a kept key, or the key said missing", async () => {
    const settings = { ...defaultSettings(), route: "openai" as const };
    expect(await credentialFrom(settings, store({ [secretNames.modelKey("openai")]: "sk-proj-1" }))).toEqual({ kind: "api_key", apiKey: "sk-proj-1" });
    expect(await credentialFrom(settings, store())).toEqual({ missing: "api_key" });
  });

  it("is a kept ChatGPT sign-in, whose token it hands out; an unreadable one is no sign-in", async () => {
    const settings = { ...defaultSettings(), route: "chatgpt" as const };
    const credential = await credentialFrom(settings, store({ [secretNames.chatgptSignIn]: JSON.stringify(signIn) }));
    if (!("kind" in credential) || credential.kind !== "chatgpt_sign_in") throw new Error("expected the kept sign-in");
    expect(await credential.session.accessToken()).toBe("access");
    expect(await credentialFrom(settings, store({ [secretNames.chatgptSignIn]: "{not json" }))).toEqual({ missing: "chatgpt_sign_in" });
    expect(await credentialFrom(settings, store())).toEqual({ missing: "chatgpt_sign_in" });
  });

  it("needs nothing for an AI on this computer", async () => {
    expect(await credentialFrom({ ...defaultSettings(), route: "ollama" }, store())).toEqual({ kind: "none" });
  });
});
