// Keys and sign-ins kept in the system keychain, read only by the providers, never given to the model or a
// tool (docs/port/asks-first.md). macOS first, through Apple's own `security` command, so no package holds
// them.
//
// A value is written as hex through `security -i`, which reads its commands from standard input: never in a
// command line other processes can list, and never through `-w`'s password prompt, which reads with
// getpass(), cuts anything past 128 characters without an error (an OpenAI key or a ChatGPT token is
// longer), and reads the terminal instead of stdin when there is one (step 3's review, 2026-11-13). A
// 301-character value round-tripped exactly this way on this Mac.

import { execFile } from "node:child_process";

export type SecretStore = {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
};

/** Runs a command with input on stdin; resolves with its exit code and output. Injected by tests. */
export type CommandRunner = (command: string, args: readonly string[], stdin: string) => Promise<{ code: number; stdout: string; stderr: string }>;

const notFound = 44; // `security`'s exit code for an item that isn't there
// `security -i` reads each command into a 4,096-byte line and runs whatever passes it as a second command:
// an over-long value is stored cut short and its tail echoed in an error (the second review, from Apple's
// source, 2026-11-13). Hex doubles a value's length, so a value must stay under about 2,000 bytes.
const longestCommand = 4_000;
// Names go into `security -i`'s command stream, so they're kept to letters, digits and a few marks: a space
// or a line break could start another command.
const plainName = /^[A-Za-z0-9._-]{1,100}$/;

export function macKeychain(options: { readonly service?: string; readonly run?: CommandRunner } = {}): SecretStore {
  // A name the person never reads, kept to the plain characters `security -i` takes (no space).
  const service = options.service ?? "hubnx-agent";
  const run = options.run ?? runCommand;
  // `security` can echo what it was given; long runs of hex (a value's bytes) are masked out of any error.
  const fail = (action: string, stderr: string) => new Error(`The keychain couldn't ${action}: ${stderr.replace(/[0-9a-f]{16,}/gi, "[hidden]").trim() || "no reason given"}`);
  const checked = (name: string) => {
    if (!plainName.test(name) || !plainName.test(service)) throw new Error(`A keychain name may hold only letters, digits, dots, dashes and underscores: ${JSON.stringify(name)}`);
    return name;
  };
  return {
    async get(name) {
      const result = await run("/usr/bin/security", ["find-generic-password", "-s", service, "-a", checked(name), "-w"], "");
      if (result.code === notFound) return null;
      if (result.code !== 0) throw fail(`read ${name}`, result.stderr);
      return result.stdout.replace(/\n$/, "");
    },
    async set(name, value) {
      // `find-generic-password -w` prints a value as hex if any byte isn't printable plain text (a tab, a
      // line break, an accent, an emoji), so it wouldn't read back the same (the third review, from Apple's
      // source). Keys and tokens are plain text; anything else is encoded by its caller first.
      if (!/^[\x20-\x7e]*$/.test(value)) throw new Error("A secret must be printable plain text (letters, digits, punctuation, spaces); encode anything else first");
      const hex = Buffer.from(value, "utf8").toString("hex");
      const command = `add-generic-password -U -s ${service} -a ${checked(name)} -X ${hex}\n`;
      if (command.length > longestCommand) throw new Error(`A ${Buffer.byteLength(value)}-byte secret is too long for one keychain item (about 1,950 bytes at most); store it in parts`);
      const result = await run("/usr/bin/security", ["-i"], command);
      // `security -i` exits 0 even when a command fails; its complaint is on stderr.
      if (result.code !== 0 || result.stderr.trim() !== "") throw fail(`save ${name}`, result.stderr);
    },
    async delete(name) {
      const result = await run("/usr/bin/security", ["delete-generic-password", "-s", service, "-a", checked(name)], "");
      if (result.code !== 0 && result.code !== notFound) throw fail(`delete ${name}`, result.stderr);
    },
  };
}

function runCommand(command: string, args: readonly string[], stdin: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // A keychain that waits on a prompt nobody sees must not hang hubnx Agent.
    const child = execFile(command, [...args], { encoding: "utf8", timeout: 15_000 }, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr });
      // A non-zero exit carries its number; a command that couldn't start, or was killed, is a real failure.
      const exitCode = (error as { code?: unknown }).code;
      if (typeof exitCode === "number") return resolve({ code: exitCode, stdout, stderr });
      reject(error);
    });
    child.stdin?.end(stdin);
  });
}

// Keys and tokens by their published prefixes and shapes. Masked in what's shown, so a log read over someone's
// shoulder or pasted into a support request doesn't carry one; an imported line that holds one starts unticked.
const secretPatterns: readonly RegExp[] = [
  /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  // A Telegram bot token: the bot's number, a colon, 35 characters.
  /\b\d{6,12}:[A-Za-z0-9_-]{30,}/g,
  // A Discord bot token: the bot's id in base64, a time, a signature, joined by dots.
  /\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/g,
  // Groq's and xAI's keys, routes hubnx Agent has.
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bxai-[A-Za-z0-9]{20,}/g,
  // A value written after its name, quoted or not: "password: hunter2", "my password is hunter2", "api_key": "…".
  /(["']?\b(?:password|passwd|passcode|api[_ -]?key|secret|token|access[_ -]?key)\b["']?(?:\s*[:=]\s*|\s+is\s+))["']?[^\s"',}]{4,}["']?/gi,
  // A password or PIN given with a number in it: "PIN 4821", "PIN is 4821", "password hunter22".
  /\b((?:password|passwd|passcode|pin)(?:\s+is)?\s+)["']?(?=[^\s"']*\d)[^\s"']{4,}["']?/gi,
  // A long run of letters and digits named as a key or token, whatever its maker (Mistral's have no prefix).
  /(\b(?:key|token|secret)\b[^A-Za-z0-9\n]{0,12}(?:is\s+)?)(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}/gi,
];

export function maskSecrets(text: string): string {
  // A named value keeps its name ("password: [a key, hidden]"), so what was there can still be read.
  return secretPatterns.reduce((masked, pattern) => masked.replace(pattern, (_match, name?: string) => `${typeof name === "string" ? name : ""}[a key, hidden]`), text);
}
