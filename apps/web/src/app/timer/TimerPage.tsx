"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, ButtonLink, Card, NumberInput, Notice, Select, SyncNote } from "@/ui";
import { MAX_ENTRY_MINUTES } from "@/lib/jobs";
import { cleanKeptJobs } from "@/lib/offline/kept-jobs";
import { refreshKeptJobs } from "@/lib/offline/kept-sync";
import { NoSignalCard } from "@/lib/offline/NoSignalCard";
import { onOutboxChange } from "@/lib/offline/changes";
import { registerTimerWorker } from "@/lib/offline/register-worker";
import { getProfile, OfflineStoreUnavailable, type KeptProfile } from "@/lib/offline/store";
import { addManualEntry, TimerAlreadyRunning } from "@/lib/offline/timer";
import { useOutbox } from "@/lib/offline/use-outbox";
import { useTimer } from "@/lib/offline/use-timer";
import { readTime } from "@/lib/quote-form";
import { formatMinutes } from "@/lib/quotes";

/** Who is signed in right now, as far as we could tell. "unknown" is: no signal, or not asked yet. */
type Session = "unknown" | "signed_in" | "signed_out";

/**
 * What the page shows. "kept" is the person this phone keeps; `confirmed` is
 * true only once the server said that person is the one signed in now, and
 * only then is anything sent.
 */
type View =
  | { kind: "looking" }
  | { kind: "checking" }
  | { kind: "nothing"; session: Session }
  | { kind: "kept"; profile: KeptProfile; confirmed: boolean };

/** With signal, how long the page waits for the server before it shows the kept timer anyway (sending still waits). */
export const CHECK_WAIT_MS = 4_000;
/** A check with no answer after this long counts as no signal. */
const GIVE_UP_FACTOR = 5;
/** While the server has not said who is signed in, ask again this often (with signal). */
export const RECHECK_EVERY_MS = 30_000;
/** Coming back to the front asks again, at most this often once confirmed. */
const VISIBLE_GAP_MS = 30_000;

const isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;
const sameOwner = (a: KeptProfile, b: KeptProfile) =>
  a.userId === b.userId && a.shopId === b.shopId;

async function readKept(): Promise<KeptProfile | null> {
  try {
    const kept = await getProfile();
    return kept ? { ...kept, jobs: cleanKeptJobs(kept.jobs) } : null;
  } catch {
    return null;
  }
}

/**
 * The page holds no personal data. It reads what this phone keeps for the
 * last signed-in person (who they are and the jobs they can time).
 *
 * With signal, nothing kept is shown and nothing is sent until the server has
 * said who is signed in (`GET /api/v1/jobs`, sent as the kept person; see
 * `refreshKeptJobs`). The same person: their timer, and their entries are
 * sent. Someone else, or nobody: the kept profile is forgotten and the page
 * says so; that person's waiting entries and timer stay on the phone under
 * their own id, for them.
 *
 * With no signal (or no answer within `checkWaitMs`) the page cannot ask, so
 * it shows the last signed-in person's timer, as before, and saves under their
 * id, but sends nothing until the server has said that person is signed in.
 */
export function TimerPage({ checkWaitMs = CHECK_WAIT_MS }: { checkWaitMs?: number }) {
  const [view, setView] = useState<View>({ kind: "looking" });
  const recheckRef = useRef<() => void>(() => {});
  const recheck = useCallback(() => recheckRef.current(), []);

  useEffect(() => {
    let alive = true;
    let current: View = { kind: "looking" };
    let running = false;
    let again = false;
    let lastAnswer = Number.NEGATIVE_INFINITY;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const put = (next: View) => {
      if (!alive) return;
      current = next;
      setView(next);
    };
    const shown = () => (current.kind === "kept" ? current.profile : null);
    // Shows the kept person with no word from the server. A page already confirmed for them stays so.
    const showUnchecked = (kept: KeptProfile) => {
      const was = shown();
      const confirmed =
        was !== null && sameOwner(was, kept) && current.kind === "kept" ? current.confirmed : false;
      put({ kind: "kept", profile: kept, confirmed });
    };
    const clearRetry = () => {
      if (retry) clearTimeout(retry);
      retry = null;
    };

    const check = async (): Promise<void> => {
      if (!alive) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      clearRetry();
      try {
        const kept = await readKept();
        if (!alive) return;
        if (!kept) {
          if (current.kind !== "nothing") put({ kind: "nothing", session: "unknown" });
          return;
        }
        if (!isOnline()) {
          showUnchecked(kept);
          return;
        }
        // With signal: nothing kept is shown (unless this same person is already on screen)
        // and nothing is sent until the server answers.
        const was = shown();
        if (!was || !sameOwner(was, kept)) put({ kind: "checking" });
        const showAnyway = setTimeout(() => {
          if (alive && current.kind === "checking") showUnchecked(kept);
        }, checkWaitMs);
        let giveUp: ReturnType<typeof setTimeout> | undefined;
        const outcome = await Promise.race([
          refreshKeptJobs(kept),
          new Promise<"no_answer">((resolve) => {
            giveUp = setTimeout(() => resolve("no_answer"), checkWaitMs * GIVE_UP_FACTOR);
          }),
        ]);
        clearTimeout(showAnyway);
        clearTimeout(giveUp);
        if (!alive) return;
        if (outcome === "saved") {
          lastAnswer = Date.now();
          const fresh = await readKept();
          if (!alive) return;
          if (fresh && sameOwner(fresh, kept)) {
            put({ kind: "kept", profile: fresh, confirmed: true });
          } else {
            // The phone changed hands while we asked: look again.
            again = true;
          }
        } else if (outcome === "other_person") {
          // Someone else is signed in: the kept person was forgotten (only them).
          lastAnswer = Date.now();
          put({ kind: "nothing", session: "signed_in" });
        } else if (outcome === "signed_out") {
          lastAnswer = Date.now();
          put({ kind: "nothing", session: "signed_out" });
        } else {
          // No answer: as with no signal. Ask again later.
          showUnchecked(kept);
          if (current.kind === "kept" && !current.confirmed && isOnline()) {
            retry = setTimeout(() => void check(), RECHECK_EVERY_MS);
          }
        }
      } finally {
        running = false;
        if (alive && again) {
          again = false;
          void check();
        }
      }
    };
    recheckRef.current = () => void check();

    // Another tab saved or forgot a profile, or an entry changed: keep the screen in step.
    const onChange = async () => {
      const kept = await readKept();
      if (!alive) return;
      const was = shown();
      if (!kept) {
        if (current.kind === "kept") put({ kind: "nothing", session: "unknown" });
        return;
      }
      if (was && sameOwner(was, kept) && current.kind === "kept") {
        put({ ...current, profile: kept });
      } else if (current.kind !== "checking") {
        void check();
      }
    };
    const onOnline = () => void check();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const confirmed = current.kind === "kept" && current.confirmed;
      if (!confirmed || Date.now() - lastAnswer >= VISIBLE_GAP_MS) void check();
    };

    void registerTimerWorker();
    void check();
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    const stopListening = onOutboxChange(() => void onChange());
    return () => {
      alive = false;
      clearRetry();
      recheckRef.current = () => {};
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      stopListening();
    };
  }, [checkWaitMs]);

  if (view.kind === "looking" || view.kind === "checking") {
    return (
      <p className="bb-help" role="status">
        {view.kind === "looking"
          ? "Looking at what is saved on this phone."
          : "Checking who is signed in on this phone."}
      </p>
    );
  }
  if (view.kind === "nothing") return <NothingKept session={view.session} />;
  return (
    <Kept
      key={`${view.profile.userId}:${view.profile.shopId}`}
      profile={view.profile}
      canSend={view.confirmed}
      onOtherPerson={recheck}
    />
  );
}

function NothingKept({ session }: { session: Session }) {
  return (
    <>
      <Card title="Nothing is saved on this phone yet">
        <div className="stack">
          {session === "signed_in" ? (
            <>
              <p>
                You are signed in, but your jobs are not saved on this phone yet. Open Benchbook
                once with signal. After that this page works with no signal.
              </p>
              <ButtonLink block href="/app">
                Open Benchbook
              </ButtonLink>
            </>
          ) : (
            <>
              <p>
                {session === "signed_out"
                  ? "You are signed out, so nothing of yours is shown here."
                  : "You are not signed in on this phone, so nothing of yours is shown here."}{" "}
                Sign in with signal and open Benchbook once. Your jobs are then saved on this phone.
              </p>
              <ButtonLink block href="/sign-in">
                Sign in
              </ButtonLink>
            </>
          )}
        </div>
      </Card>
      <NoSignalCard />
    </>
  );
}

function Kept({
  profile,
  canSend,
  onOtherPerson,
}: {
  profile: KeptProfile;
  /** True once the server said this person is the one signed in. Until then nothing is sent. */
  canSend: boolean;
  onOtherPerson: () => void;
}) {
  const { userId, shopId, jobs } = profile;
  const timer = useTimer({ userId, shopId });
  const outbox = useOutbox({ userId, shopId, canSend });
  const otherPerson = outbox.otherPerson;
  // The server refused to take this person's entries: someone else is signed in now. Look again.
  useEffect(() => {
    if (otherPerson) onOtherPerson();
  }, [otherPerson, onOtherPerson]);
  const [chosenJob, setChosenJob] = useState(jobs[0]?.id ?? "");
  const job = jobs.find((j) => j.id === chosenJob) ?? jobs[0];
  const [chosenStage, setChosenStage] = useState("");
  const stage = job && job.stages.includes(chosenStage) ? chosenStage : (job?.stages[0] ?? "");
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [errors, setErrors] = useState<{ hours?: string; minutes?: string }>({});
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [busy, setBusy] = useState<"start" | "stop" | "add" | null>(null);
  const [asking, setAsking] = useState(false);

  const running = timer.running;
  const runningTitle = running
    ? (jobs.find((j) => j.id === running.jobId)?.title ?? "another job")
    : "";

  const say = (error: unknown, fallback: string) =>
    error instanceof OfflineStoreUnavailable || error instanceof TimerAlreadyRunning
      ? error.message
      : fallback;

  async function start() {
    if (!job) return;
    setBusy("start");
    setProblem(undefined);
    setSaved(undefined);
    try {
      await timer.start(job.id, stage);
    } catch (error) {
      setProblem(say(error, "The timer would not start. Try again."));
    }
    setBusy(null);
  }

  async function stop() {
    setBusy("stop");
    setProblem(undefined);
    try {
      const done = await timer.stop();
      if (done) {
        setSaved(
          `${formatMinutes(done.minutes)} on ${done.stage} saved on this phone. It is sent when there is signal.` +
            (done.capped ? " A timer holds at most 7 days, so it was cut there." : "") +
            (done.clockWentBack
              ? " The phone's clock went back while the timer ran, so we saved 1 minute. Fix the entry if that is not right."
              : ""),
        );
      }
    } catch (error) {
      setProblem(say(error, "The timer would not stop. Try again."));
    }
    setBusy(null);
    setAsking(false);
  }

  async function throwAway() {
    setProblem(undefined);
    try {
      await timer.discard();
    } catch (error) {
      setProblem(say(error, "That did not work. Try again."));
    }
    setAsking(false);
  }

  async function add() {
    if (!job) return;
    setProblem(undefined);
    setSaved(undefined);
    const read = readTime(hours, minutes);
    if (read.hoursError || read.minutesError) {
      setErrors({ hours: read.hoursError, minutes: read.minutesError });
      return;
    }
    const total = read.total ?? 0;
    if (total < 1) {
      setErrors({ minutes: "Type some time, at least 1 minute." });
      return;
    }
    if (total > MAX_ENTRY_MINUTES) {
      setErrors({ hours: "One entry holds at most 7 days (168 hours). Add it in parts." });
      return;
    }
    setErrors({});
    setBusy("add");
    try {
      await addManualEntry({ userId, shopId, jobId: job.id, stage, minutes: total });
      setSaved(
        `${formatMinutes(total)} on ${stage} saved on this phone. It is sent when there is signal.`,
      );
      setHours("");
      setMinutes("");
    } catch (error) {
      setProblem(say(error, "That did not save. Try again."));
    }
    setBusy(null);
  }

  return (
    <>
      {!outbox.online ? (
        <Notice tone="warning">
          No signal. You can still time a job here. Your time is saved on this phone and sent when
          the signal returns.
        </Notice>
      ) : !canSend ? (
        <Notice tone="info">
          We could not check who is signed in, so your time waits on this phone. It is sent once we
          can check.
        </Notice>
      ) : null}
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      {saved ? <Notice tone="success">{saved}</Notice> : null}
      <SyncNote
        waiting={outbox.waiting}
        refused={outbox.refused.map((i) => ({
          id: i.id,
          message: i.refusal?.message ?? "The server would not take this entry.",
        }))}
        online={outbox.online}
        storeAvailable={outbox.storeAvailable}
        onRemove={(id) => void outbox.dismissRefused(id)}
      />

      {running ? (
        <Card title="Timer running">
          <div className="stack">
            <p>
              <strong className="bb-break">{running.stage}</strong> on{" "}
              <strong className="bb-break">{runningTitle}</strong>
            </p>
            <p className="bb-clock" role="timer" aria-label="Time so far">
              {formatMinutes(timer.elapsedMinutes)}
            </p>
            <Button
              block
              className="bb-btn--big"
              loading={busy === "stop"}
              onClick={() => void stop()}
            >
              Stop
            </Button>
            {asking ? (
              <div className="stack">
                <Notice tone="warning">
                  Throw this timer away? The time it has counted is not saved.
                </Notice>
                <div className="bb-actions">
                  <Button variant="danger" onClick={() => void throwAway()}>
                    Yes, throw it away
                  </Button>
                  <Button variant="secondary" onClick={() => setAsking(false)}>
                    Keep it running
                  </Button>
                </div>
              </div>
            ) : (
              <div>
                <Button variant="quiet" onClick={() => setAsking(true)}>
                  Throw this timer away
                </Button>
              </div>
            )}
          </div>
        </Card>
      ) : null}

      {jobs.length === 0 ? (
        <Card title="No jobs to time yet">
          <div className="stack">
            <p>
              Jobs you have started are saved on this phone when you open Benchbook with signal.
              None are saved yet.
            </p>
            {outbox.online ? (
              <ButtonLink block href="/app">
                Open Benchbook
              </ButtonLink>
            ) : null}
          </div>
        </Card>
      ) : (
        <>
          <Card title="Which job">
            <div className="stack">
              <Select
                label="Job"
                id="timer-job"
                value={job?.id ?? ""}
                options={jobs.map((j) => ({ value: j.id, label: j.title }))}
                onValueChange={(value) => {
                  setChosenJob(value);
                  setChosenStage("");
                }}
              />
              <Select
                label="Stage"
                id="timer-stage"
                value={stage}
                options={(job?.stages ?? []).map((s) => ({ value: s, label: s }))}
                onValueChange={setChosenStage}
              />
              {running ? null : (
                <Button
                  block
                  className="bb-btn--big"
                  loading={busy === "start"}
                  onClick={() => void start()}
                >
                  Start the timer
                </Button>
              )}
            </div>
          </Card>
          <Card title="Add time by hand">
            <div className="stack">
              <div className="bb-two">
                <NumberInput
                  label="Hours"
                  id="timer-hours"
                  suffix="h"
                  value={hours}
                  error={errors.hours}
                  onValueChange={setHours}
                />
                <NumberInput
                  label="Minutes"
                  id="timer-minutes"
                  suffix="min"
                  value={minutes}
                  error={errors.minutes}
                  onValueChange={setMinutes}
                />
              </div>
              <Button loading={busy === "add"} onClick={() => void add()}>
                Add this time
              </Button>
            </div>
          </Card>
        </>
      )}

      {outbox.online ? (
        <ButtonLink variant="secondary" block href="/app">
          Open the full Benchbook
        </ButtonLink>
      ) : null}
      <NoSignalCard />
    </>
  );
}
