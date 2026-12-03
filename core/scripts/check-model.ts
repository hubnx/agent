// A live call through one route: a question that needs a tool, the tool's answer, and the final reply.
// It proves a route works end to end and shows what the service really streams.
//
//   pnpm check:model ollama qwen3.5:4b
//   SUREHAND_API_KEY=… pnpm check:model openrouter <model>
//   SUREHAND_API_KEY=… pnpm check:model anthropic claude-haiku-5-5
//   pnpm check:model chatgpt gpt-6.1-sol      (signs in with ChatGPT in the browser first)
//
// The key comes from the environment for v0's checks only; the app keeps keys and sign-ins in the system
// keychain (roadmap step 3). Nothing secret is printed or saved: the ChatGPT sign-in lasts for this run only.

import { execFile } from "node:child_process";
import {
  chatGPTSession,
  credentialNeeded,
  isModelRoute,
  modelRoutes,
  newHostId,
  providerFor,
  signInWithChatGPT,
  type Message,
  type ModelEvent,
  type RouteCredential,
  type ToolSpec,
} from "../src/models/index.ts";

const [route, model] = process.argv.slice(2);
if (!route || !model || !isModelRoute(route)) {
  console.error(`usage: check-model <${modelRoutes.join("|")}> <model>`);
  process.exit(64);
}
async function credentialFor(kind: RouteCredential["kind"]): Promise<RouteCredential> {
  if (kind === "none") return { kind };
  if (kind === "api_key") {
    const apiKey = process.env.SUREHAND_API_KEY;
    if (!apiKey) {
      console.error(`check-model: ${route} needs SUREHAND_API_KEY`);
      process.exit(64);
    }
    return { kind, apiKey };
  }
  const credential = await signInWithChatGPT({
    hostId: newHostId(),
    appName: "hubnx Agent",
    openBrowser: async (url) => {
      console.log("check-model: opening your browser to sign in with ChatGPT");
      execFile(process.platform === "darwin" ? "open" : "xdg-open", [url]);
    },
  });
  return { kind, session: chatGPTSession(credential, { save: async () => undefined }) };
}
const provider = providerFor(route, await credentialFor(credentialNeeded(route)));

const clock: ToolSpec = {
  name: "current_time",
  description: "The current date and time in a given IANA time zone, such as Europe/Paris.",
  inputSchema: { type: "object", properties: { timeZone: { type: "string" } }, required: ["timeZone"] },
};
const messages: Message[] = [{ role: "user", content: [{ type: "text", text: "What time is it in Paris right now? Use the tool." }] }];

async function turn(): Promise<ModelEvent[]> {
  const started = Date.now();
  const events: ModelEvent[] = [];
  for await (const event of provider.stream({ model: model!, system: "You are hubnx Agent, a careful personal agent.", messages, tools: [clock], maxOutputTokens: 400 })) {
    if (event.type === "text") process.stdout.write(event.delta);
    events.push(event);
  }
  const done = events.find((event) => event.type === "done");
  console.log(`\n[${((Date.now() - started) / 1000).toFixed(1)} s] ${JSON.stringify(events.filter((event) => event.type !== "text"))}`);
  if (!done) throw new Error("check-model: the turn ended without a done event");
  return events;
}

const first = await turn();
const calls = first.flatMap((event) => (event.type === "tool_call" ? [event.call] : []));
if (calls.length === 0) {
  console.error("check-model: FAILED: the model answered without calling the tool");
  process.exit(1);
}
const firstDone = first.find((event) => event.type === "done");
messages.push({
  role: "assistant",
  text: first.flatMap((event) => (event.type === "text" ? [event.delta] : [])).join(""),
  toolCalls: calls,
  ...(firstDone?.replay ? { replay: firstDone.replay } : {}),
});
for (const call of calls) {
  const timeZone = (call.input as { timeZone?: string }).timeZone ?? "Europe/Paris";
  const output = new Date().toLocaleString("en-GB", { timeZone, dateStyle: "full", timeStyle: "short" });
  messages.push({ role: "tool", toolCallId: call.id, toolName: call.name, output, outcome: "succeeded" });
}
await turn();
console.log(`check-model: ${provider.displayName} passed`);
