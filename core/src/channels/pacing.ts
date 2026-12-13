// How a channel keeps to a chat service's limits, the same rules for every one: sends paced one after another and
// paused for the service's "wait", and a shown message's edits sent in the order they were asked, the newest winning.

/** Paces one bot's calls: at least `gapMs` apart, and none while the service's own wait is running. */
export function sendPacing(gapMs: number) {
  let pausedUntil = 0;
  let lastSendAt = 0;
  return {
    /** How long to wait before the next call. */
    waitMs: (): number => Math.max(pausedUntil - Date.now(), lastSendAt + gapMs - Date.now(), 0),
    /** A call is being made now. */
    sent(): void {
      lastSendAt = Date.now();
    },
    /** The service asked every call to wait (a 429's `retry_after`): the limit is the bot's, not one message's. */
    pauseFor(seconds: number): void {
      pausedUntil = Date.now() + seconds * 1000;
    },
  };
}

/**
 * One message's edits, in the order they're asked, only the newest sent when several wait (step 3's review, telegram
 * 5 and 6): a card's "working on it" can never land after how it ended. `send` gets `isNewest` to ask again after any
 * wait of its own, and says a failure itself; this never swallows one. The promise it returns ends when that edit's turn
 * is over (sent, or passed over for a newer one), for a channel that waits for its last edits before it closes.
 */
export function editsInOrder<Key, Edit>(send: (key: Key, edit: Edit, isNewest: () => boolean) => Promise<void>): (key: Key, edit: Edit) => Promise<void> {
  const queues = new Map<Key, { latest: number; chain: Promise<void> }>();
  return (key, edit) => {
    const queue = queues.get(key) ?? { latest: 0, chain: Promise.resolve() };
    const mine = ++queue.latest;
    queue.chain = queue.chain.then(async () => {
      if (mine !== queue.latest) return;
      await send(key, edit, () => mine === queue.latest);
    });
    queues.set(key, queue);
    void queue.chain.then(() => {
      if (queues.get(key)?.latest === mine) queues.delete(key);
    });
    return queue.chain;
  };
}
