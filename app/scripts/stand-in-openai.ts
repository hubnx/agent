/**
 * A stand-in for OpenAI on this computer, for the app's checks only (check-sign-in.ts): its sign-in, built from the
 * documented endpoints as core's test is (core/src/models/chatgpt-sign-in.test.ts), with a real key pair signing
 * real ID tokens, and its Responses API answering in the format the ChatGPT route reads. `approve` takes the person's
 * step in the browser: it reads the sign-in page's address and calls the app back as OpenAI would after a yes.
 */
import { webcrypto } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

const algorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const issuedClientId = "oaiapp_standin";

const bodyOf = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => resolve(body));
  });

export async function standInOpenAI(reply: string): Promise<{ readonly base: string; approve(signInPage: string): Promise<void>; close(): void }> {
  const pair = await webcrypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  const jwk = { ...(await webcrypto.subtle.exportKey("jwk", pair.publicKey)), kid: "key-1" };
  let nonce = "";
  let base = "";
  const idToken = async (claims: Record<string, unknown>) => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const signed = `${encode({ alg: "RS256", kid: "key-1" })}.${encode(claims)}`;
    const signature = await webcrypto.subtle.sign(algorithm, pair.privateKey, Buffer.from(signed));
    return `${signed}.${Buffer.from(signature).toString("base64url")}`;
  };
  const server = createServer((request, response) => {
    const json = (value: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    void (async () => {
      const path = new URL(request.url ?? "/", base).pathname;
      if (path === "/.well-known/openid-configuration") {
        return json({ issuer: base, authorization_endpoint: `${base}/api/accounts/authorize`, token_endpoint: `${base}/api/accounts/oauth/token`, revocation_endpoint: `${base}/api/accounts/oauth/revoke`, jwks_uri: `${base}/.well-known/jwks.json` });
      }
      if (path === "/.well-known/jwks.json") return json({ keys: [jwk] });
      if (path === "/api/accounts/oauth/token") {
        await bodyOf(request);
        return json({
          access_token: "at-standin",
          refresh_token: "rt-standin",
          id_token: await idToken({ iss: base, aud: issuedClientId, exp: Math.floor(Date.now() / 1000) + 600, nonce, sub: "user-standin", email: "person@example.test" }),
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        });
      }
      // The account's own catalog (core/src/models/chatgpt-models.ts): its first is the plan's default.
      if (path === "/v1/models") return json({ models: [{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" }, { slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "list" }] });
      if (path === "/v1/responses") {
        await bodyOf(request);
        const message = { type: "message", role: "assistant", content: [{ type: "output_text", text: reply }] };
        const events = [
          { type: "response.output_text.delta", output_index: 0, delta: reply },
          { type: "response.output_item.done", output_index: 0, item: message },
          { type: "response.completed", response: { status: "completed", output: [message], usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 110 } } },
        ];
        response.writeHead(200, { "content-type": "text/event-stream" });
        return response.end(events.map((event, sequence_number) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join(""));
      }
      response.writeHead(404);
      response.end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    /** The person's yes in the browser: back to the app's own address with the code, as OpenAI sends it. */
    async approve(signInPage: string): Promise<void> {
      const params = new URL(signInPage).searchParams;
      nonce = params.get("nonce") ?? "";
      const back = new URL(params.get("redirect_uri") ?? "");
      back.searchParams.set("code", "code-standin");
      back.searchParams.set("state", params.get("state") ?? "");
      back.searchParams.set("client_id", issuedClientId);
      await fetch(back);
    },
    close: () => void server.close(),
  };
}
