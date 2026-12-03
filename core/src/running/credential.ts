// The model's credential, from where keys are kept (the keychain for the command; the app's own key store), or what's
// missing, for the command and the app to say in their own words. A ChatGPT sign-in is kept the same way, as one
// record, and refreshed through it.

import { chatGPTSession, credentialNeeded, newHostId, signInWithChatGPT, type ChatGPTCredential, type RouteCredential } from "../models/index.ts";
import type { SecretStore } from "../safety/index.ts";
import { secretNames, type Settings } from "./settings.ts";

export type CredentialMissing = { readonly missing: "api_key" | "chatgpt_sign_in" };

export async function credentialFrom(settings: Settings, secrets: SecretStore): Promise<RouteCredential | CredentialMissing> {
  const needed = credentialNeeded(settings.route);
  if (needed === "none") return { kind: "none" };
  if (needed === "chatgpt_sign_in") {
    const kept = await keptSignIn(secrets);
    if (!kept) return { missing: "chatgpt_sign_in" };
    // Each refresh is kept at once: a refresh token is good for one use.
    const session = chatGPTSession(kept, { save: (credential) => secrets.set(secretNames.chatgptSignIn, JSON.stringify(credential)) });
    return { kind: "chatgpt_sign_in", session };
  }
  const key = await secrets.get(secretNames.modelKey(settings.route));
  return key ? { kind: "api_key", apiKey: key } : { missing: "api_key" };
}

/**
 * Signs in with ChatGPT in the person's browser and keeps the sign-in. This computer's id and the id OpenAI issued at
 * the first sign-in are reused (OpenAI registers the app once per person). `issuer` is for a stand-in in tests.
 */
export async function signInToChatGPT(secrets: SecretStore, options: { readonly openBrowser: (url: string) => Promise<void>; readonly issuer?: string; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<ChatGPTCredential> {
  const before = await keptSignIn(secrets);
  const credential = await signInWithChatGPT({
    hostId: before?.hostId ?? newHostId(),
    appName: "hubnx Agent",
    ...(before ? { clientId: before.clientId } : {}),
    openBrowser: options.openBrowser,
    ...(options.issuer ? { issuer: options.issuer } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  await secrets.set(secretNames.chatgptSignIn, JSON.stringify(credential));
  return credential;
}

async function keptSignIn(secrets: SecretStore): Promise<ChatGPTCredential | null> {
  const kept = await secrets.get(secretNames.chatgptSignIn);
  if (!kept) return null;
  try {
    return JSON.parse(kept) as ChatGPTCredential;
  } catch {
    // An unreadable record is no sign-in: the person signs in again.
    return null;
  }
}
