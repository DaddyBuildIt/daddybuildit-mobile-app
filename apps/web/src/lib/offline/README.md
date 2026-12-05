# Working with no signal (the on-phone outbox)

The maker logs time in a workshop with no signal. Starting and stopping a timer
and adding a time entry are saved on the phone first (IndexedDB, database
`benchbook-offline`) and sent later, once. This folder is the whole of it. No
React in the core; the hooks are the only React.

| File              | What it is                                                                         |
| ----------------- | ---------------------------------------------------------------------------------- |
| `outbox-logic.ts` | Pure decisions: `decide`, `nextDelayMs`, `minutesBetween`, the item shape          |
| `store.ts`        | IndexedDB layer. Every failure is `OfflineStoreUnavailable`                        |
| `outbox.ts`       | `enqueue`, `flush({ userId, shopId, send? })`                                      |
| `timer.ts`        | `startTimer`, `stopTimer`, `discardTimer`, `addManualEntry`                        |
| `use-outbox.ts`   | `useOutbox({ userId, shopId })`: waiting, refused, online, sending, `flushNow()`   |
| `use-timer.ts`    | `useTimer({ userId, shopId })`: running, elapsedMinutes, start, stop, discard      |
| `changes.ts`      | A tiny in-page signal so hooks notice a change made by another hook                |
| `kept-jobs.ts`    | Pure: which jobs the phone keeps for the timer page (not closed, not cancelled)    |
| `kept-sync.ts`    | `refreshKeptJobs`, `signOutAndForget`, `forgetThisPerson` (saves and forgets)      |
| `kept-refresh.ts` | `startKeptRefresh`: when the kept jobs refresh (open, signal, front, change, 5m)   |
| `register-worker` | `registerTimerWorker()`, `forgetWorkerCopies()` (`public/sw.js`, app and `/timer`) |
| `NoSignalCard`    | The one wording of what works and what does not with no signal                     |

Screens show the state with `SyncNote` from `@/ui`. Show
`OfflineStoreUnavailable`'s message ("This phone would not let us save. Stay
on this screen until it sends.") when `startTimer`, `stopTimer`, `addManualEntry`
or `enqueue` reject with it. `startTimer` rejects with `TimerAlreadyRunning`
when one is running: ask "Stop the running timer first?".

## Opening the app with no signal (the `/timer` page)

Database version 2 adds a `profile` store: one row, key `me`, holding who is
signed in on this phone (`userId`, `shopId`, `email`) and the short list of jobs
that can take time (`id`, `title`, `stages`). The `/timer` page reads only that
row, the timer and the outbox. See `apps/web/README.md` for the worker.

Two people on one phone:

- The outbox and the timer were always kept per `userId` and shop, and `flush`
  and the hooks only touch their own. Nothing of another person is shown or sent.
- Sign-out never drops unsent time by surprise. `signOutAndForget()` first sends
  what is waiting if there is signal. If entries are still waiting it does
  nothing and answers `{ ok: false, waiting: n }`; the More screen then says
  "N time entries are saved on this phone and have not been sent yet" and
  offers two buttons: "Stay signed in and send when I have signal" (nothing
  changes, it tries to send again) and "Sign out and delete my unsent time"
  (`signOutAndForget({ deleteWaiting: true })`). That choice ends the session
  first, and only when that worked deletes this person's outbox entries (waiting
  and refused), their running timer and the kept profile (`deletePersonData` in
  `store.ts`, one transaction), then asks the worker to delete its kept copies
  (`forgetWorkerCopies()`). Nobody else's rows are touched. A failed sign-out
  deletes nothing.
- Closed: the `profile` row is replaced when another person opens the app,
  removed on Sign out, on the sign-in page and the goodbye page, and when the
  server answers 401 or answers for another email. The timer page shows no job,
  entry or timer for a person it does not hold a profile for.
- Not closed: a person who leaves without signing out (or whose session ends)
  leaves their waiting entries under their id until they sign in again on that
  phone. They are never shown or sent for anyone else. A shop that was deleted
  leaves its waiting entries behind in the same way; they are refused if ever sent.

## Keeping the jobs up to date

`startKeptRefresh` (used by `RememberJobs`, mounted once in the signed-in layout)
refreshes the kept jobs when the app opens, when the signal returns (always),
when the app comes to the front (at most every 30 seconds), right after a job is
started or its status or close-out is saved, and every 5 minutes while the app is
open and in front. The five-minute timer is stopped while the page is hidden,
nothing is asked with no signal, and two refreshes never run at once (one more
follows if something changed meanwhile). "Right after a job changes" comes from
`apiPost` in `src/lib/api-client.ts`: a successful call that
`changesKeptJobs(method, path)` accepts calls `notifyJobsChanged()`. Tests:
`tests/unit/kept-refresh.test.ts` (fake clock).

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

Only one page sends at a time. A page that finds another page holding the turn
(`flush` answers `busy`) sent nothing, and the other page may have read its list
before this page's entry was saved. So while entries still wait, `useOutbox` looks
again after 1 second (`BUSY_RETRY_MS`) until they are sent or gone.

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
