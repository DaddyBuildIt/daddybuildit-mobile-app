import { formatCents } from "@benchbook/engine";
import { Card, Notice, PageHeader } from "@/ui";
import { ACTION_LABEL, type GatedAction, type PlanSummary } from "@/lib/plan";
import "./plan.css";

/** The words for how many jobs are closed, such as "2 of 3 free jobs closed". */
export function standingText(plan: PlanSummary): string {
  return `${plan.closedJobs} of ${plan.freeLimit} free ${plan.freeLimit === 1 ? "job" : "jobs"} closed`;
}

/**
 * The Plan screen's content. It only shows: no button here pretends to take
 * a payment, because paying is not open yet and nothing is charged.
 */
export function PlanView({ plan, refused }: { plan: PlanSummary; refused?: GatedAction }) {
  const shown = Math.min(plan.closedJobs, plan.freeLimit);
  const percent = plan.freeLimit === 0 ? 100 : Math.round((shown / plan.freeLimit) * 100);
  const atLimit = plan.state === "limit_reached";
  const limited = atLimit && plan.enforced;

  return (
    <>
      <PageHeader
        title="Plan"
        subtitle="Where your shop stands."
        backHref="/app/more"
        backLabel="More"
      />

      {limited && refused ? (
        <Notice tone="warning" title={`You could not ${ACTION_LABEL[refused]}`}>
          You have closed all the free jobs, so this needs the paid plan. Paying is not open yet.
          Everything else still works, and your data is yours.
        </Notice>
      ) : null}

      <Card title="Your shop">
        <div className="stack">
          {plan.state === "subscribed" ? (
            <p>
              <strong>You are on the paid plan.</strong> Nothing is limited.
            </p>
          ) : (
            <>
              <p>
                <strong>{standingText(plan)}</strong>
              </p>
              <div
                className={`bb-plan-bar${atLimit ? " bb-plan-bar--full" : ""}`}
                role="progressbar"
                aria-label="Free jobs closed"
                aria-valuemin={0}
                aria-valuemax={plan.freeLimit}
                aria-valuenow={shown}
                aria-valuetext={standingText(plan)}
              >
                {/* Width as an attribute, not a style: the page's content policy refuses style attributes. */}
                <svg aria-hidden="true" focusable="false">
                  <rect className="bb-plan-bar__fill" width={`${percent}%`} height="100%" rx="6" />
                </svg>
              </div>
              {!plan.enforced ? (
                <p>
                  Benchbook is free for now. Nothing is limited, and nothing is charged. This is
                  where you stand against the free jobs we plan to offer.
                </p>
              ) : atLimit ? (
                <p>
                  You have closed all {plan.freeLimit} free {plan.freeLimit === 1 ? "job" : "jobs"}.
                  Starting new jobs and sending new quotes now needs the paid plan.
                </p>
              ) : (
                <p>
                  The first {plan.freeLimit} {plan.freeLimit === 1 ? "job" : "jobs"} you close out
                  are free. A job counts once you close it out.
                </p>
              )}
            </>
          )}
        </div>
      </Card>

      <Card title="What changes at the limit">
        <div className="stack">
          <p>When all the free jobs are closed and there is no paid plan, two things need it:</p>
          <ul className="bb-plan-list">
            <li>Starting a new job.</li>
            <li>Sending a new quote.</li>
          </ul>
          <p>
            <strong>Always yours, on any plan:</strong>
          </p>
          <ul className="bb-plan-list">
            <li>Seeing everything you have saved.</li>
            <li>Logging time and expenses on jobs already running.</li>
            <li>Closing out a job.</li>
            <li>Your customer&apos;s link to approve a quote.</li>
            <li>Exporting your data.</li>
            <li>Deleting your account.</li>
          </ul>
        </div>
      </Card>

      <Card title="The paid plan">
        <div className="stack">
          <p>
            <strong>{formatCents(plan.priceCents)} a month</strong> is the price we have in mind. It
            is not final.
          </p>
          <Notice tone="info">
            Paying is not open yet, so there is nothing to buy and nothing is charged. We will tell
            you before that changes.
          </Notice>
        </div>
      </Card>
    </>
  );
}
