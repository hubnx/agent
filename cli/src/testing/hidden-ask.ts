// Run by ask.test.ts under a real terminal: asks as `surehand telegram connect` does, then says only whether what
// was read is what the test typed (never the value itself).
import { ask } from "../ask.ts";

const got = await ask("Paste the token BotFather gave you: ", { hidden: true });
process.stdout.write(got === process.env["EXPECTED"] ? "[read right]\n" : `[read wrong: ${got.length} characters]\n`);
