import { describe, expect, it } from "vitest";
import { cleanKeptJobs, keepableJobs, MAX_KEPT_JOBS } from "@/lib/offline/kept-jobs";

const job = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Job ${id}`,
  customerName: "Made-up Customer",
  status: "open",
  priceCents: 12345,
  loggedMinutes: 10,
  updatedAt: "2026-12-05T10:00:00.000Z",
  stages: ["Design", "Milling"],
  ...extra,
});

describe("keepableJobs", () => {
  it("keeps in progress, then ready to work, then done, and only id, title and stages", () => {
    const answer = {
      jobs: {
        inProgress: [job("b")],
        readyToWork: [job("a")],
        done: [job("d")],
        closed: [job("x")],
        cancelled: [job("y")],
      },
    };
    const kept = keepableJobs(answer);
    expect(kept.map((j) => j.id)).toEqual(["b", "a", "d"]);
    expect(Object.keys(kept[0]!).sort()).toEqual(["id", "stages", "title"]);
    expect(JSON.stringify(kept)).not.toContain("Made-up Customer");
    expect(JSON.stringify(kept)).not.toContain("12345");
  });

  it("never keeps a closed or a cancelled job", () => {
    const kept = keepableJobs({ jobs: { closed: [job("x")], cancelled: [job("y")] } });
    expect(kept).toEqual([]);
  });

  it("leaves out a job that does not look right, and repeats", () => {
    const kept = keepableJobs({
      jobs: {
        inProgress: [
          job("a"),
          job("a"),
          job("", {}),
          job("no-stages", { stages: [] }),
          job("bad-stages", { stages: "Design" }),
          { title: "no id", stages: ["x"] },
          null,
          "text",
        ],
      },
    });
    expect(kept.map((j) => j.id)).toEqual(["a"]);
  });

  it("drops stages that are empty or too long and keeps each once", () => {
    const kept = keepableJobs({
      jobs: { inProgress: [job("a", { stages: ["Design", "", "Design", "x".repeat(41), 7] })] },
    });
    expect(kept[0]!.stages).toEqual(["Design"]);
  });

  it("keeps at most the limit", () => {
    const many = Array.from({ length: MAX_KEPT_JOBS + 20 }, (_, i) => job(`j${i}`));
    expect(keepableJobs({ jobs: { inProgress: many } })).toHaveLength(MAX_KEPT_JOBS);
  });

  it("answers an empty list for anything that is not an answer", () => {
    for (const bad of [null, undefined, 3, "x", {}, { jobs: null }, { jobs: { inProgress: 5 } }]) {
      expect(keepableJobs(bad)).toEqual([]);
    }
  });
});

describe("cleanKeptJobs", () => {
  it("reads back only well-formed jobs", () => {
    expect(
      cleanKeptJobs([{ id: "a", title: "A", stages: ["Work"] }, { id: 4 }, null, "x"]),
    ).toEqual([{ id: "a", title: "A", stages: ["Work"] }]);
    expect(cleanKeptJobs("nope")).toEqual([]);
  });
});
