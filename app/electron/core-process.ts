// The main process's handle on hubnx Agent's core, running in a utilityProcess (core/main.ts): starts it, hands it the
// window's port, passes its messages on, and stops it in order when the app quits.
import type { SourceName } from "@surehand/core/imports";
import { app, utilityProcess, type MessagePortMain, type UtilityProcess } from "electron";
import type { FromCore, ToCore } from "../src/shared/protocol.ts";
import { words } from "../src/shared/words.ts";
import { wholeLines } from "./app-log.ts";
import { coreEnvironment } from "./check-run.ts";
import { systemClockStyle, systemDateOrder } from "./clock.ts";
import { built, dataFolder } from "./paths.ts";

/** How long quitting waits for hubnx Agent to stop in order before the process is ended. */
const stopWaitMs = 20_000;

export function coreProcess(handlers: {
  readonly onMessage: (message: FromCore) => void;
  /** A core has started: the window gets a port to it (step 1's review, finding 1: it stayed on the old one). */
  readonly onStarted: () => void;
  /** The core ended without being asked to: the window and menu bar say so, since it can't. */
  readonly onGone: (reason: string) => void;
  /** What the core prints, for hubnx Agent's log (app-log.ts); it still reaches this process's own output. */
  readonly onOutput: (text: string) => void;
}) {
  let child: UtilityProcess | null = null;
  let exited: Promise<void> = Promise.resolve();
  let restarting: Promise<void> | null = null;

  function start(): void {
    // One core at a time: two would fight over the data folder (finding 1: a double "Try again" started two).
    if (child) return;
    // Its data folder, how this computer shows the time (read at each start, so a changed setting is taken up), and the
    // app's version, which MET's forecasts are asked with (core/main.ts).
    const started = utilityProcess.fork(built.core, [dataFolder, systemClockStyle(), systemDateOrder(), app.getVersion()], { serviceName: "hubnx Agent core", stdio: "pipe", env: coreEnvironment() });
    child = started;
    // Whole lines to the log, each stream its own (app-log.ts › wholeLines).
    const out = wholeLines(handlers.onOutput);
    const errors = wholeLines(handlers.onOutput);
    started.stdout?.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      out.add(chunk.toString("utf8"));
    });
    started.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      errors.add(chunk.toString("utf8"));
    });
    started.once("exit", () => {
      out.flush();
      errors.flush();
    });
    exited = new Promise((resolve) => started.once("exit", () => resolve()));
    started.on("message", (message: FromCore) => handlers.onMessage(message));
    started.once("exit", (code) => {
      if (child !== started) return;
      child = null;
      handlers.onGone(words.core.stoppedUnexpectedly(code));
    });
    handlers.onStarted();
  }

  const send = (message: ToCore, ports: MessagePortMain[] = []) => child?.postMessage(message, ports);

  /** Asks the core to stop in order, and waits; ends it if it hasn't stopped in time. */
  async function stop(): Promise<void> {
    const stopping = child;
    if (!stopping) return;
    child = null;
    stopping.postMessage({ type: "quit" } satisfies ToCore);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), stopWaitMs)));
    if ((await Promise.race([exited, late])) === "late") {
      console.error("surehand_core_stop_late: ended after waiting");
      stopping.kill();
      await exited;
    }
    clearTimeout(timer);
  }

  return {
    start,
    stop,
    /** Stops in order and starts again (the window's "Try again"); a second press while it does joins the first. */
    restart(): Promise<void> {
      restarting ??= stop()
        .then(start)
        .finally(() => (restarting = null));
      return restarting;
    },
    connectWindow: (port: MessagePortMain) => send({ type: "window_port" }, [port]),
    stopWork: () => send({ type: "stop_work" }),
    answerNo: (cardId: string) => send({ type: "answer_no", cardId }),
    startFresh: () => send({ type: "start_fresh" }),
    restartedForSecurity: (at: string) => send({ type: "restarted_for_security", at }),
    answerSecret: (call: number, value: string | null, failed: string | null) => send({ type: "secret_answer", call, value, failed }),
    /** The file the person picked for an import, handed over from the system's dialog. */
    importFile: (path: string, source: SourceName) => send({ type: "import_file", path, source }),
  };
}

export type CoreProcess = ReturnType<typeof coreProcess>;
