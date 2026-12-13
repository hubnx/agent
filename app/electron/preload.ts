// The window's one bridge (src/shared/protocol.ts › SurehandBridge): requests to the core over the port the main
// process hands this preload, and a few asks of the main process itself. The page gets functions, never the port,
// Electron or Node.
import { contextBridge, ipcRenderer } from "electron";
import { clockArgument, ipcChannels, isClockStyle, type CoreState, type SurehandBridge, type ToWindow, type UpdateLine, type WindowCall } from "../src/shared/protocol.ts";
import { words } from "../src/shared/words.ts";

let port: MessagePort | null = null;
let nextCall = 1;
const answers = new Map<number, { resolve(value: unknown): void; reject(reason: Error): void }>();
const listeners: ((event: Exclude<ToWindow, { type: "answer" | "refused" }>) => void)[] = [];
// Asked before the first port arrived: sent as soon as it does.
const queued: WindowCall[] = [];
// Why there's no core to ask (it's starting again, or it ended): a request is refused at once, never left hanging,
// so the page keeps what the person typed (step 1's review, finding 1).
let gone: string | null = null;

ipcRenderer.on(ipcChannels.coreState, (_event, state: CoreState) => {
  if (state.kind === "running") return;
  gone = state.kind === "failed" ? words.core.notRunning(state.reason) : words.core.startingAgain;
  port?.close();
  port = null;
  for (const [call, waiting] of answers) {
    answers.delete(call);
    waiting.reject(new Error(gone));
  }
  for (const listener of listeners) listener({ type: "state", state });
});

ipcRenderer.on(ipcChannels.corePort, (event) => {
  const next = event.ports[0];
  if (!next) return;
  port?.close();
  port = next;
  gone = null;
  next.onmessage = (message: MessageEvent<ToWindow>) => {
    const data = message.data;
    if (data.type === "answer" || data.type === "refused") {
      const waiting = answers.get(data.call);
      answers.delete(data.call);
      if (data.type === "answer") waiting?.resolve(data.value);
      else waiting?.reject(new Error(data.reason));
    } else for (const listener of listeners) listener(data);
  };
  for (const call of queued.splice(0)) next.postMessage(call);
});

const clock = process.argv.find((argument) => argument.startsWith(clockArgument))?.slice(clockArgument.length);

const bridge: SurehandBridge = {
  clock: isClockStyle(clock) ? clock : "12_hour",
  request: (request) =>
    new Promise((resolve, reject) => {
      if (gone) return reject(new Error(gone));
      const call: WindowCall = { call: nextCall++, request };
      answers.set(call.call, { resolve: resolve as (value: unknown) => void, reject });
      if (port) port.postMessage(call);
      else queued.push(call);
    }),
  onEvent: (listener) => void listeners.push(listener),
  app: async (request) => {
    try {
      return await ipcRenderer.invoke(ipcChannels.app, request);
    } catch (error) {
      // Electron wraps what the main process threw in "Error invoking remote method 'app': Error: …": the person gets the words alone.
      throw new Error((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (Error: )?/, ""));
    }
  },
  preferences: () => ipcRenderer.invoke(ipcChannels.preferences),
  onShowWaitingCard: (listener) => void ipcRenderer.on(ipcChannels.showWaitingCard, (_event, cardId: string | null) => listener(cardId)),
  appSettings: () => ipcRenderer.invoke(ipcChannels.appSettings),
  onOpenSettings: (listener) => void ipcRenderer.on(ipcChannels.openSettings, () => listener()),
  update: () => ipcRenderer.invoke(ipcChannels.update),
  onUpdate: (listener) => void ipcRenderer.on(ipcChannels.updateChanged, (_event, line: UpdateLine) => listener(line)),
};

contextBridge.exposeInMainWorld("surehand", bridge);
