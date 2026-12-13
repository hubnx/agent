// Discord's Gateway over Node's own WebSocket, no library (docs/decisions/0.3-features.md › 3): hubnx Agent asks only for
// direct messages (`DIRECT_MESSAGES`, which is not a privileged intent: a bot reads the words of its own direct
// messages without one), keeps the connection with heartbeats whose answers it counts, resumes a dropped session where
// it left off, starts a fresh one when Discord refuses the old, and comes back with a growing wait. The token is sent
// only in Identify and Resume, and never appears in anything said about the connection.

/** Discord's Gateway opcodes that hubnx Agent speaks or hears. */
const opcodes = { dispatch: 0, heartbeat: 1, identify: 2, resume: 6, reconnect: 7, invalidSession: 9, hello: 10, heartbeatAcknowledged: 11 } as const;

/** Intents: bit 12, the messages in the bot's direct-message chats. Nothing else is asked for. */
export const directMessagesIntent = 1 << 12;

/** Closes where Discord says to give up: the token is refused, or what hubnx Agent asked for isn't allowed. Retrying can't help. */
const fatalCloseWords: Record<number, string> = {
  4004: "Discord refused the bot's token: check it on the Bot page of the developer portal (it may have been reset), then connect again.",
  4010: "Discord refused hubnx Agent's connection (an invalid shard). Please send the log with feedback.",
  4011: "Discord says this bot needs sharding, which only very large bots do. Please send the log with feedback.",
  4012: "Discord no longer accepts the version of its Gateway that hubnx Agent speaks: update hubnx Agent.",
  4013: "Discord refused the kinds of events hubnx Agent asked for. Please send the log with feedback.",
  4014: "Discord says the bot isn't allowed the kinds of events hubnx Agent asked for. Please send the log with feedback.",
};
/** Closes after which the old session can't be resumed: the sequence was wrong, or the session timed out. */
const sessionLostCodes = new Set([4007, 4009]);
/** The close hubnx Agent starts itself to reconnect: any code but 1000 or 1001 keeps the session open to resume. */
const reconnectingClose = 4000;

export type GatewayEvents = {
  /** An event Discord sent (READY, RESUMED, MESSAGE_CREATE, INTERACTION_CREATE, …), in the order it came. */
  readonly onDispatch: (name: string, data: unknown) => void;
  /** Whether the connection is ready to carry events: false while it is down. */
  readonly onConnection: (connected: boolean) => void;
  /** Something the person must see outside Discord, in plain words (a refused token). */
  readonly onProblem: (text: string) => void;
};

export type GatewayOptions = GatewayEvents & {
  readonly token: string;
  /** Where to connect for a fresh session (REST's `/gateway/bot`). */
  readonly address: () => Promise<string>;
  readonly intents: number;
  readonly random?: () => number;
  /** For tests: the waits before coming back (the first, doubling to `maxMs`) and after Discord says the session is invalid. */
  readonly timing?: { readonly backoffBaseMs: number; readonly backoffMaxMs: number; readonly invalidSessionWaitMs: () => number };
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export type DiscordGateway = {
  /** Connects, and keeps connected until `stop`: drops come back on their own. Returns at once; `onConnection` says when it's up. */
  start(): void;
  connected(): boolean;
  stop(): Promise<void>;
};

type Payload = { readonly op: number; readonly d: unknown; readonly s?: number | null; readonly t?: string | null };

export function discordGateway(options: GatewayOptions): DiscordGateway {
  const random = options.random ?? Math.random;
  const timing = options.timing ?? { backoffBaseMs: 1_000, backoffMaxMs: 60_000, invalidSessionWaitMs: () => 1_000 + random() * 4_000 };
  const sleep = options.sleep ?? ((ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  }));
  const stopping = new AbortController();
  // What lets a dropped connection resume: Discord's session and the last event heard of it.
  let session: { readonly id: string; readonly address: string } | null = null;
  let sequence: number | null = null;
  let ready = false;
  let running: Promise<void> | null = null;
  // Ends the connection now open, for `stop`.
  let leaveNow: ((how: { readonly code: number }) => void) | null = null;
  // Failed connections in a row, for the wait before the next; a connection that got as far as READY or RESUMED clears it.
  let failures = 0;

  const setReady = (value: boolean) => {
    if (ready === value) return;
    ready = value;
    options.onConnection(value);
  };

  /** One connection, from opening to its end: resolves with how it ended. */
  async function connectOnce(): Promise<{ readonly code: number; readonly waitMs?: number }> {
    let address: string;
    try {
      address = session?.address ?? (await options.address());
    } catch {
      return { code: 0 };
    }
    if (stopping.signal.aborted) return { code: 1000 };
    const ended = Promise.withResolvers<{ readonly code: number; readonly waitMs?: number }>();
    const url = new URL(address);
    url.searchParams.set("v", "10");
    url.searchParams.set("encoding", "json");
    const ws = new WebSocket(url);
    let heartbeat: ReturnType<typeof setTimeout> | null = null;
    // Whether Discord has answered the last heartbeat: one that never is means the connection is dead though it looks open.
    let acknowledged = true;
    const leave = (how: { readonly code: number; readonly waitMs?: number }) => {
      if (heartbeat) clearTimeout(heartbeat);
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      // Closed from here when Discord didn't (a dead connection, or one it asked to leave): the session stays resumable.
      try {
        ws.close(how.code === 1000 ? 1000 : reconnectingClose);
      } catch {
        // Already closed.
      }
      leaveNow = null;
      ended.resolve(how);
    };
    leaveNow = leave;
    const send = (payload: { readonly op: number; readonly d: unknown }) => {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // The socket closed under us: its close event says so.
      }
    };

    function beat(interval: number): void {
      if (!acknowledged) return leave({ code: reconnectingClose });
      acknowledged = false;
      send({ op: opcodes.heartbeat, d: sequence });
      heartbeat = setTimeout(() => beat(interval), interval);
    }

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let payload: Payload;
      try {
        payload = JSON.parse(event.data) as Payload;
      } catch {
        return;
      }
      if (typeof payload.s === "number") sequence = payload.s;
      switch (payload.op) {
        case opcodes.hello: {
          const interval = (payload.d as { heartbeat_interval: number }).heartbeat_interval;
          // The first beat after a random part of the interval, so every bot Discord serves doesn't beat at once.
          heartbeat = setTimeout(() => beat(interval), interval * random());
          if (session !== null && sequence !== null) send({ op: opcodes.resume, d: { token: options.token, session_id: session.id, seq: sequence } });
          else send({ op: opcodes.identify, d: { token: options.token, intents: options.intents, properties: { os: process.platform, browser: "hubnx-agent", device: "hubnx-agent" } } });
          return;
        }
        case opcodes.heartbeatAcknowledged:
          acknowledged = true;
          return;
        case opcodes.heartbeat:
          send({ op: opcodes.heartbeat, d: sequence });
          return;
        case opcodes.reconnect:
          return leave({ code: reconnectingClose });
        case opcodes.invalidSession:
          // `d` says whether the session could still be resumed; either way, Discord asks to wait a moment first.
          if (payload.d !== true) {
            session = null;
            sequence = null;
          }
          return leave({ code: reconnectingClose, waitMs: timing.invalidSessionWaitMs() });
        case opcodes.dispatch: {
          const name = payload.t ?? "";
          if (name === "READY") {
            const data = payload.d as { session_id: string; resume_gateway_url: string };
            session = { id: data.session_id, address: data.resume_gateway_url };
            failures = 0;
            setReady(true);
          } else if (name === "RESUMED") {
            failures = 0;
            setReady(true);
          }
          options.onDispatch(name, payload.d);
        }
      }
    };
    ws.onclose = (event) => leave({ code: event.code });
    // An error is always followed by a close, which says how it ended.
    ws.onerror = () => undefined;
    return ended.promise;
  }

  async function run(): Promise<void> {
    while (!stopping.signal.aborted) {
      const ended = await connectOnce();
      setReady(false);
      if (stopping.signal.aborted) return;
      const fatal = fatalCloseWords[ended.code];
      if (fatal) {
        options.onProblem(fatal);
        return;
      }
      if (sessionLostCodes.has(ended.code)) {
        session = null;
        sequence = null;
      }
      failures++;
      // Doubling, with up to half of it taken off at random so bots don't come back together after Discord's own trouble.
      const wait = ended.waitMs ?? Math.min(timing.backoffMaxMs, timing.backoffBaseMs * 2 ** (failures - 1)) * (0.5 + random() / 2);
      await sleep(wait, stopping.signal);
    }
  }

  return {
    start(): void {
      running ??= run();
    },
    connected: () => ready,
    async stop(): Promise<void> {
      stopping.abort();
      leaveNow?.({ code: 1000 });
      await running;
      setReady(false);
    },
  };
}
