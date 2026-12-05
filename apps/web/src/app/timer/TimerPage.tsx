"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, ButtonLink, Card, NumberInput, Notice, Select, SyncNote } from "@/ui";
import { apiGet } from "@/lib/api-client";
import { MAX_ENTRY_MINUTES } from "@/lib/jobs";
import { cleanKeptJobs } from "@/lib/offline/kept-jobs";
import { forgetThisPerson, refreshKeptJobs } from "@/lib/offline/kept-sync";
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

const isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

/**
 * The page holds no personal data. It reads what this phone keeps for the
 * signed-in person (who they are and the jobs they can time), and with signal
 * it checks that person is still the one signed in. With nothing kept, or after
 * sign-out, it says so and offers sign-in.
 */
export function TimerPage() {
  const [profile, setProfile] = useState<KeptProfile | null>(null);
  const [looked, setLooked] = useState(false);
  const [session, setSession] = useState<Session>("unknown");

  const load = useCallback(async () => {
    try {
      const kept = await getProfile();
      setProfile(kept ? { ...kept, jobs: cleanKeptJobs(kept.jobs) } : null);
    } catch {
      setProfile(null);
    }
    setLooked(true);
  }, []);

  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (!isOnline()) return;
      // With nothing kept on this phone there is nothing to check (and nothing to show).
      const kept = await getProfile().catch(() => null);
      if (!kept) return;
      const me = await apiGet<{ user: { email: string } }>("/api/v1/me");
      if (!alive) return;
      if (me.ok) {
        setSession("signed_in");
        if (kept.email !== me.data.user.email) {
          // Someone else is signed in now: nothing of the earlier person is shown.
          await forgetThisPerson();
        } else {
          await refreshKeptJobs({ userId: kept.userId, shopId: kept.shopId, email: kept.email });
        }
      } else if (me.status === 401) {
        setSession("signed_out");
        await forgetThisPerson();
      }
    };
    void Promise.resolve().then(async () => {
      await load();
      void registerTimerWorker();
      await check();
      if (alive) await load();
    });
    const onOnline = () =>
      void check().then(() => {
        if (alive) void load();
      });
    window.addEventListener("online", onOnline);
    const stopListening = onOutboxChange(() => void load());
    return () => {
      alive = false;
      window.removeEventListener("online", onOnline);
      stopListening();
    };
  }, [load]);

  if (!looked) {
    return (
      <p className="bb-help" role="status">
        Looking at what is saved on this phone.
      </p>
    );
  }
  if (!profile) return <NothingKept session={session} />;
  return <Kept profile={profile} />;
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

function Kept({ profile }: { profile: KeptProfile }) {
  const { userId, shopId, jobs } = profile;
  const timer = useTimer({ userId, shopId });
  const outbox = useOutbox({ userId, shopId });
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
