// What hubnx Agent is doing, in one line, for the app's menu-bar menu (docs/decisions/v1-app.md › 6): waiting for the
// person's yes comes first, since a yes nobody sees stalls the agent silently; then what's working; else idle. Each
// card and each tool run is tied to the task that started it (a turn, a schedule's run), carried through that task's
// work by Node's AsyncLocalStorage, so "also working" is true exactly when some task is doing more than waiting
// (step 3's review, core 5).
import { AsyncLocalStorage } from "node:async_hooks";

export type Status =
  | { readonly kind: "idle" }
  | { readonly kind: "working"; readonly task: string }
  /**
   * `alsoWorking`: something is under way besides the work the cards hold up (a schedule's run beside a conversation's
   * card, or a tool running beside a card in the same turn), so the computer is kept awake as for work, however long
   * the cards wait (v1-step3.md › 3b).
   */
  | { readonly kind: "waiting"; readonly cards: number; readonly alsoWorking: boolean };

type Task = { readonly task: string; cards: number; tools: number };

export function statusTracker(onChange: (status: Status) => void = () => undefined) {
  // What's working, oldest first: the line names the oldest.
  const tasks: Task[] = [];
  const within = new AsyncLocalStorage<Task>();
  const cards: { readonly callId: string; readonly task: Task | null }[] = [];
  let said = JSON.stringify({ kind: "idle" });
  const current = (): Status =>
    cards.length > 0 ? { kind: "waiting", cards: cards.length, alsoWorking: tasks.some((task) => task.cards === 0 || task.tools > 0) } : tasks[0] ? { kind: "working", task: tasks[0].task } : { kind: "idle" };
  const changed = () => {
    const now = JSON.stringify(current());
    if (now === said) return;
    said = now;
    onChange(current());
  };
  return {
    current,
    /** Something starts working, named in a few words: what `run` runs is its work; `end` when it's done. */
    begin(task: string): { run<Result>(work: () => Result): Result; end(): void } {
      const entry: Task = { task, cards: 0, tools: 0 };
      tasks.push(entry);
      changed();
      return {
        run: (work) => within.run(entry, work),
        end() {
          const index = tasks.indexOf(entry);
          if (index !== -1) tasks.splice(index, 1);
          changed();
        },
      };
    },
    /** A card shown to the person for the call `callId`: counted as waiting until it's answered or withdrawn. */
    async waitingOn<T>(callId: string, answer: Promise<T>): Promise<T> {
      const task = within.getStore() ?? null;
      const card = { callId, task };
      cards.push(card);
      if (task) task.cards++;
      changed();
      try {
        return await answer;
      } finally {
        cards.splice(cards.indexOf(card), 1);
        if (task) task.cards--;
        changed();
      }
    },
    /** A tool running for the task it's in: work that isn't waiting, even beside a card. */
    async toolRunning<T>(work: () => Promise<T>): Promise<T> {
      const task = within.getStore();
      if (!task) return work();
      task.tools++;
      changed();
      try {
        return await work();
      } finally {
        task.tools--;
        changed();
      }
    },
    /** The calls whose cards wait for the person now, for the Log (running/log.ts). */
    waitingCalls: (): ReadonlySet<string> => new Set(cards.map((card) => card.callId)),
  };
}

export type StatusTracker = ReturnType<typeof statusTracker>;

/** A message in a few words, for "Working: …". */
export function taskOf(text: string): string {
  const words = text.trim().split(/\s+/);
  const short = words.slice(0, 6).join(" ");
  return short.length > 40 ? `${Array.from(short).slice(0, 39).join("")}…` : words.length > 6 ? `${short}…` : short;
}
