// The hidden question at a real terminal (the Telegram review, finding 1: the old one showed the token in full).
// macOS's `script` gives the question a terminal of its own, as a person's would be.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const asking = fileURLToPath(new URL("./testing/hidden-ask.ts", import.meta.url));

describe.runIf(process.platform === "darwin")("a hidden question", () => {
  it("shows none of what's typed, and reads it right, a correction included (finding 1)", async () => {
    const token = "123456:SECRETTOKENabcdefghijklmnop";
    // Through plain pipes: `script` refuses the sockets Node gives a child for its input and output.
    const child = spawn("/bin/bash", ["-c", 'set -o pipefail; cat | script -q /dev/null "$0" "$1" | cat', process.execPath, asking], { env: { ...process.env, EXPECTED: token }, stdio: ["pipe", "pipe", "pipe"] });
    let shown = "";
    child.stdout.on("data", (chunk: Buffer) => (shown += chunk.toString("utf8")));
    const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
    for (const started = Date.now(); !shown.includes("gave you:") && Date.now() - started < 10_000; ) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(shown).toContain("Paste the token BotFather gave you:");
    // Typed with a slip ("x", then Backspace), then Return.
    child.stdin.end(`${token.slice(0, 13)}x\u007f${token.slice(13)}\r`);
    expect(await ended).toBe(0);
    expect(shown).toContain("[read right]");
    expect(shown).not.toContain("SECRET");
    expect(shown).not.toContain("abcdefgh");
  }, 20_000);
});
