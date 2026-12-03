// Questions at the terminal, one module so the hidden kind can be tested under a real terminal (ask.test.ts).

import { createInterface } from "node:readline/promises";

/** A question at the terminal; `hidden` reads the keys typed one by one and shows none of them (keys, tokens). */
export async function ask(question: string, options: { readonly hidden?: boolean } = {}): Promise<string> {
  if (!options.hidden || !process.stdin.isTTY) {
    const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
    const answer = await lines.question(question);
    lines.close();
    return answer.trim();
  }
  // Raw keys, nothing echoed: readline's echo can't be switched off reliably (the Telegram review: it showed the
  // token in full).
  process.stdout.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  try {
    return await new Promise<string>((resolve, reject) => {
      let typed = "";
      const onData = (chunk: Buffer) => {
        for (const character of chunk.toString("utf8")) {
          if (character === "\r" || character === "\n") {
            process.stdin.off("data", onData);
            process.stdout.write("\n");
            resolve(typed.trim());
            return;
          }
          if (character === "\u0003") {
            process.stdin.off("data", onData);
            process.stdout.write("\n");
            reject(new Error("Stopped."));
            return;
          }
          if (character === "\u007f" || character === "\b") typed = typed.slice(0, -1);
          else typed += character;
        }
      };
      process.stdin.on("data", onData);
    });
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }
}

/** Text pasted at the terminal, many lines, until a line that says only END (or Ctrl-D). */
export async function readPasted(): Promise<string> {
  const lines = createInterface({ input: process.stdin, terminal: false });
  const pasted: string[] = [];
  for await (const line of lines) {
    if (line.trim() === "END") break;
    pasted.push(line);
  }
  lines.close();
  return pasted.join("\n");
}
