import { Card } from "@/ui";

/** What works with no signal and what does not. One place, so every screen says the same. */
export const WORKS_WITH_NO_SIGNAL =
  "Timing a job you have already opened on this phone. Start and stop the timer, or add time by hand. It is saved on the phone and sent once when the signal returns.";
export const NEEDS_SIGNAL = "Making or sending quotes, starting new jobs, and adding photos.";

export function NoSignalCard() {
  return (
    <Card title="Working with no signal">
      <div className="stack">
        <p>
          <strong>What works:</strong> {WORKS_WITH_NO_SIGNAL}
        </p>
        <p>
          <strong>What needs signal:</strong> {NEEDS_SIGNAL}
        </p>
      </div>
    </Card>
  );
}
