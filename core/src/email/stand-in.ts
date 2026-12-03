// Stand-in mail servers on this computer for tests and the app's checks (docs/decisions/v1-step5.md › 6): never a real
// mailbox. The IMAP one speaks the part of the protocol ImapFlow uses (LOGIN, LIST, LSUB, SELECT/EXAMINE, UID SEARCH,
// UID FETCH, APPEND, NOOP, LOGOUT), over plain TCP on 127.0.0.1; the SMTP one signs in and records each message sent.
// What a check reads back: what was fetched with or without marking it read, what was appended, what was sent.

import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

export type StandInMessage = { readonly uid: number; readonly folder: string; flags: Set<string>; readonly internalDate: Date; readonly raw: string };

type Folder = { readonly name: string; readonly specialUse: string | null };

export async function standInImap(options: { readonly user: string; readonly password: string; readonly messages?: readonly { readonly folder?: string; readonly raw: string; readonly date?: Date; readonly seen?: boolean }[]; readonly refuse?: string }) {
  const folders: Folder[] = [
    { name: "INBOX", specialUse: null },
    { name: "Sent", specialUse: "\\Sent" },
    { name: "Drafts", specialUse: "\\Drafts" },
    { name: "Archive", specialUse: "\\Archive" },
  ];
  const messages: StandInMessage[] = [];
  let nextUid = 1;
  const add = (folder: string, raw: string, date = new Date(), seen = false) => {
    const message = { uid: nextUid++, folder, flags: new Set(seen ? ["\\Seen"] : []), internalDate: date, raw: raw.replace(/\r?\n/g, "\r\n") };
    messages.push(message);
    return message;
  };
  for (const message of options.messages ?? []) add(message.folder ?? "INBOX", message.raw, message.date, message.seen);
  const log: string[] = [];
  const sockets = new Set<Socket>();

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = Buffer.alloc(0);
    let selected: string | null = null;
    let readOnly = false;
    let signedIn = false;
    // A command waiting for its literal's bytes ({n}), with what came before them.
    let pending: { readonly head: string; readonly length: number } | null = null;
    const send = (line: string): void => void socket.write(`${line}\r\n`);
    send("* OK [CAPABILITY IMAP4rev1 SPECIAL-USE LITERAL+] hubnx Agent stand-in ready");

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (pending) {
          if (buffer.length < pending.length) return;
          const literal = buffer.subarray(0, pending.length).toString("utf8");
          buffer = buffer.subarray(pending.length);
          const end = buffer.indexOf("\r\n");
          if (end === -1) return;
          const rest = buffer.subarray(0, end).toString("utf8");
          buffer = buffer.subarray(end + 2);
          const head = pending.head;
          pending = null;
          handle(`${head}\u0000LITERAL\u0000${rest}`, literal);
          continue;
        }
        const end = buffer.indexOf("\r\n");
        if (end === -1) return;
        const line = buffer.subarray(0, end).toString("utf8");
        buffer = buffer.subarray(end + 2);
        const literal = /\{(\d+)(\+?)\}$/.exec(line);
        if (literal) {
          pending = { head: line.slice(0, literal.index), length: Number(literal[1]) };
          if (literal[2] !== "+") send("+ go ahead");
          continue;
        }
        handle(line, null);
      }
    });

    function handle(line: string, literal: string | null): void {
      const [tag, ...words] = tokens(line.replace("\u0000LITERAL\u0000", " \u0000 "));
      if (!tag) return;
      const command = words[0]?.toUpperCase() ?? "";
      const uid = command === "UID";
      const name = uid ? `UID ${words[1]?.toUpperCase() ?? ""}` : command;
      const args = words.slice(uid ? 2 : 1);
      log.push(`${name} ${name === "LOGIN" ? "***" : args.join(" ")}`.trim());
      const ok = (text = `${name} completed`) => send(`${tag} OK ${text}`);
      if (!signedIn && !["CAPABILITY", "NOOP", "LOGIN", "LOGOUT"].includes(name)) return send(`${tag} NO Sign in first`);
      switch (name) {
        case "CAPABILITY":
          send("* CAPABILITY IMAP4rev1 SPECIAL-USE LITERAL+");
          return ok();
        case "NOOP":
          return ok();
        case "LOGOUT":
          send("* BYE Logging out");
          ok();
          socket.end();
          return;
        case "LOGIN": {
          if (options.refuse) return send(`${tag} NO [AUTHENTICATIONFAILED] ${options.refuse}`);
          if (unquote(args[0] ?? "") !== options.user || unquote(args[1] ?? "") !== options.password) return send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
          signedIn = true;
          return ok("[CAPABILITY IMAP4rev1 SPECIAL-USE LITERAL+] Signed in");
        }
        case "LIST":
        case "LSUB":
          // An empty pattern asks only for the separator, as a real server answers it (RFC 3501 › 6.3.8).
          if (unquote(args[1] ?? "") === "") send(`* ${name} (\\Noselect) "/" ""`);
          else for (const folder of folders) send(`* ${name} (\\HasNoChildren${folder.specialUse ? ` ${folder.specialUse}` : ""}) "/" ${quote(folder.name)}`);
          return ok();
        case "SELECT":
        case "EXAMINE": {
          const folder = folders.find((each) => each.name.toUpperCase() === unquote(args[0] ?? "").toUpperCase());
          if (!folder) return send(`${tag} NO No such folder`);
          selected = folder.name;
          readOnly = name === "EXAMINE";
          const here = messages.filter((message) => message.folder === selected);
          send("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)");
          send(`* ${here.length} EXISTS`);
          send("* 0 RECENT");
          send("* OK [UIDVALIDITY 1] UIDs valid");
          send(`* OK [UIDNEXT ${nextUid}] Predicted next UID`);
          return ok(`[${readOnly ? "READ-ONLY" : "READ-WRITE"}] ${name} completed`);
        }
        case "UID SEARCH": {
          if (!selected) return send(`${tag} BAD No folder selected`);
          const here = messages.filter((message) => message.folder === selected);
          const found = here.filter((message) => matches(message, [...args]));
          send(`* SEARCH${found.map((message) => ` ${message.uid}`).join("")}`);
          return ok();
        }
        case "UID FETCH": {
          if (!selected) return send(`${tag} BAD No folder selected`);
          const here = messages.filter((message) => message.folder === selected);
          const wanted = inSet(args[0] ?? "", here.map((message) => message.uid));
          const items = args.slice(1).join(" ").replace(/^\(|\)$/g, "").toUpperCase();
          for (const message of here.filter((each) => wanted.has(each.uid))) {
            const sequence = here.indexOf(message) + 1;
            const parts = [`UID ${message.uid}`];
            // A body fetched without PEEK marks the message read, as a real server does: the check sees it.
            if (/BODY\[\]/.test(items) && !/BODY\.PEEK/.test(items) && !readOnly) message.flags.add("\\Seen");
            if (items.includes("FLAGS")) parts.push(`FLAGS (${[...message.flags].join(" ")})`);
            if (items.includes("INTERNALDATE")) parts.push(`INTERNALDATE "${imapDate(message.internalDate)}"`);
            if (items.includes("RFC822.SIZE")) parts.push(`RFC822.SIZE ${Buffer.byteLength(message.raw)}`);
            if (items.includes("ENVELOPE")) parts.push(`ENVELOPE ${envelope(message.raw)}`);
            const partial = /BODY(?:\.PEEK)?\[\]<(\d+)\.(\d+)>/.exec(items);
            if (partial) {
              const bytes = Buffer.from(message.raw).subarray(Number(partial[1]), Number(partial[1]) + Number(partial[2]));
              parts.push(`BODY[]<${partial[1]}> {${bytes.length}}\r\n${bytes.toString("utf8")}`);
            } else if (/BODY(\.PEEK)?\[\]/.test(items)) parts.push(`BODY[] {${Buffer.byteLength(message.raw)}}\r\n${message.raw}`);
            send(`* ${sequence} FETCH (${parts.join(" ")})`);
          }
          return ok();
        }
        case "APPEND": {
          const folder = folders.find((each) => each.name.toUpperCase() === unquote(args[0] ?? "").toUpperCase());
          if (!folder || literal === null) return send(`${tag} NO Can't append there`);
          const flags = /\(([^)]*)\)/.exec(args.slice(1).join(" "))?.[1]?.split(/\s+/).filter(Boolean) ?? [];
          const appended = add(folder.name, literal, new Date(), flags.includes("\\Seen"));
          for (const flag of flags) appended.flags.add(flag);
          return ok(`[APPENDUID 1 ${appended.uid}] APPEND completed`);
        }
        case "CLOSE":
          selected = null;
          return ok();
        default:
          return send(`${tag} BAD Not understood here`);
      }
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    host: "127.0.0.1",
    port,
    messages,
    log,
    add,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A stand-in SMTP server: signs in, and records each message's envelope and text exactly as sent. */
export async function standInSmtp(options: { readonly user: string; readonly password: string; readonly refuseRecipients?: readonly string[] }) {
  const sent: { readonly from: string; readonly to: readonly string[]; readonly data: string }[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    let from = "";
    let to: string[] = [];
    let data: string[] | null = null;
    let awaiting: "login_user" | "login_password" | null = null;
    let loginUser = "";
    const send = (line: string) => socket.write(`${line}\r\n`);
    const signIn = (user: string, password: string) => send(user === options.user && password === options.password ? "235 2.7.0 Signed in" : "535 5.7.8 Username and Password not accepted");
    send("220 standin.local ESMTP hubnx Agent stand-in");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let end: number;
      while ((end = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === ".") {
            sent.push({ from, to, data: data.join("\r\n") });
            data = null;
            send("250 2.0.0 Queued");
          } else data.push(line.startsWith("..") ? line.slice(1) : line);
          continue;
        }
        if (awaiting === "login_user") {
          loginUser = Buffer.from(line, "base64").toString("utf8");
          awaiting = "login_password";
          send(`334 ${Buffer.from("Password:").toString("base64")}`);
          continue;
        }
        if (awaiting === "login_password") {
          awaiting = null;
          signIn(loginUser, Buffer.from(line, "base64").toString("utf8"));
          continue;
        }
        const [verb, ...rest] = line.split(" ");
        switch (verb?.toUpperCase()) {
          case "EHLO":
          case "HELO":
            send("250-standin.local");
            send("250-AUTH PLAIN LOGIN");
            send("250 8BITMIME");
            break;
          case "AUTH": {
            const [mechanism, initial] = rest;
            if (mechanism?.toUpperCase() === "PLAIN" && initial) {
              const [, user, password] = Buffer.from(initial, "base64").toString("utf8").split("\u0000");
              signIn(user ?? "", password ?? "");
            } else if (mechanism?.toUpperCase() === "LOGIN") {
              awaiting = "login_user";
              send(`334 ${Buffer.from("Username:").toString("base64")}`);
            } else send("504 5.5.4 Unrecognised mechanism");
            break;
          }
          case "MAIL":
            from = /<([^>]*)>/.exec(line)?.[1] ?? "";
            to = [];
            send("250 2.1.0 OK");
            break;
          case "RCPT": {
            const recipient = /<([^>]*)>/.exec(line)?.[1] ?? "";
            if (options.refuseRecipients?.includes(recipient)) {
              send("550 5.1.1 No such user here");
              break;
            }
            to.push(recipient);
            send("250 2.1.5 OK");
            break;
          }
          case "DATA":
            data = [];
            send("354 Go ahead");
            break;
          case "RSET":
            from = "";
            to = [];
            send("250 2.0.0 OK");
            break;
          case "NOOP":
            send("250 2.0.0 OK");
            break;
          case "QUIT":
            send("221 2.0.0 Bye");
            socket.end();
            break;
          default:
            send("502 5.5.2 Not understood");
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    sent,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A command line's words: atoms, quoted strings (kept quoted), parenthesised lists as one word. */
function tokens(line: string): string[] {
  const out: string[] = [];
  let at = 0;
  while (at < line.length) {
    if (line[at] === " ") {
      at++;
      continue;
    }
    if (line[at] === '"') {
      let end = at + 1;
      while (end < line.length && line[end] !== '"') end += line[end] === "\\" ? 2 : 1;
      out.push(line.slice(at, end + 1));
      at = end + 1;
      continue;
    }
    if (line[at] === "(") {
      let depth = 0;
      let end = at;
      for (; end < line.length; end++) {
        if (line[end] === "(") depth++;
        if (line[end] === ")" && --depth === 0) break;
      }
      out.push(line.slice(at, end + 1));
      at = end + 1;
      continue;
    }
    const end = line.indexOf(" ", at);
    out.push(line.slice(at, end === -1 ? undefined : end));
    at = end === -1 ? line.length : end;
  }
  return out;
}

function unquote(word: string): string {
  return word.startsWith('"') ? word.slice(1, -1).replace(/\\(.)/g, "$1") : word;
}

function quote(text: string): string {
  return /^[\x20-\x7e]*$/.test(text) ? `"${text.replace(/["\\]/g, "\\$&")}"` : `{${Buffer.byteLength(text)}}\r\n${text}`;
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function imapDate(date: Date): string {
  return `${String(date.getUTCDate()).padStart(2, "0")}-${months[date.getUTCMonth()]}-${date.getUTCFullYear()} ${date.toISOString().slice(11, 19)} +0000`;
}

function searchDate(word: string): Date {
  const [day, month, year] = unquote(word).split("-");
  return new Date(Date.UTC(Number(year), months.indexOf(month ?? ""), Number(day)));
}

function header(raw: string, name: string): string | null {
  const head = raw.split("\r\n\r\n")[0] ?? "";
  const unfolded = head.replace(/\r\n[ \t]+/g, " ");
  return new RegExp(`^${name}:\\s*(.*)$`, "im").exec(unfolded)?.[1]?.trim() ?? null;
}

function addresses(value: string | null): string {
  if (!value) return "NIL";
  const list = value.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const angled = /^(.*?)<([^>]+)>$/.exec(part);
    const name = angled ? angled[1]!.trim().replace(/^"|"$/g, "") : "";
    const address = (angled ? angled[2]! : part).trim();
    const [mailbox, host] = address.split("@");
    return `(${name ? quote(name) : "NIL"} NIL ${quote(mailbox ?? "")} ${quote(host ?? "")})`;
  });
  return list.length === 0 ? "NIL" : `(${list.join("")})`;
}

function nilOr(value: string | null): string {
  return value === null ? "NIL" : quote(value);
}

function envelope(raw: string): string {
  const from = addresses(header(raw, "From"));
  return `(${nilOr(header(raw, "Date"))} ${nilOr(header(raw, "Subject"))} ${from} ${from} ${addresses(header(raw, "Reply-To") ?? header(raw, "From"))} ${addresses(header(raw, "To"))} ${addresses(header(raw, "Cc"))} NIL ${nilOr(header(raw, "In-Reply-To"))} ${nilOr(header(raw, "Message-ID"))})`;
}

function inSet(set: string, all: readonly number[]): Set<number> {
  const out = new Set<number>();
  const highest = Math.max(0, ...all);
  for (const part of set.split(",")) {
    const [low, high] = part.split(":").map((each) => (each === "*" ? highest : Number(each)));
    for (let each = low!; each <= (high ?? low!); each++) out.add(each);
  }
  return out;
}

/** The search keys ImapFlow sends for list and search: enough of RFC 3501's to answer them. */
function matches(message: StandInMessage, keys: string[]): boolean {
  const text = (value: string | null) => (value ?? "").toLowerCase();
  const next = (): boolean => {
    const key = keys.shift()?.toUpperCase();
    switch (key) {
      case undefined:
      case "ALL":
        return true;
      case "SINCE":
        return message.internalDate >= searchDate(keys.shift() ?? "");
      case "BEFORE":
        return message.internalDate < searchDate(keys.shift() ?? "");
      case "UNSEEN":
        return !message.flags.has("\\Seen");
      case "SEEN":
        return message.flags.has("\\Seen");
      case "FROM":
        return text(header(message.raw, "From")).includes(unquote(keys.shift() ?? "").toLowerCase());
      case "TO":
        return text(header(message.raw, "To")).includes(unquote(keys.shift() ?? "").toLowerCase());
      case "SUBJECT":
        return text(header(message.raw, "Subject")).includes(unquote(keys.shift() ?? "").toLowerCase());
      case "TEXT":
      case "BODY":
        return message.raw.toLowerCase().includes(unquote(keys.shift() ?? "").toLowerCase());
      case "OR": {
        const first = next();
        const second = next();
        return first || second;
      }
      case "NOT":
        return !next();
      case "UID":
        return inSet(keys.shift() ?? "", [message.uid]).has(message.uid);
      default:
        if (key.startsWith("(")) {
          const inner = tokens(key.slice(1, -1));
          const saved = keys.splice(0, keys.length, ...inner);
          let all = true;
          while (keys.length > 0) all = next() && all;
          keys.splice(0, keys.length, ...saved);
          return all;
        }
        return true;
    }
  };
  let all = true;
  while (keys.length > 0) all = next() && all;
  return all;
}
