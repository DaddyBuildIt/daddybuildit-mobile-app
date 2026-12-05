import { buildItem, enqueue } from "./outbox";
import { isWholeMinutes, minutesBetween, type TimerMinutes } from "./outbox-logic";
import { clearTimer, getTimer, setTimer, stopTimerAtomically, type StoredTimer } from "./store";
import { newId } from "./ids";

/**
 * The running timer, kept on the phone. Stopping it turns it into one outbox
 * item and clears it in a single save, so time is never lost and never logged twice.
 */

type Scope = { userId: string; shopId: string };

export class TimerAlreadyRunning extends Error {
  constructor() {
    super("A timer is already running. Stop the running timer first.");
    this.name = "TimerAlreadyRunning";
  }
}

export class InvalidMinutes extends Error {
  constructor() {
    super("Minutes must be a whole number from 1 to 10080.");
    this.name = "InvalidMinutes";
  }
}

export type RunningTimer = Pick<StoredTimer, "jobId" | "stage" | "startedAt">;

export function timeEntriesPath(jobId: string): string {
  return `/api/v1/jobs/${encodeURIComponent(jobId)}/time-entries`;
}

export async function startTimer(
  args: Scope & { jobId: string; stage: string },
): Promise<StoredTimer> {
  const timer: StoredTimer = {
    userId: args.userId,
    shopId: args.shopId,
    jobId: args.jobId,
    stage: args.stage,
    startedAt: Date.now(),
    clientId: newId(),
  };
  const saved = await setTimer(timer);
  if (!saved) throw new TimerAlreadyRunning();
  return timer;
}

export async function currentTimer({ userId, shopId }: Scope): Promise<StoredTimer | null> {
  return getTimer(userId, shopId);
}

export interface StoppedTimer {
  minutes: number;
  capped: boolean;
  clockWentBack: boolean;
  jobId: string;
  stage: string;
}

/** Stops the timer and queues its time. Answers null when no timer was running. */
export async function stopTimer({ userId, shopId }: Scope): Promise<StoppedTimer | null> {
  const stoppedAt = Date.now();
  const seen: { minutes: TimerMinutes | null } = { minutes: null };
  const out = await stopTimerAtomically(userId, shopId, (timer) => {
    const m = minutesBetween(timer.startedAt, stoppedAt);
    seen.minutes = m;
    // A timer cut at seven days ends seven days after it began, so the dates still add up.
    const endedAt = m.capped
      ? timer.startedAt + m.minutes * 60_000
      : Math.max(stoppedAt, timer.startedAt);
    return buildItem({
      id: timer.clientId,
      userId,
      shopId,
      path: timeEntriesPath(timer.jobId),
      body: {
        clientId: timer.clientId,
        stage: timer.stage,
        minutes: m.minutes,
        startedAt: new Date(timer.startedAt).toISOString(),
        endedAt: new Date(endedAt).toISOString(),
      },
    });
  });
  if (!out || !seen.minutes) return null;
  const { minutes, capped, clockWentBack } = seen.minutes;
  return { minutes, capped, clockWentBack, jobId: out.timer.jobId, stage: out.timer.stage };
}

/** Throws the running timer away without logging anything. */
export async function discardTimer({ userId, shopId }: Scope): Promise<void> {
  await clearTimer(userId, shopId);
}

/** Queues a time entry typed in by hand (no start or end times). */
export async function addManualEntry(
  args: Scope & { jobId: string; stage: string; minutes: number; note?: string },
) {
  if (!isWholeMinutes(args.minutes)) throw new InvalidMinutes();
  const clientId = newId();
  const note = args.note?.trim();
  return enqueue({
    id: clientId,
    userId: args.userId,
    shopId: args.shopId,
    path: timeEntriesPath(args.jobId),
    body: {
      clientId,
      stage: args.stage,
      minutes: args.minutes,
      ...(note ? { note } : {}),
    },
  });
}
