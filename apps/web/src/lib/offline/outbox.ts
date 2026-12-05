import { apiPost } from "@/lib/api-client";
import { newId } from "./ids";
import { decide, isApiPath, type OutboxItem, type SendResult } from "./outbox-logic";
import { addItem, listItems, updateItem, removeItem } from "./store";

/** Sends one item. The default uses the same fetch rules as every screen (api-client.ts). */
export type Send = (item: OutboxItem) => Promise<SendResult>;

export const sendWithApi: Send = async (item) => {
  // Every item says whose it is, so the server can refuse it under anyone else's sign-in.
  const result = await apiPost<unknown>(item.path, item.body, {
    idempotencyKey: item.id,
    writtenBy: { userId: item.userId, shopId: item.shopId },
  });
  if (result.ok) return { kind: "response", status: result.status };
  // api-client answers status 0 when there was no answer at all.
  if (result.status === 0) return { kind: "network" };
  return { kind: "response", status: result.status, error: result.error };
};

let lastCreatedAt = 0;

/** A new item. `createdAt` always rises on this phone, so the order of taps is the order of sending. */
export function buildItem(input: {
  userId: string;
  shopId: string;
  path: string;
  body: unknown;
  id?: string;
}): OutboxItem {
  if (!isApiPath(input.path)) throw new Error("An outbox path must start with /api/v1/.");
  const createdAt = Math.max(Date.now(), lastCreatedAt + 1);
  lastCreatedAt = createdAt;
  return {
    id: input.id ?? newId(),
    userId: input.userId,
    shopId: input.shopId,
    method: "POST",
    path: input.path,
    body: input.body,
    createdAt,
    attempts: 0,
    lastTriedAt: null,
    state: "waiting",
    refusal: null,
  };
}

/** Saves a call on the phone to send later. Rejects with OfflineStoreUnavailable if it cannot save. */
export async function enqueue(input: {
  userId: string;
  shopId: string;
  path: string;
  body: unknown;
  id?: string;
}): Promise<OutboxItem> {
  const item = buildItem(input);
  await addItem(item);
  return item;
}

export interface FlushResult {
  sent: number;
  /** Still waiting for this person and shop when the flush ended. */
  kept: number;
  /** Newly refused by the server in this flush. */
  refused: number;
  /** "other_person": someone else is signed in now; nothing was changed or counted. */
  stoppedBecause: "done" | "offline" | "server" | "signed_out" | "other_person" | "busy";
}

let flushing = false;

type Locks = {
  request: <T>(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<T>,
  ) => Promise<T>;
};

const BUSY: FlushResult = { sent: 0, kept: 0, refused: 0, stoppedBecause: "busy" };

/**
 * Sends this person's waiting items for this shop, oldest first, one at a time.
 * Only one flush runs at a time, across tabs when the browser has Web Locks.
 * Items of another person or shop are never touched.
 */
export async function flush(args: {
  userId: string;
  shopId: string;
  send?: Send;
}): Promise<FlushResult> {
  if (flushing) return BUSY;
  flushing = true;
  try {
    const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
    if (locks && typeof locks.request === "function") {
      return await locks.request("benchbook-outbox", { ifAvailable: true }, async (lock) =>
        lock ? run(args) : BUSY,
      );
    }
    return await run(args);
  } finally {
    flushing = false;
  }
}

async function run({
  userId,
  shopId,
  send = sendWithApi,
}: {
  userId: string;
  shopId: string;
  send?: Send;
}): Promise<FlushResult> {
  const items = (await listItems({ userId, shopId })).filter((i) => i.state === "waiting");
  let sent = 0;
  let refused = 0;
  let stoppedBecause: FlushResult["stoppedBecause"] = "done";
  for (const item of items) {
    const result = await send(item).catch((): SendResult => ({ kind: "network" }));
    const decision = decide(result);
    if (decision.action === "sent") {
      await removeItem(item.id);
      sent++;
      continue;
    }
    if (decision.action === "signed_out" || decision.action === "other_person") {
      stoppedBecause = decision.action;
      break;
    }
    const tried = { ...item, attempts: item.attempts + 1, lastTriedAt: Date.now() };
    if (decision.action === "refuse") {
      await updateItem({ ...tried, state: "refused", refusal: decision.refusal });
      refused++;
      continue;
    }
    await updateItem(tried);
    stoppedBecause = result.kind === "network" ? "offline" : "server";
    break;
  }
  const kept = items.length - sent - refused;
  return { sent, kept, refused, stoppedBecause };
}
