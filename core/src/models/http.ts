// The one way a provider talks to its service: post JSON, get the reply stream back, and turn every failure
// on the way into a ModelError. Shared by every provider, so a network failure reads the same whichever
// company's service failed.

import { readServerSentEvents, type ServerSentEvent } from "./server-sent-events.ts";
import { ModelError, type ModelErrorKind } from "./types.ts";

export type StreamingPost = {
  /** The provider's display name, put on every error. */
  readonly provider: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown>;
  readonly signal: AbortSignal | undefined;
  readonly fetch: typeof fetch;
  /** Reads a failed reply's body for a more exact kind than its status gives (OpenAI sends "out of credit" as a 429). */
  readonly errorKindFromBody?: (body: string) => ModelErrorKind | undefined;
};

/** Posts the request and returns the reply's body stream, or throws a ModelError the person can act on. */
export async function postForStream(post: StreamingPost): Promise<ReadableStream<Uint8Array>> {
  let response: Response;
  try {
    response = await post.fetch(post.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...post.headers },
      body: JSON.stringify(post.body),
      // A redirect would carry the key and the conversation to whatever host it names.
      redirect: "error",
      ...(post.signal ? { signal: post.signal } : {}),
    });
  } catch (error) {
    if (post.signal?.aborted) throw new ModelError({ kind: "cancelled", provider: post.provider, message: "Cancelled", cause: error });
    throw new ModelError({ kind: "network", provider: post.provider, message: `Couldn't reach ${new URL(post.url).origin}`, cause: error });
  }
  if (!response.ok || !response.body) {
    // The service's own words help the person fix it. The key is never among them: requests aren't echoed.
    const body = await response.text().catch(() => "");
    const detail = body.slice(0, 500);
    throw new ModelError({
      kind: post.errorKindFromBody?.(body) ?? errorKindForStatus(response.status),
      provider: post.provider,
      status: response.status,
      message: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      retryAfterMs: retryAfterMs(response.headers),
    });
  }
  return response.body;
}

/** The provider's own word on when to try again: `retry-after-ms`, or `retry-after` in seconds or as a date. */
export function retryAfterMs(headers: Headers): number | null {
  const milliseconds = Number(headers.get("retry-after-ms"));
  if (headers.has("retry-after-ms") && Number.isFinite(milliseconds) && milliseconds >= 0) return milliseconds;
  const value = headers.get("retry-after");
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

export function errorKindForStatus(status: number): ModelErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "billing";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "overloaded";
  return "bad_request";
}

/**
 * The reply's events, each with its data parsed as JSON. A stream that breaks off is a network error (or
 * canceled, if we stopped it); an event that isn't JSON is a malformed reply. Errors the caller throws
 * while handling an event pass through untouched.
 */
export async function* readJsonEvents(
  provider: string,
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
  options: { readonly endMarker?: string } = {},
): AsyncGenerator<{ readonly event: ServerSentEvent["event"]; readonly data: unknown }> {
  const events = readServerSentEvents(body);
  try {
    while (true) {
      let next: IteratorResult<ServerSentEvent>;
      try {
        next = await events.next();
      } catch (error) {
        if (signal?.aborted) throw new ModelError({ kind: "cancelled", provider, message: "Cancelled", cause: error });
        throw new ModelError({ kind: "network", provider, message: "The reply stream broke off", cause: error });
      }
      if (next.done) return;
      if (options.endMarker !== undefined && next.value.data === options.endMarker) return;
      let data: unknown;
      try {
        data = JSON.parse(next.value.data);
      } catch (cause) {
        throw new ModelError({ kind: "malformed_response", provider, message: "A streamed event wasn't JSON", cause });
      }
      yield { event: next.value.event, data };
    }
  } finally {
    // Stopping early (the caller broke off, or a provider threw) cancels the reply, which otherwise keeps
    // streaming, and billing, with nobody reading it.
    await events.return(undefined).catch(() => undefined);
  }
}
