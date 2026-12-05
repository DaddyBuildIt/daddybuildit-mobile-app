import type { KindLessons } from "@/lib/closeout";
import type { JobDetail } from "@/lib/jobs";
import type { UseOutbox } from "@/lib/offline/use-outbox";
import type { UseTimer } from "@/lib/offline/use-timer";

/** What every card on the job screen needs. */
export interface JobEnv {
  job: JobDetail;
  userId: string;
  shopId: string;
  timeZone: string;
  /** True when the job still takes time and expenses (not closed, not cancelled). */
  workable: boolean;
  /** Loads the job again from the server. */
  reload: () => Promise<void>;
  /** Puts a job the server just answered with on the screen. */
  setJob: (job: JobDetail) => void;
  /** What the job's kind of work taught, once the job is closed. */
  lessons: KindLessons | null;
  setLessons: (lessons: KindLessons) => void;
  timer: UseTimer;
  outbox: UseOutbox;
  /** Entries saved on this phone for this job and not sent yet. */
  waiting: WaitingEntry[];
}

export interface WaitingEntry {
  id: string;
  stage: string;
  minutes: number;
  note: string | null;
}
