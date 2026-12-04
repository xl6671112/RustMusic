import { useStore } from "../store";
import type { Store } from "../store/contract";
import type { QueueItem } from "../types";

const key = (item: QueueItem) => `${item.kind}:${item.id}`;

export function findExtensionQueueCurrentIndex(state: Pick<Store, "current" | "queue">, queue = state.queue) {
  const current = state.current;
  if (!current) return -1;
  const id = current.kind === "netease" ? current.nid
    : current.kind === "kugou" ? current.kgid
    : current.kind === "track" || current.kind === "url" ? current.id : current.qid;
  if (id === null || id === undefined) return -1;
  return queue.findIndex(item => item.kind === current.kind && String(item.id) === String(id));
}

type Refusal = "stale-version" | "stale-ref" | "rate-limited";
const refused = (reason: Refusal, version: string, index: number | null = null, retryAfterMs: number | null = null) =>
  Object.freeze({ status: "refused" as const, reason, version, index, retryAfterMs });

export function createExtensionQueue(options: {
  resolveRef(ref: string): QueueItem | undefined;
  queueOutline(state: Store): { version: string };
}) {
  const lastReplaceAt = new Map<string, number>();
  let writer: { queue: QueueItem[]; modId: string | null } | null = null;
  const sameQueue = (left: QueueItem[], right: QueueItem[]) => left.length === right.length && left.every((item, index) => key(item) === key(right[index]));
  const replace = (state: Store, next: QueueItem[], modId: string | null = null) => {
    const previous = writer;
    writer = { queue: next, modId };
    try {
      useStore.setState({ queue: next, qIndex: findExtensionQueueCurrentIndex(state, next), history: [], queueExtender: null });
    } finally { writer = previous; }
  };
  const replaced = (state: Store) => Object.freeze({ status: "replaced" as const, version: options.queueOutline(state).version,
    length: state.queue.length, currentIndex: findExtensionQueueCurrentIndex(state) });
  return {
    replaceQueue(modId: string, refs: readonly string[], expectedVersion: string) {
      const state = useStore.getState(), version = options.queueOutline(state).version;
      if (expectedVersion !== version) return refused("stale-version", version);
      const next: QueueItem[] = [];
      for (let index = 0; index < refs.length; index++) {
        const item = options.resolveRef(refs[index]);
        if (!item) return refused("stale-ref", version, index);
        next.push(item);
      }
      if (sameQueue(state.queue, next)) return replaced(state);
      const now = Date.now();
      for (const [id, time] of lastReplaceAt) if (now - time >= 1000) lastReplaceAt.delete(id);
      const last = lastReplaceAt.get(modId);
      if (last !== undefined && now - last < 1000) return refused("rate-limited", version, null, Math.ceil(1000 - (now - last)));
      lastReplaceAt.set(modId, now);
      replace(state, next, modId);
      return replaced(useStore.getState());
    },
    shuffleQueue() {
      const state = useStore.getState();
      if (state.queue.length < 2) return false;
      const next = [...state.queue];
      for (let index = next.length - 1; index > 0; index--) {
        const target = Math.floor(Math.random() * (index + 1));
        [next[index], next[target]] = [next[target], next[index]];
      }
      if (!sameQueue(state.queue, next)) replace(state, next);
      return true;
    },
    writerFor(queue: QueueItem[]) { return writer?.queue === queue ? writer.modId : null; },
    dispose() { lastReplaceAt.clear(); },
  };
}
