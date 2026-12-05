"use client";

import { useEffect, useState } from "react";
import { Button, Card, Notice, Select } from "@/ui";
import { apiGet } from "@/lib/api-client";
import { OfflineStoreUnavailable } from "@/lib/offline/store";
import { TimerAlreadyRunning } from "@/lib/offline/timer";
import { formatMinutes } from "@/lib/quotes";
import type { JobEnv } from "./env";

/**
 * The timer for this job: pick a stage, Start, Stop. It runs on the phone, so
 * it works with no signal; stopping saves the time on the phone and it is sent
 * once when there is signal. Only one timer runs at a time, on any job.
 */
export function TimerCard({ env }: { env: JobEnv }) {
  const { job, timer } = env;
  const keys = job.stages.map((s) => s.key);
  const [chosen, setChosen] = useState(keys[0] ?? "");
  const stage = keys.includes(chosen) ? chosen : (keys[0] ?? "");
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const [asking, setAsking] = useState(false);
  const [otherTitle, setOtherTitle] = useState<string | null>(null);

  const running = timer.running;
  const here = running !== null && running.jobId === job.id;
  const elsewhere = running !== null && !here;
  const otherId = elsewhere ? running.jobId : null;

  // Which job the other timer is on, so the maker can be told by name (needs signal; otherwise "another job").
  useEffect(() => {
    if (!otherId) return;
    let alive = true;
    void apiGet<{ job: { title: string } }>(`/api/v1/jobs/${otherId}`).then((res) => {
      if (alive) setOtherTitle(res.ok ? res.data.job.title : null);
    });
    return () => {
      alive = false;
    };
  }, [otherId]);

  async function start() {
    setBusy("start");
    setProblem(undefined);
    setSaved(undefined);
    try {
      await timer.start(job.id, stage);
    } catch (error) {
      setProblem(
        error instanceof TimerAlreadyRunning || error instanceof OfflineStoreUnavailable
          ? error.message
          : "The timer would not start. Try again.",
      );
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
      setProblem(
        error instanceof OfflineStoreUnavailable
          ? error.message
          : "The timer would not stop. Try again.",
      );
    }
    setBusy(null);
    setAsking(false);
  }

  async function throwAway() {
    setProblem(undefined);
    try {
      await timer.discard();
    } catch (error) {
      setProblem(
        error instanceof OfflineStoreUnavailable ? error.message : "That did not work. Try again.",
      );
    }
    setAsking(false);
  }

  return (
    <Card title="Timer">
      <div className="stack">
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        {saved ? <Notice tone="success">{saved}</Notice> : null}
        {here ? (
          <>
            <div>
              <p className="bb-clock" role="timer" aria-label="Time so far">
                {formatMinutes(timer.elapsedMinutes)}
              </p>
              <p className="bb-help">Running on {running.stage}.</p>
            </div>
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
          </>
        ) : elsewhere ? (
          <>
            <Notice tone="warning">
              A timer is running on {otherTitle ?? "another job"}, on {running.stage}. Stop it
              before you start one here.
            </Notice>
            <Button variant="secondary" block loading={busy === "stop"} onClick={() => void stop()}>
              Stop that timer
            </Button>
          </>
        ) : (
          <>
            <Select
              label="Stage"
              id="timer-stage"
              value={stage}
              options={keys.map((k) => ({ value: k, label: k }))}
              onValueChange={setChosen}
            />
            <Button
              block
              className="bb-btn--big"
              loading={busy === "start"}
              onClick={() => void start()}
            >
              Start
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}
