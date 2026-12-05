import { ButtonLink, Card } from "@/ui";
import { Mark } from "@/ui/Mark";
import { getSession } from "@/server/context";

export default async function LandingPage() {
  const signedIn = (await getSession()) !== null;
  return (
    <main id="main" tabIndex={-1} className="page">
      <div className="hero">
        <div className="brand">
          <Mark />
          <span>Benchbook</span>
        </div>
        <p className="eyebrow">For small custom wood shops</p>
        <h1>Know what a job has to cost.</h1>
        <p className="lede">
          Tell me, before I say yes, what this job has to cost. Tell me, when it is done, what it
          really paid. Then fix my next quote.
        </p>
        {signedIn ? (
          <ButtonLink href="/app" block>
            Open Benchbook
          </ButtonLink>
        ) : (
          <ButtonLink href="/sign-in" block>
            Sign in
          </ButtonLink>
        )}
      </div>
      <div className="stack">
        <Card title="Before you say yes">
          Work out the price a job has to have, so you do not guess.
        </Card>
        <Card title="When it is done">See what the job really paid for each hour you worked.</Card>
        <Card title="Fix your next quote">Use what you learned so the next price is better.</Card>
      </div>
    </main>
  );
}
