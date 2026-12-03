// A stand-in for OpenAI's sign-in, built from its documented endpoints and token replies: a real key pair
// signs real ID tokens, and a real listener on 127.0.0.1 receives the browser's callback. OpenAI's own
// sign-in isn't exercised here; that takes a person's ChatGPT account (`pnpm check:model chatgpt …`).

import { createHash, webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import { chatGPTSession, newHostId, signInWithChatGPT, type ChatGPTCredential } from "./chatgpt-sign-in.ts";

const issuer = "https://auth.example.test";
const issuedClientId = "oaiapp_test123";
const accessToken = "at-secret-never-shown";
const refreshToken = "rt-secret-never-shown";
const algorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

async function signingKey() {
  const pair = await webcrypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  const jwk = { ...(await webcrypto.subtle.exportKey("jwk", pair.publicKey)), kid: "key-1" };
  return { pair, jwk };
}

async function idToken(privateKey: webcrypto.CryptoKey, claims: Record<string, unknown>): Promise<string> {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = `${encode({ alg: "RS256", kid: "key-1" })}.${encode(claims)}`;
  const signature = await webcrypto.subtle.sign(algorithm, privateKey, Buffer.from(signed));
  return `${signed}.${Buffer.from(signature).toString("base64url")}`;
}

type Exchange = { form: URLSearchParams; url: string };

/** OpenAI's sign-in, as documented. `claims` and `tokens` change what it answers. */
async function fakeOpenAI(options: { claims?: (nonce: string) => Record<string, unknown>; tokens?: Record<string, unknown>; discovery?: Record<string, string>; otherKey?: boolean } = {}) {
  const { pair, jwk } = await signingKey();
  const stranger = await signingKey();
  const exchanges: Exchange[] = [];
  let nonce = "";
  const fetchImplementation = (async (url: string | URL | Request, init?: RequestInit) => {
    const address = String(url);
    if (address === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/api/accounts/authorize`,
        token_endpoint: `${issuer}/api/accounts/oauth/token`,
        revocation_endpoint: `${issuer}/api/accounts/oauth/revoke`,
        jwks_uri: `${issuer}/.well-known/jwks.json`,
        ...options.discovery,
      });
    }
    if (address === `${issuer}/.well-known/jwks.json`) return Response.json({ keys: [jwk] });
    if (address === `${issuer}/api/accounts/oauth/token`) {
      const form = new URLSearchParams(String(init?.body));
      exchanges.push({ form, url: address });
      const claims = options.claims?.(nonce) ?? { iss: issuer, aud: issuedClientId, exp: Math.floor(Date.now() / 1000) + 600, nonce, sub: "user-1", email: "person@example.test" };
      return Response.json({
        access_token: accessToken,
        refresh_token: refreshToken,
        id_token: await idToken(options.otherKey ? stranger.pair.privateKey : pair.privateKey, claims),
        token_type: "Bearer",
        expires_in: 3600,
        scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        ...options.tokens,
      });
    }
    throw new Error(`unexpected request to ${address}`);
  }) as typeof fetch;

  /** The person's browser: reads the authorize address, then calls back as OpenAI would after they approve. */
  const browser = (callback: (params: URLSearchParams) => Record<string, string>) => async (url: string) => {
    const params = new URL(url).searchParams;
    nonce = params.get("nonce") ?? "";
    const back = new URL(params.get("redirect_uri") ?? "");
    for (const [key, value] of Object.entries(callback(params))) back.searchParams.set(key, value);
    await fetch(back);
  };
  return { fetch: fetchImplementation, exchanges, browser };
}

const approve = (params: URLSearchParams): Record<string, string> => ({ code: "code-1", state: params.get("state") ?? "", client_id: issuedClientId });

async function signIn(openAI: Awaited<ReturnType<typeof fakeOpenAI>>, callback = approve, extra: { clientId?: string } = {}) {
  let authorizeUrl = "";
  const open = openAI.browser(callback);
  const credential = await signInWithChatGPT({
    hostId: "urn:uuid:host-1",
    appName: "hubnx Agent",
    port: 0,
    issuer,
    fetch: openAI.fetch,
    openBrowser: async (url) => {
      authorizeUrl = url;
      await open(url);
    },
    ...extra,
  });
  return { credential, authorize: new URL(authorizeUrl).searchParams };
}

describe("signInWithChatGPT", () => {
  it("registers hubnx Agent on the first sign-in and keeps the issued id, the account and the tokens", async () => {
    const openAI = await fakeOpenAI();
    const { credential, authorize } = await signIn(openAI);
    expect(authorize.get("client_id")).toBe("dynamic_agent_client");
    expect(authorize.get("agent_name_hint")).toBe("hubnx Agent");
    expect(authorize.get("ext_agent_host_id")).toBe("urn:uuid:host-1");
    expect(authorize.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    expect(authorize.get("resource")).toBe("https://api.openai.com/v1");
    expect(authorize.get("scope")).toContain("chatgpt.tokens.use.direct");

    // The code is exchanged with the issued id, and the verifier matches the challenge sent first.
    const exchange = openAI.exchanges[0]!.form;
    expect(exchange.get("client_id")).toBe(issuedClientId);
    expect(exchange.get("redirect_uri")).toBe(authorize.get("redirect_uri"));
    expect(createHash("sha256").update(exchange.get("code_verifier") ?? "").digest("base64url")).toBe(authorize.get("code_challenge"));
    expect(credential).toMatchObject({ clientId: issuedClientId, subject: "user-1", email: "person@example.test", accessToken, refreshToken });
  });

  it("signs in again with the saved id and no registration hint", async () => {
    const openAI = await fakeOpenAI();
    const { authorize } = await signIn(openAI, (params) => ({ code: "c", state: params.get("state") ?? "" }), { clientId: issuedClientId });
    expect(authorize.get("client_id")).toBe(issuedClientId);
    expect(authorize.has("agent_name_hint")).toBe(false);
  });

  it.each([
    ["an ID token from another sign-in", { claims: () => ({ iss: issuer, aud: issuedClientId, exp: Math.floor(Date.now() / 1000) + 600, nonce: "someone-else", sub: "user-1" }) }],
    ["an ID token for another app", { claims: (nonce: string) => ({ iss: issuer, aud: "oaiapp_other", exp: Math.floor(Date.now() / 1000) + 600, nonce, sub: "user-1" }) }],
    ["an expired ID token", { claims: (nonce: string) => ({ iss: issuer, aud: issuedClientId, exp: Math.floor(Date.now() / 1000) - 1, nonce, sub: "user-1" }) }],
    ["an ID token signed by a key OpenAI didn't publish", { otherKey: true }],
    ["an ID token for several apps that wasn't issued to ours", { claims: (nonce: string) => ({ iss: issuer, aud: [issuedClientId, "oaiapp_other"], azp: "oaiapp_other", exp: Math.floor(Date.now() / 1000) + 600, nonce, sub: "user-1" }) }],
    ["a sign-in that didn't grant the plan", { tokens: { scope: "openid profile email" } }],
    ["sign-in settings pointing the token exchange elsewhere", { discovery: { token_endpoint: "https://attacker.example/token" } }],
  ])("refuses %s, without a token in the message", async (_, options) => {
    const failure = signIn(await fakeOpenAI(options));
    await expect(failure).rejects.toMatchObject({ kind: "auth" });
    await expect(failure).rejects.not.toThrow(accessToken);
  });

  it("ignores a callback carrying another attempt's state", async () => {
    const openAI = await fakeOpenAI();
    const open = openAI.browser(approve);
    const sneaky = openAI.browser(() => ({ code: "stolen", state: "forged" }));
    const credential = await signInWithChatGPT({
      hostId: "urn:uuid:host-1",
      appName: "hubnx Agent",
      port: 0,
      issuer,
      fetch: openAI.fetch,
      openBrowser: async (url) => {
        await sneaky(url);
        await open(url);
      },
    });
    expect(openAI.exchanges.map((exchange) => exchange.form.get("code"))).toEqual(["code-1"]);
    expect(credential.clientId).toBe(issuedClientId);
  });

  it("finishes when the person approves, even if opening the browser never reports back", async () => {
    const openAI = await fakeOpenAI();
    const open = openAI.browser(approve);
    const credential = await signInWithChatGPT({
      hostId: "urn:uuid:host-1",
      appName: "hubnx Agent",
      port: 0,
      issuer,
      fetch: openAI.fetch,
      openBrowser: (url) => {
        void open(url);
        return new Promise(() => undefined); // an app waiting on the browser process
      },
    });
    expect(credential.clientId).toBe(issuedClientId);
  });

  it("makes an opaque host id", () => {
    expect(newHostId()).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
  });
});

describe("chatGPTSession", () => {
  const credential = (expiresAt: number): ChatGPTCredential => ({
    clientId: issuedClientId,
    hostId: "urn:uuid:host-1",
    subject: "user-1",
    email: null,
    accessToken: "old-access",
    refreshToken: "old-refresh",
    idToken: "kept-id-token",
    expiresAt,
    scopes: ["openid", "chatgpt.tokens.use.direct"],
  });

  it("uses the current token while it has more than five minutes left", async () => {
    const openAI = await fakeOpenAI();
    const session = chatGPTSession(credential(Date.now() + 30 * 60_000), { save: async () => undefined, issuer, fetch: openAI.fetch });
    expect(await session.accessToken()).toBe("old-access");
    expect(openAI.exchanges).toHaveLength(0);
  });

  it("refreshes once, however many calls ask at the same time, and saves before using the new token", async () => {
    // A refresh may leave the scope out; the grant it renews is kept.
    const openAI = await fakeOpenAI({ tokens: { scope: undefined, id_token: undefined } });
    const saved: ChatGPTCredential[] = [];
    const session = chatGPTSession(credential(Date.now() + 60_000), { save: async (next) => void saved.push(next), issuer, fetch: openAI.fetch });
    const tokens = await Promise.all([session.accessToken(), session.accessToken(), session.accessToken()]);
    expect(tokens).toEqual([accessToken, accessToken, accessToken]);
    expect(openAI.exchanges).toHaveLength(1);
    expect(openAI.exchanges[0]!.form.get("grant_type")).toBe("refresh_token");
    expect(openAI.exchanges[0]!.form.get("refresh_token")).toBe("old-refresh");
    expect(saved).toEqual([expect.objectContaining({ accessToken, refreshToken, idToken: "kept-id-token", scopes: ["openid", "chatgpt.tokens.use.direct"] })]);
  });

  it("keeps using the renewed tokens when saving them fails, so the used refresh token is never sent again", async () => {
    const openAI = await fakeOpenAI({ tokens: { scope: undefined } });
    const session = chatGPTSession(credential(Date.now()), {
      save: async () => {
        throw new Error("keychain locked");
      },
      issuer,
      fetch: openAI.fetch,
    });
    await expect(session.accessToken()).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining("couldn't be saved") });
    expect(await session.accessToken()).toBe(accessToken);
    expect(openAI.exchanges.map((exchange) => exchange.form.get("refresh_token"))).toEqual(["old-refresh"]);
  });

  it("keeps the refresh token when a refresh reply doesn't replace it", async () => {
    const openAI = await fakeOpenAI({ tokens: { scope: undefined, refresh_token: undefined } });
    const session = chatGPTSession(credential(Date.now()), { save: async () => undefined, issuer, fetch: openAI.fetch });
    await session.accessToken();
    expect(session.current()).toMatchObject({ accessToken, refreshToken: "old-refresh" });
  });

  it("takes up a refresh another process already did, instead of reusing a spent refresh token", async () => {
    const openAI = await fakeOpenAI();
    const renewedElsewhere: ChatGPTCredential = { ...credential(Date.now() + 60 * 60_000), accessToken: "theirs", refreshToken: "their-refresh" };
    const session = chatGPTSession(credential(Date.now()), {
      save: async () => undefined,
      shared: { lock: (work) => work(), load: async () => renewedElsewhere },
      issuer,
      fetch: openAI.fetch,
    });
    expect(await session.accessToken()).toBe("theirs");
    expect(openAI.exchanges).toHaveLength(0);
  });

  it("refreshes with the latest saved refresh token when the saved sign-in has also run out", async () => {
    const openAI = await fakeOpenAI({ tokens: { scope: undefined } });
    const savedButOld: ChatGPTCredential = { ...credential(Date.now() + 1_000), refreshToken: "newest-refresh" };
    const session = chatGPTSession(credential(Date.now()), { save: async () => undefined, shared: { lock: (work) => work(), load: async () => savedButOld }, issuer, fetch: openAI.fetch });
    await session.accessToken();
    expect(openAI.exchanges[0]!.form.get("refresh_token")).toBe("newest-refresh");
  });

  it("never takes up an older saved copy, whose refresh token was already spent (step 3's review)", async () => {
    const openAI = await fakeOpenAI({ tokens: { scope: undefined } });
    const inUse = { ...credential(Date.now() + 60_000), refreshToken: "rt-1" };
    const olderSaved = { ...credential(Date.now() - 3_600_000), refreshToken: "rt-0" };
    const session = chatGPTSession(inUse, { save: async () => undefined, shared: { lock: (work) => work(), load: async () => olderSaved }, issuer, fetch: openAI.fetch });
    await session.accessToken();
    expect(openAI.exchanges.map((exchange) => exchange.form.get("refresh_token"))).toEqual(["rt-1"]);
  });

  it("refuses to renew over another account signed in from another window", async () => {
    const openAI = await fakeOpenAI();
    const otherAccount = { ...credential(Date.now() + 3_600_000), subject: "user-2" };
    const session = chatGPTSession(credential(Date.now()), { save: async () => undefined, shared: { lock: (work) => work(), load: async () => otherAccount }, issuer, fetch: openAI.fetch });
    await expect(session.accessToken()).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining("another account") });
    expect(openAI.exchanges).toHaveLength(0);
  });

  it("asks the person to sign in again when the refresh token has ended, without a token in the message", async () => {
    const ended = (async () => Response.json({ error: "refresh_token_expired" }, { status: 400 })) as typeof fetch;
    const openAI = await fakeOpenAI();
    const send = (async (url: string | URL | Request, init?: RequestInit) => (String(url).endsWith("/oauth/token") ? ended(url, init) : openAI.fetch(url, init))) as typeof fetch;
    const session = chatGPTSession(credential(Date.now()), { save: async () => undefined, issuer, fetch: send });
    const failure = session.accessToken();
    await expect(failure).rejects.toMatchObject({ kind: "auth", message: "Sign in with ChatGPT: The sign-in has ended; sign in with ChatGPT again" });
    await expect(failure).rejects.not.toThrow("old-refresh");
  });
});
