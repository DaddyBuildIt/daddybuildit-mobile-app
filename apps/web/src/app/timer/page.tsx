import type { Metadata } from "next";
import { PageHeader } from "@/ui";
import { TimerPage } from "./TimerPage";

export const metadata: Metadata = { title: "Timer" };

/**
 * The timer page. Its HTML is the same for everyone and holds nothing about
 * anyone, which is why the service worker (public/sw.js) may keep it on the
 * phone. It never reads the session or a cookie here. It is rendered for each
 * request like every page (each answer carries its own script nonce, which
 * the kept copy keeps together with its own content policy). Everything personal is read in the browser, from what this phone keeps for
 * the signed-in person (see TimerPage). The marker below is how the worker
 * knows it fetched this page and not something a network put in its place.
 */
export default function TimerRoute() {
  return (
    <main id="main" tabIndex={-1} className="page" data-bb-page="timer">
      <PageHeader title="Timer" subtitle="Time a job, with or without signal." />
      <TimerPage />
    </main>
  );
}
