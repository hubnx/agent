// A stand-in for Discord on this computer, for tests and the app's checks only: its REST API and its Gateway (a minimal
// WebSocket server on node:http, since Node has a WebSocket client but no server), with what Discord really does: a
// session that resumes where it left off and one it refuses to, heartbeats answered or not, a bot's messages and
// button presses sent as events, waits it asks for, the way it closes on a refused token. Nothing here reaches Discord,
// so tests need neither a real bot nor a person to press.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export type SentMessage = {
  readonly channelId: string;
  readonly messageId: string;
  readonly text: string;
  readonly buttons: readonly { readonly label: string; readonly customId: string; readonly style: number }[][];
  readonly flags: number;
  /** What the message may mention: `parse: []` means nobody and nothing is ever pinged. */
  readonly allowedMentions: unknown;
};
export type EditedMessage = { readonly channelId: string; readonly messageId: string; readonly text: string; readonly buttons: SentMessage["buttons"] };
export type InteractionReply = { readonly interactionId: string; readonly type: number; readonly text: string | null; readonly onlyThePresser: boolean; readonly afterMs: number };

/**
 * A made-up bot token in Discord's shape (a base64 id, 6 characters, then the secret), joined here at run time: GitHub's
 * push protection refuses any file that holds one written out, fake or not (the 0.3.0 public push, 2026-12-13), and
 * scripts/public-tree.ts refuses one written out in a public file.
 */
export function fakeDiscordToken(secret = "abcdefghijklmnopqrstuvwxyz0123456789", middle = "GabcDE"): string {
  return ["MTIzNDU2Nzg5MDEyMzQ1Njc4", middle, secret].join(".");
}

const websocketGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const botId = "9000000000000001";

export async function standInDiscord(options: { readonly token: string; readonly botName?: string; readonly heartbeatMs?: number }) {
  const heartbeatMs = options.heartbeatMs ?? 400;
  const bot = { id: botId, username: options.botName ?? "hubnx-agent-test", bot: true };
  const sent: SentMessage[] = [];
  const edits: EditedMessage[] = [];
  const replies: InteractionReply[] = [];
  /** Every REST call: its verb, address (with its query) and Authorization header, to show the token only travels in the header. */
  const requests: { readonly verb: string; readonly address: string; readonly authorization: string | null }[] = [];
  /** Every Identify and Resume the Gateway was sent. */
  const identifies: { readonly intents: number; readonly token: string; readonly path: string }[] = [];
  const resumes: { readonly sessionId: string; readonly seq: number; readonly path: string }[] = [];
  const typing: string[] = [];
  /** The files a person has "uploaded", by their address's path: what the stand-in's CDN serves. */
  const files = new Map<string, { readonly bytes: Uint8Array; readonly mediaType: string }>();
  let nextAttachmentId = 5_000_000_000_000_000_000n;
  const failures: { method: string; status: number; retryAfter?: number }[] = [];
  /** The heartbeats each connection sent, in the order the connections were made. */
  const heartbeats: number[] = [];
  let acknowledging = true;
  let refuseResumes = 0;
  let nextMessageId = 1_000_000_000_000_000_000n;
  let nextInteractionId = 3_000_000_000_000_000_000n;
  let nextSession = 1;
  /** The chat history, for what a client fetches after a reconnect. */
  const history = new Map<string, Record<string, unknown>[]>();
  const pressedAt = new Map<string, number>();

  // The one session: what Discord remembers of a connection so a dropped one can resume and hear what it missed.
  let session: { readonly id: string; seq: number; readonly log: { seq: number; name: string; data: unknown }[] } | null = null;
  type Connection = { readonly socket: Duplex; readonly path: string; readonly number: number; ready: boolean };
  const connections = new Set<Connection>();
  let connectionsMade = 0;

  // --- The WebSocket server ---------------------------------------------------------------------------------------
  const frame = (opcode: number, payload: Buffer): Buffer => {
    const length = payload.length;
    const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65_536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => {
      const wide = Buffer.alloc(8);
      wide.writeBigUInt64BE(BigInt(length));
      return wide;
    })()]);
    return Buffer.concat([head, payload]);
  };
  const sendJson = (connection: Connection, value: unknown) => {
    if (!connection.socket.destroyed) connection.socket.write(frame(0x1, Buffer.from(JSON.stringify(value))));
  };
  const close = (connection: Connection, code: number) => {
    if (connection.socket.destroyed) return;
    connection.socket.end(frame(0x8, Buffer.from([code >> 8, code & 255])));
  };

  function dispatch(name: string, data: unknown): void {
    if (!session) return;
    const entry = { seq: ++session.seq, name, data };
    session.log.push(entry);
    for (const connection of connections) if (connection.ready) sendJson(connection, { op: 0, t: name, s: entry.seq, d: data });
  }

  function onGatewayMessage(connection: Connection, payload: { op: number; d: Record<string, unknown> }): void {
    switch (payload.op) {
      case 1:
        heartbeats[connection.number]!++;
        if (acknowledging) sendJson(connection, { op: 11 });
        return;
      case 2: {
        const intents = Number(payload.d["intents"]);
        const token = String(payload.d["token"]);
        identifies.push({ intents, token, path: connection.path });
        if (token !== options.token) return close(connection, 4004);
        session = { id: `session-${nextSession++}`, seq: 0, log: [] };
        connection.ready = true;
        const entry = { seq: ++session.seq, name: "READY", data: { v: 10, user: bot, session_id: session.id, resume_gateway_url: `${gatewayAddress}/resume`, application: { id: botId }, guilds: [] } };
        session.log.push(entry);
        sendJson(connection, { op: 0, t: "READY", s: entry.seq, d: entry.data });
        return;
      }
      case 6: {
        const seq = Number(payload.d["seq"]);
        const sessionId = String(payload.d["session_id"]);
        resumes.push({ sessionId, seq, path: connection.path });
        if (String(payload.d["token"]) !== options.token) return close(connection, 4004);
        if (refuseResumes > 0 || !session || session.id !== sessionId) {
          if (refuseResumes > 0) refuseResumes--;
          // Discord's answer to a session it no longer holds: invalid, and not resumable.
          sendJson(connection, { op: 9, d: false });
          return;
        }
        // Everything heard after the last event the client has, then RESUMED.
        for (const entry of session.log.filter((each) => each.seq > seq)) sendJson(connection, { op: 0, t: entry.name, s: entry.seq, d: entry.data });
        connection.ready = true;
        sendJson(connection, { op: 0, t: "RESUMED", s: session.seq, d: {} });
        return;
      }
    }
  }

  function onUpgrade(request: IncomingMessage, socket: Duplex): void {
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string") return void socket.destroy();
    const accepted = createHash("sha1").update(key + websocketGuid).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accepted}\r\n\r\n`);
    const connection: Connection = { socket, path: request.url?.split("?")[0] ?? "", number: connectionsMade, ready: false };
    connections.add(connection);
    connectionsMade++;
    heartbeats.push(0);
    socket.on("close", () => connections.delete(connection));
    socket.on("error", () => undefined);
    sendJson(connection, { op: 10, d: { heartbeat_interval: heartbeatMs } });
    let pending: Buffer = Buffer.alloc(0);
    let message: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (pending.length < 2) return;
        const opcode = pending[0]! & 0x0f;
        const masked = (pending[1]! & 0x80) !== 0;
        let length = pending[1]! & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (pending.length < 4) return;
          length = pending.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (pending.length < 10) return;
          length = Number(pending.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLength = masked ? 4 : 0;
        if (pending.length < offset + maskLength + length) return;
        const mask = pending.subarray(offset, offset + maskLength);
        const body = Buffer.from(pending.subarray(offset + maskLength, offset + maskLength + length));
        for (let at = 0; masked && at < body.length; at++) body[at] = body[at]! ^ mask[at % 4]!;
        const final = (pending[0]! & 0x80) !== 0;
        pending = pending.subarray(offset + maskLength + length);
        if (opcode === 0x8) return void socket.end(frame(0x8, body.subarray(0, 2)));
        if (opcode === 0x9) socket.write(frame(0xa, body));
        if (opcode === 0x1 || opcode === 0x0) {
          message.push(body);
          if (final) {
            onGatewayMessage(connection, JSON.parse(Buffer.concat(message).toString("utf8")) as { op: number; d: Record<string, unknown> });
            message = [];
          }
        }
      }
    });
  }

  // --- The REST API -----------------------------------------------------------------------------------------------
  const messageObject = (channelId: string, author: Record<string, unknown>, content: string, extra: Record<string, unknown> = {}) => ({
    id: String(nextMessageId++),
    channel_id: channelId,
    author,
    content,
    timestamp: new Date().toISOString(),
    edited_timestamp: null,
    type: 0,
    attachments: [],
    ...extra,
  });
  const remember = (message: Record<string, unknown>) => {
    const channelId = String(message["channel_id"]);
    history.set(channelId, [...(history.get(channelId) ?? []), message]);
    return message;
  };

  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => answer());
    function answer() {
      const url = new URL(request.url ?? "/", "http://stand-in");
      const verb = request.method ?? "GET";
      requests.push({ verb, address: `${url.pathname}${url.search}`, authorization: request.headers["authorization"] ?? null });
      const reply = (status: number, value: unknown, headers: Record<string, string> = {}) => {
        response.writeHead(status, { "content-type": "application/json", ...headers });
        response.end(status === 204 ? undefined : JSON.stringify(value));
      };
      // The CDN: a file by its address, no sign-in asked, as Discord's signed links need none.
      if (verb === "GET" && url.pathname.startsWith("/attachments/")) {
        const file = files.get(url.pathname);
        if (!file) return reply(404, { message: "Not Found" });
        response.writeHead(200, { "content-type": file.mediaType, "content-length": String(file.bytes.length) });
        return void response.end(Buffer.from(file.bytes));
      }
      const parsed = (body ? JSON.parse(body) : {}) as Record<string, unknown>;
      const path = url.pathname.replace(/^\/api\/v10/, "");
      const [, root, first, second, third] = path.split("/");
      const method =
        verb === "GET" && root === "users" ? "getMe"
        : verb === "GET" && root === "gateway" ? "gatewayAddress"
        : verb === "POST" && root === "channels" && second === "messages" ? "sendMessage"
        : verb === "PATCH" && root === "channels" && second === "messages" ? "editMessage"
        : verb === "POST" && root === "channels" && second === "typing" ? "sendTyping"
        : verb === "GET" && root === "channels" && second === "messages" ? "messagesAfter"
        : verb === "POST" && root === "interactions" ? "answerInteraction"
        : "unknown";
      // An interaction's answer needs no token: its own address is the proof, as at Discord.
      if (method !== "answerInteraction" && request.headers["authorization"] !== `Bot ${options.token}`) return reply(401, { message: "401: Unauthorized", code: 0 });
      const failure = failures.findIndex((each) => each.method === method);
      if (failure !== -1) {
        const { status, retryAfter } = failures.splice(failure, 1)[0]!;
        return reply(status, { message: status === 429 ? "You are being rate limited." : "Bad Request", ...(retryAfter ? { retry_after: retryAfter, global: false } : {}) });
      }
      switch (method) {
        case "getMe":
          return reply(200, bot);
        case "gatewayAddress":
          return reply(200, { url: gatewayAddress, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 86_400_000, max_concurrency: 1 } });
        case "sendMessage": {
          const message = remember(messageObject(first!, bot, String(parsed["content"] ?? ""), {}));
          const components = (parsed["components"] as { components: { label: string; custom_id: string; style: number }[] }[] | undefined) ?? [];
          sent.push({ channelId: first!, messageId: String(message["id"]), text: String(parsed["content"] ?? ""), buttons: components.map((row) => row.components.map((button) => ({ label: button.label, customId: button.custom_id, style: button.style }))), flags: Number(parsed["flags"] ?? 0), allowedMentions: parsed["allowed_mentions"] ?? null });
          return reply(200, message);
        }
        case "editMessage": {
          const components = (parsed["components"] as { components: { label: string; custom_id: string; style: number }[] }[] | undefined) ?? [];
          edits.push({ channelId: first!, messageId: third!, text: String(parsed["content"] ?? ""), buttons: components.map((row) => row.components.map((button) => ({ label: button.label, customId: button.custom_id, style: button.style }))) });
          return reply(200, {});
        }
        case "sendTyping":
          typing.push(first!);
          return reply(204, null);
        case "messagesAfter": {
          const after = BigInt(url.searchParams.get("after") ?? "0");
          const limit = Number(url.searchParams.get("limit") ?? 50);
          const found = (history.get(first!) ?? []).filter((message) => BigInt(String(message["id"])) > after).slice(0, limit);
          // Newest first, as Discord lists them.
          return reply(200, [...found].reverse());
        }
        case "answerInteraction": {
          const interactionId = first!;
          const data = parsed["data"] as { content?: string; flags?: number } | undefined;
          replies.push({ interactionId, type: Number(parsed["type"]), text: data?.content ?? null, onlyThePresser: ((data?.flags ?? 0) & 64) !== 0, afterMs: Date.now() - (pressedAt.get(interactionId) ?? Date.now()) });
          return reply(204, null);
        }
        default:
          return reply(404, { message: "Unknown Route", code: 0 });
      }
    }
  });
  server.on("upgrade", onUpgrade);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}/api/v10`;
  const gatewayAddress = `ws://127.0.0.1:${port}/gateway`;

  const signature = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928";
  const user = (id: string) => ({ id, username: `person-${id.slice(-4)}`, bot: false });
  /** The id of a person's direct-message chat with the bot. */
  const chatWith = (userId: string) => `7${userId}`;

  return {
    base,
    sent,
    edits,
    replies,
    requests,
    identifies,
    resumes,
    typing,
    botId,
    chatWith,
    /** How many Gateway connections have been made, and how many are open now. */
    connectionsMade: () => connectionsMade,
    open: () => [...connections].filter((connection) => connection.ready).length,
    /** How many heartbeats a connection sent; the first made is 0. */
    heartbeats: (connection: number) => heartbeats[connection] ?? 0,
    /**
     * A file a person sends, as the message lists it: served from this stand-in, at an address with a signature in its query,
     * as Discord's are. `declaredSize` is what the message says it is, which may differ from the bytes (a file that lied).
     */
    attachment(name: string, bytes: Uint8Array, options: { readonly mediaType?: string; readonly declaredSize?: number } = {}) {
      const id = String(nextAttachmentId++);
      const path = `/attachments/${id}/${encodeURIComponent(name)}`;
      const mediaType = options.mediaType ?? "application/octet-stream";
      files.set(path, { bytes, mediaType });
      const { origin } = new URL(base);
      return { id, filename: name, size: options.declaredSize ?? bytes.length, content_type: mediaType, url: `${origin}${path}?ex=6a1b2c3d&is=6a0a1b2c&hm=${signature}` };
    },
    /** What the stand-in's signed links end with: a test looks for it in everything that must never carry an address. */
    signature,
    /** A direct message from a person. */
    message(fromId: string, text: string, extra: Record<string, unknown> = {}): string {
      const message = remember(messageObject(chatWith(fromId), user(fromId), text, extra));
      dispatch("MESSAGE_CREATE", message);
      return String(message["id"]);
    },
    /** A message that reaches Discord's history but not the Gateway: sent while the bot was away. */
    messageWhileAway(fromId: string, text: string): string {
      return String(remember(messageObject(chatWith(fromId), user(fromId), text))["id"]);
    },
    /** A person edits a message they sent. */
    edit(fromId: string, messageId: string, text: string): void {
      dispatch("MESSAGE_UPDATE", { id: messageId, channel_id: chatWith(fromId), author: user(fromId), content: text, edited_timestamp: new Date().toISOString(), type: 0, attachments: [] });
    },
    /** A press on a card's button, by whoever; `chatId` is where the press is said to be. */
    press(fromId: string, chatId: string, messageId: string, customId: string): string {
      const id = String(nextInteractionId++);
      pressedAt.set(id, Date.now());
      dispatch("INTERACTION_CREATE", { id, token: `interaction-token-${id}`, application_id: botId, type: 3, channel_id: chatId, user: user(fromId), message: { id: messageId, channel_id: chatId }, data: { custom_id: customId, component_type: 2 } });
      return id;
    },
    /** A reaction on a message, an event hubnx Agent doesn't ask for: sent anyway, to show it counts for nothing. */
    reaction(fromId: string, chatId: string, messageId: string): void {
      dispatch("MESSAGE_REACTION_ADD", { user_id: fromId, channel_id: chatId, message_id: messageId, emoji: { name: "✅" } });
    },
    /** The next call to `method` fails as Discord would. */
    failNext: (method: string, status: number, extra: { retryAfter?: number } = {}) => failures.push({ method, status, ...extra }),
    /** The connection breaks without a word (a network drop, the computer waking): its close is code 1006. */
    dropConnections(): void {
      for (const connection of connections) connection.socket.destroy();
    },
    /** Discord closes the connection with a code of its own. */
    closeConnections(code: number): void {
      for (const connection of connections) close(connection, code);
    },
    /** The next `count` attempts to resume are refused: the session is gone, and a fresh one has to be made. */
    refuseResumes(count = 1): void {
      refuseResumes = count;
    },
    /** Heartbeats are heard and not answered: a connection that looks open and isn't. */
    stopAcknowledging(): void {
      acknowledging = false;
    },
    acknowledgeAgain(): void {
      acknowledging = true;
    },
    async close() {
      for (const connection of connections) connection.socket.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
