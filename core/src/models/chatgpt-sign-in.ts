// Sign in with ChatGPT: the person's ChatGPT plan pays for the model, through OpenAI's sign-in for
// open-source apps run on the person's own computer. Written from OpenAI's developer pages;
// OpenAI's DevKit is noncommercially licensed, so none of its code is used.
//
// The person signs in in their own browser; we receive a one-time code on 127.0.0.1, exchange it, check the
// ID token's signature against OpenAI's published keys, and keep the tokens only on this computer (the
// caller's `save`). Tokens never go into an error, a log or a URL.

import { createHash, randomBytes, randomUUID, webcrypto } from "node:crypto";
import { createServer, type Server } from "node:http";
import { ModelError } from "./types.ts";

const provider = "Sign in with ChatGPT";
const defaultIssuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const planScope = "chatgpt.tokens.use.direct";
const scopes = ["openid", "profile", "email", "offline_access", "resource.invoke", planScope];
/** The first sign-in asks OpenAI to register hubnx Agent for this person; the issued id is kept and reused. */
const registrationClientId = "dynamic_agent_client";
const callbackPath = "/auth/callback";
/** Each sign-in request's limit, so a stalled refresh ends rather than keeping other windows waiting on its lock. */
const requestTimeoutMs = 20_000;

/** ChatGPT's own page for a plan's usage: when it comes back, and raising it ("Manage usage" in OpenAI's guidelines). */
export const chatGptUsagePage = "https://chatgpt.com/settings/usage";

export type ChatGPTCredential = {
  /** The id OpenAI issued at this person's first sign-in (`oaiapp_…`), reused for every refresh and sign-in after. */
  readonly clientId: string;
  /** This computer's stable, opaque id, made once before the first sign-in (`newHostId`). */
  readonly hostId: string;
  /** The verified account, from the ID token. */
  readonly subject: string;
  readonly email: string | null;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly idToken: string;
  /** When the access token stops working, in milliseconds since 1970. */
  readonly expiresAt: number;
  readonly scopes: readonly string[];
};

export type SignInOptions = {
  readonly hostId: string;
  /** Shown to the person by OpenAI at registration: the app's real name. */
  readonly appName: string;
  /** The saved issued id when this person has signed in before on this computer. */
  readonly clientId?: string;
  /** Opens the system browser (the app) or prints the address (the headless command). */
  readonly openBrowser: (url: string) => Promise<void>;
  /** The first registration uses 1455, OpenAI's example; any free port works later. */
  readonly port?: number;
  readonly timeoutMs?: number;
  /** Ends a sign-in still waiting for the browser: the person chose something else (step 2's review, app 7). */
  readonly signal?: AbortSignal;
  readonly issuer?: string;
  readonly fetch?: typeof fetch;
};

/** A stable, opaque id for this computer, made once and kept with the person's settings. Never their email. */
export function newHostId(): string {
  return `urn:uuid:${randomUUID()}`;
}

export async function signInWithChatGPT(options: SignInOptions): Promise<ChatGPTCredential> {
  const send = options.fetch ?? fetch;
  const issuer = options.issuer ?? defaultIssuer;
  const endpoints = await discover(send, issuer);
  const verifier = base64Url(randomBytes(32));
  const state = base64Url(randomBytes(16));
  const nonce = base64Url(randomBytes(16));

  // The listener is up before the browser opens, as OpenAI requires.
  const callback = await listenForCallback(options.port ?? 1455, state, options.timeoutMs ?? 5 * 60_000, options.signal);
  const redirectUri = `http://127.0.0.1:${callback.port}${callbackPath}`;
  const requestedClientId = options.clientId ?? registrationClientId;
  const query = new URLSearchParams({
    client_id: requestedClientId,
    ...(options.clientId ? {} : { agent_name_hint: options.appName }),
    ext_agent_host_id: options.hostId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: scopes.join(" "),
    resource,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: base64Url(createHash("sha256").update(verifier).digest()),
  });
  try {
    // Raced, not awaited first: an `openBrowser` that waits on the browser process must not hold the
    // listener open past its timeout. A failure to open still ends the sign-in.
    const opened = options.openBrowser(`${endpoints.authorization_endpoint}?${query}`);
    opened.catch(() => undefined);
    const result = await Promise.race([callback.result, opened.then(() => callback.result)]);
    // A new registration returns its issued id; a later sign-in keeps the one it asked with, and must not switch.
    const clientId = options.clientId ?? result.clientId;
    if (!clientId || clientId === registrationClientId) fail("OpenAI didn't issue hubnx Agent an id for this account");
    if (options.clientId && result.clientId && result.clientId !== options.clientId) fail("OpenAI answered for a different registration than the one asked for");

    const tokens = await postForm(send, endpoints.token_endpoint, {
      grant_type: "authorization_code",
      client_id: clientId,
      code: result.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource,
    });
    const claims = await verifyIdToken(send, endpoints, tokens.id_token, clientId, nonce);
    if (!tokens.refresh_token) fail("OpenAI's token reply had no refresh token");
    return credentialFrom(tokens, { clientId, hostId: options.hostId, subject: claims.sub, email: claims.email ?? null, refreshToken: tokens.refresh_token, idToken: tokens.id_token! });
  } finally {
    callback.close();
  }
}

/**
 * Keeps the access token fresh for the provider (`credential` in openai-responses.ts). Refreshes run one at a
 * time: each refresh token works once, so two at once would sign the person out.
 */
export function chatGPTSession(
  initial: ChatGPTCredential,
  options: {
    readonly save: (credential: ChatGPTCredential) => Promise<void>;
    /**
     * For a sign-in other processes on this computer also use (the app and the headless command): a lock
     * across them, and a way to read the latest saved sign-in, so a refresh another process already did is
     * taken up instead of repeated with a used refresh token.
     */
    readonly shared?: { readonly lock: <T>(work: () => Promise<T>) => Promise<T>; readonly load: () => Promise<ChatGPTCredential | null> };
    readonly issuer?: string;
    readonly fetch?: typeof fetch;
    readonly now?: () => number;
  },
) {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let current = initial;
  let refreshing: Promise<ChatGPTCredential> | null = null;

  const stillFresh = (credential: ChatGPTCredential) => credential.expiresAt - now() > 5 * 60_000;

  async function refresh(): Promise<ChatGPTCredential> {
    if (!options.shared) return renew();
    const { lock, load } = options.shared;
    return lock(async () => {
      const saved = await load();
      // Signed in as someone else in another window: renewing this account would save over theirs.
      if (saved && saved.subject !== current.subject) throw new ModelError({ kind: "auth", provider, message: "ChatGPT was signed in as another account in another hubnx Agent window; sign in again here" });
      // Taken up only when newer: an older saved copy (a save that failed) holds a refresh token already spent.
      if (saved && saved.expiresAt > current.expiresAt) current = saved;
      if (stillFresh(current)) return current;
      return renew();
    });
  }

  async function renew(): Promise<ChatGPTCredential> {
    const endpoints = await discover(send, options.issuer ?? defaultIssuer);
    const tokens = await postForm(send, endpoints.token_endpoint, {
      grant_type: "refresh_token",
      client_id: current.clientId,
      refresh_token: current.refreshToken,
      resource,
    });
    // Taken into use at once: the old refresh token no longer works, so losing the new one would sign the
    // person out. A refresh reply may keep the refresh token (none sent) and carries no nonce to check a
    // new ID token against, so the one verified at sign-in is kept.
    const next = credentialFrom(tokens, current);
    current = next;
    try {
      await options.save(next);
    } catch (cause) {
      throw new ModelError({ kind: "auth", provider, message: "The renewed sign-in couldn't be saved; it works until hubnx Agent restarts, then sign in again", cause });
    }
    return next;
  }

  return {
    current: () => current,
    async accessToken(): Promise<string> {
      // Renewed five minutes early, so a long reply doesn't start with a token about to lapse.
      if (stillFresh(current)) return current.accessToken;
      refreshing ??= refresh().finally(() => {
        refreshing = null;
      });
      // A failed save fails only this call: the renewed token is already in use for the next.
      return (await refreshing).accessToken;
    },
  };
}

/** Ends the sign-in at OpenAI. OpenAI answers success even for a token already invalid. */
export async function signOutOfChatGPT(credential: ChatGPTCredential, options: { readonly issuer?: string; readonly fetch?: typeof fetch } = {}): Promise<void> {
  const send = options.fetch ?? fetch;
  const endpoints = await discover(send, options.issuer ?? defaultIssuer);
  const response = await send(endpoints.revocation_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: credential.refreshToken, token_type_hint: "refresh_token", client_id: credential.clientId }),
    redirect: "error",
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  if (!response.ok) fail(`Signing out failed: HTTP ${response.status}`);
}

type Endpoints = { issuer: string; authorization_endpoint: string; token_endpoint: string; revocation_endpoint: string; jwks_uri: string };

async function discover(send: typeof fetch, issuer: string): Promise<Endpoints> {
  const endpoints = (await getJson(send, `${issuer}/.well-known/openid-configuration`)) as Partial<Endpoints>;
  // Every endpoint must be the issuer's own, so a tampered document can't send the code or tokens elsewhere.
  const origin = new URL(issuer).origin;
  for (const key of ["authorization_endpoint", "token_endpoint", "revocation_endpoint", "jwks_uri"] as const) {
    const value = endpoints[key];
    if (typeof value !== "string" || new URL(value).origin !== origin) fail(`OpenAI's sign-in settings have an unexpected ${key}`);
  }
  if (endpoints.issuer !== issuer) fail("OpenAI's sign-in settings name a different issuer");
  return endpoints as Endpoints;
}

type TokenResponse = { access_token: string; refresh_token?: string; id_token?: string; expires_in: number; scope?: string };

async function postForm(send: typeof fetch, url: string, form: Record<string, string>): Promise<TokenResponse> {
  let response: Response;
  try {
    // A redirect would carry the code, the verifier or the refresh token to whatever host it names.
    response = await send(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form), redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs) });
  } catch (cause) {
    throw new ModelError({ kind: "network", provider, message: "Couldn't reach OpenAI's sign-in", cause });
  }
  const body = (await response.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string };
  if (!response.ok) {
    // Only OpenAI's error code is shown: the body of a token reply must never reach a message.
    const code = typeof body.error === "string" ? body.error : `HTTP ${response.status}`;
    const signInAgain = ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"].includes(code);
    throw new ModelError({ kind: "auth", provider, status: response.status, message: signInAgain ? "The sign-in has ended; sign in with ChatGPT again" : `OpenAI refused the sign-in (${code})` });
  }
  if (typeof body.access_token !== "string" || typeof body.expires_in !== "number") fail("OpenAI's token reply was missing a token");
  return body as TokenResponse;
}

/** The tokens of a reply joined to what's kept between replies: the identity, the verified ID token, the grant. */
function credentialFrom(
  tokens: TokenResponse,
  kept: Pick<ChatGPTCredential, "clientId" | "hostId" | "subject" | "email" | "refreshToken" | "idToken"> & { readonly scopes?: readonly string[] },
): ChatGPTCredential {
  // A refresh may leave the scope out, which keeps the grant it renews.
  const granted = tokens.scope ? tokens.scope.split(" ").filter(Boolean) : [...(kept.scopes ?? [])];
  // A valid ID token alone doesn't let a plan pay; the plan scope must have been granted.
  if (!granted.includes(planScope)) fail("The sign-in didn't grant use of the ChatGPT plan");
  return {
    clientId: kept.clientId,
    hostId: kept.hostId,
    subject: kept.subject,
    email: kept.email,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? kept.refreshToken,
    idToken: kept.idToken,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    scopes: granted,
  };
}

type Claims = { iss?: string; aud?: string | string[]; azp?: string; exp?: number; nonce?: string; sub?: string; email?: string };

/** One part of a JWT, decoded; an unreadable one fails without quoting it. */
function readJsonPart<T>(encoded: string): T {
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
  } catch {
    fail("The ID token couldn't be read");
  }
}

async function verifyIdToken(send: typeof fetch, endpoints: Endpoints, idToken: string | undefined, clientId: string, nonce: string): Promise<Claims & { sub: string }> {
  if (!idToken) fail("OpenAI's token reply had no ID token");
  const [encodedHeader, encodedPayload, encodedSignature] = idToken.split(".");
  if (!encodedHeader || !encodedPayload || !encodedSignature) fail("The ID token isn't a JWT");
  const header = readJsonPart<{ alg?: string; kid?: string }>(encodedHeader);
  const algorithm = header.alg === "RS256" ? { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } : header.alg === "ES256" ? { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } : null;
  if (!algorithm) fail(`The ID token is signed with ${header.alg ?? "nothing"}, which isn't accepted`);
  const { keys } = (await getJson(send, endpoints.jwks_uri)) as { keys?: (webcrypto.JsonWebKey & { kid?: string })[] };
  const jwk = keys?.find((key) => key.kid === header.kid);
  if (!jwk) fail("The ID token's signing key isn't among OpenAI's published keys");
  let valid: boolean;
  try {
    const key = await webcrypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
    valid = await webcrypto.subtle.verify(algorithm, key, Buffer.from(encodedSignature, "base64url"), Buffer.from(`${encodedHeader}.${encodedPayload}`));
  } catch {
    fail("OpenAI's published key couldn't be used to check the ID token");
  }
  if (!valid) fail("The ID token's signature doesn't match OpenAI's key");

  const claims = readJsonPart<Claims>(encodedPayload);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== endpoints.issuer) fail("The ID token is from a different issuer");
  if (!audiences.includes(clientId)) fail("The ID token is for a different app");
  // A token meant for several apps must name ours as the one it was issued to.
  if (audiences.length > 1 && claims.azp !== clientId) fail("The ID token was issued to a different app");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) fail("The ID token has expired");
  if (claims.nonce !== nonce) fail("The ID token doesn't belong to this sign-in");
  if (typeof claims.sub !== "string" || claims.sub === "") fail("The ID token names no account");
  return claims as Claims & { sub: string };
}

type CallbackResult = { code: string; clientId: string | null };

/** Listens on 127.0.0.1 (never `localhost`, as OpenAI requires) for the one callback this sign-in expects. */
async function listenForCallback(port: number, state: string, timeoutMs: number, signal?: AbortSignal): Promise<{ port: number; result: Promise<CallbackResult>; close: () => void }> {
  let settle!: { resolve: (result: CallbackResult) => void; reject: (error: Error) => void };
  const result = new Promise<CallbackResult>((resolve, reject) => (settle = { resolve, reject }));
  // Marked handled here; the caller still receives the rejection. A timeout while the browser is still
  // opening would otherwise crash the process as an unhandled rejection.
  result.catch(() => undefined);
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== callbackPath) {
      response.writeHead(404).end();
      return;
    }
    // Checked first: a callback carrying another attempt's state is someone else's, and is ignored.
    if (url.searchParams.get("state") !== state) {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("This sign-in link has expired. Start again from hubnx Agent.");
      return;
    }
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><meta charset="utf-8"><title>hubnx Agent</title><p>${error || !code ? "Sign-in didn't finish. You can close this tab and try again in hubnx Agent." : "You're signed in. You can close this tab and go back to hubnx Agent."}</p>`);
    if (error || !code) settle.reject(new ModelError({ kind: "auth", provider, message: `The sign-in didn't finish (${error ?? "no code"})` }));
    else settle.resolve({ code, clientId: url.searchParams.get("client_id") });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (cause) => reject(new ModelError({ kind: "network", provider, message: `Couldn't listen on 127.0.0.1:${port} for the sign-in`, cause })));
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const timer = setTimeout(() => settle.reject(new ModelError({ kind: "cancelled", provider, message: "The sign-in wasn't finished in time" })), timeoutMs);
  const cancel = () => settle.reject(new ModelError({ kind: "cancelled", provider, message: "The sign-in was cancelled" }));
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : port,
    result,
    close: () => {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    },
  };
}

async function getJson(send: typeof fetch, url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await send(url, { redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs) });
  } catch (cause) {
    throw new ModelError({ kind: "network", provider, message: "Couldn't reach OpenAI's sign-in", cause });
  }
  if (!response.ok) fail(`OpenAI's sign-in answered HTTP ${response.status}`);
  return response.json();
}

function base64Url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

function fail(message: string): never {
  throw new ModelError({ kind: "auth", provider, message });
}
