# Working with no signal (the on-phone outbox)

The maker logs time in a workshop with no signal. Starting and stopping a timer
and adding a time entry are saved on the phone first (IndexedDB, database
`benchbook-offline`) and sent later, once. This folder is the whole of it. No
React in the core; the hooks are the only React.

| File              | What it is                                                                       |
| ----------------- | -------------------------------------------------------------------------------- |
| `outbox-logic.ts` | Pure decisions: `decide`, `nextDelayMs`, `minutesBetween`, the item shape        |
| `store.ts`        | IndexedDB layer. Every failure is `OfflineStoreUnavailable`                      |
| `outbox.ts`       | `enqueue`, `flush({ userId, shopId, send? })`                                    |
| `timer.ts`        | `startTimer`, `stopTimer`, `discardTimer`, `addManualEntry`                      |
| `use-outbox.ts`   | `useOutbox({ userId, shopId })`: waiting, refused, online, sending, `flushNow()` |
| `use-timer.ts`    | `useTimer({ userId, shopId })`: running, elapsedMinutes, start, stop, discard    |
| `changes.ts`      | A tiny in-page signal so hooks notice a change made by another hook              |

Screens show the state with `SyncNote` from `@/ui`. Show
`OfflineStoreUnavailable`'s message ("This phone would not let us save. Stay
on this screen until it sends.") when `startTimer`, `stopTimer`, `addManualEntry`
or `enqueue` reject with it. `startTimer` rejects with `TimerAlreadyRunning`
when one is running: ask "Stop the running timer first?".

## How an item is sent

Oldest first, one at a time, `POST` with `Content-Type: application/json` and
`Idempotency-Key: <item id>`, through `apiPost` (same-origin cookies, no cache).

| Answer                                                                     | Meaning    | What the outbox does                                           |
| -------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------- |
| any 2xx (a replay is 2xx with `Idempotent-Replayed: true`)                 | sent       | removes the item                                               |
| 409 with code `idempotency_replay`, `already_exists` or `duplicate`        | sent       | removes the item                                               |
| no answer, 5xx, 408, 429, or anything not 2xx/4xx                          | try later  | keeps it, counts the try, stops this flush (order holds)       |
| 401                                                                        | signed out | stops, keeps everything, tries again after sign-in             |
| any other 4xx (400, 403, 404, 409 `idempotency_key_reused`, 413, 415, 422) | never      | marks the item `refused` with the server's message, carries on |

Backoff while items wait: 2 seconds, doubling, at most 5 minutes.

## The contract the later builder implements

`POST /api/v1/jobs/{jobId}/time-entries` (`auth: "shop"`, `idempotency: "required"`).

Body (all whole numbers and ISO times, JSON):

```json
{
  "clientId": "uuid made on the phone (also the Idempotency-Key)",
  "stage": "stage key, 1 to 40 characters",
  "minutes": 90,
  "startedAt": "2026-03-02T14:00:00.000Z",
  "endedAt": "2026-03-02T15:30:00.000Z",
  "note": "optional, at most 1000 characters"
}
```

- A timer entry has `startedAt` and `endedAt`; a typed entry has neither. `note`
  is only on typed entries. `minutes` is a whole number from 1 to 10080. A timer
  left running longer than seven days is cut to 10080 minutes and `endedAt` is
  `startedAt` plus that.
- The `Idempotency-Key` header equals `clientId`. The route should refuse a body
  whose `clientId` differs from the header.
- The database has `UNIQUE (org_id, client_id)` on `time_entries`. A resend with
  the same `clientId` (even under a different Idempotency-Key, for example after
  the stored key was cleaned up) must answer as success with the first row, not
  an error: look the row up by `(org_id, client_id)` and return it with 200 or 201. The wrapper already replays a repeated key as the first answer.
- 2xx means sent. 429 and 5xx mean try later. A 400 (bad stage, bad minutes), 403,
  404 (job not found), or 409 (for example the job is closed) means never: the
  maker sees the `error.message`, so write it in plain words.
- A `stage` that is not one of the job's stages is a 400 with a plain message.

Nothing here talks to the server until these routes exist; until then a
`/kit` demo section (`KitSyncDemo`) exercises the outbox against a made-up path.
