// An invented shop for looking around. No real people, no real customers.
import type { CustomerSource, LostReason, OverReason } from "@benchbook/engine";
import { computeJobCloseout, lockVersion, tryRate } from "./calc";
import { DEFAULT_KINDS, DEFAULT_STAGES, emptyState } from "./store-defaults";
import type { AppState, Job, Quote, QuoteDraft } from "./types";

const DAY = 24 * 60 * 60 * 1000;

function dayText(base: Date, daysAgo: number): string {
  const d = new Date(base.getTime() - daysAgo * DAY);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function draft(
  materials: [string, string, "board_foot" | "each" | "square_foot", string, string][],
  labour: [string, string, string][],
  extras: [string, string][],
  opts: { margin: string; rounding: QuoteDraft["rounding"]; deposit: string; includes?: string },
): QuoteDraft {
  return {
    materials: materials.map((m, i) => ({
      id: `m${i + 1}`,
      name: m[0],
      qty: m[1],
      unit: m[2],
      cost: m[3],
      waste: m[4],
    })),
    labour: labour.map((l, i) => ({ id: `l${i + 1}`, stage: l[0], hours: l[1], minutes: l[2] })),
    extras: extras.map((x, i) => ({ id: `e${i + 1}`, name: x[0], amount: x[1] })),
    margin: opts.margin,
    rounding: opts.rounding,
    deposit: opts.deposit,
    includes: opts.includes ?? "",
    taught: false,
    taughtNote: "",
  };
}

export async function buildSample(stamp: () => string): Promise<AppState> {
  const now = stamp();
  const base = new Date(now);
  const state = emptyState(now);
  state.shop = {
    mode: "sample",
    rate: {
      overheadMonthly: "1100",
      payYear: "55000",
      helperYear: "",
      weeks: "48",
      hours: "40",
      billable: "50",
    },
    kinds: [...DEFAULT_KINDS],
    stages: [...DEFAULT_STAGES],
    updatedAt: now,
  };
  const rate = tryRate(state.shop.rate);
  if (!rate) throw new Error("The made-up shop rate should always work.");

  // Open quote 1: a draft.
  const q1: Quote = {
    id: "qsampleshelf",
    jobName: "Oak bookshelf",
    kind: "Bookshelf",
    description: "A tall oak bookshelf with five adjustable shelves.",
    draft: draft(
      [
        ["Red oak boards", "30", "board_foot", "9.50", "15"],
        ["Shelf pins and screws", "1", "each", "24", "0"],
      ],
      [
        ["Design", "1", "0"],
        ["Milling", "3", "0"],
        ["Joinery", "6", "0"],
        ["Sanding", "3", "0"],
        ["Finish", "2", "0"],
      ],
      [],
      {
        margin: "35",
        rounding: "dollar",
        deposit: "50",
        includes: "Solid oak bookshelf\nAdjustable shelves\nHand rubbed oil finish",
      },
    ),
    versions: [],
    approvedAt: null,
    approvedVersion: null,
    jobId: null,
    createdAt: now,
    updatedAt: now,
  };

  // Open quote 2: locked, waiting for a yes.
  const d2 = draft(
    [["Hard maple", "9", "board_foot", "8.75", "20"]],
    [
      ["Milling", "1", "30"],
      ["Joinery", "2", "0"],
      ["Sanding", "1", "0"],
      ["Finish", "1", "0"],
    ],
    [["Delivery", "40"]],
    {
      margin: "30",
      rounding: "five_dollars",
      deposit: "50",
      includes: "Maple side table\nClear satin finish",
    },
  );
  const q2: Quote = {
    id: "qsampleside",
    jobName: "Maple side table",
    kind: "Small piece",
    description: "A small side table in hard maple.",
    draft: null,
    versions: [],
    approvedAt: null,
    approvedVersion: null,
    jobId: null,
    createdAt: now,
    updatedAt: now,
  };
  q2.versions.push(await lockVersion(q2, d2, rate.rateCents, now));

  // The job in progress: an approved quote with time logged.
  const d3 = draft(
    [["Black walnut", "14", "board_foot", "12.50", "20"]],
    [
      ["Design", "1", "0"],
      ["Milling", "2", "30"],
      ["Joinery", "4", "0"],
      ["Sanding", "2", "0"],
      ["Finish", "1", "30"],
    ],
    [["Delivery", "60"]],
    {
      margin: "35",
      rounding: "five_dollars",
      deposit: "50",
      includes: "Walnut coffee table\nHardwax oil finish",
    },
  );
  const q3: Quote = {
    id: "qsamplecoffee",
    jobName: "Walnut coffee table",
    kind: "Small piece",
    description: "A low coffee table in black walnut.",
    draft: null,
    versions: [],
    approvedAt: now,
    approvedVersion: 1,
    jobId: "jsamplecoffee",
    createdAt: now,
    updatedAt: now,
  };
  const v3 = await lockVersion(q3, d3, rate.rateCents, now);
  q3.versions.push(v3);
  const j3: Job = {
    id: "jsamplecoffee",
    quoteId: q3.id,
    versionN: 1,
    name: "Walnut coffee table",
    kind: "Small piece",
    startedAt: now,
    status: "open",
    quotedStages: v3.result.labourByStage.map((s) => ({ stage: s.stage, minutes: s.minutes })),
    quotedMaterialsCents: v3.result.materialsSubtotalCents,
    quotedExtrasCents: v3.result.extrasSubtotalCents,
    quotedPriceCents: v3.result.priceCents,
    depositDueCents: v3.result.depositCents,
    entries: [
      {
        id: "tsample1",
        stage: "Design",
        seconds: 3900,
        date: dayText(base, 3),
        note: "Sketches and a full size drawing",
        source: "hand",
        at: now,
      },
      {
        id: "tsample2",
        stage: "Milling",
        seconds: 9300,
        date: dayText(base, 2),
        note: "",
        source: "hand",
        at: now,
      },
      {
        id: "tsample3",
        stage: "Joinery",
        seconds: 7200,
        date: dayText(base, 1),
        note: "Legs and aprons",
        source: "hand",
        at: now,
      },
    ],
    expenses: [
      {
        id: "xsample1",
        what: "Walnut boards",
        cents: 21500,
        type: "materials",
        date: dayText(base, 4),
        at: now,
      },
    ],
    deposits: [
      { id: "dsample1", cents: v3.result.depositCents ?? 0, date: dayText(base, 4), at: now },
    ],
    closeout: null,
    updatedAt: now,
  };

  // Two quotes the customer said no to: one with a reason, one without.
  const lostSpecs: [string, string, string, LostReason | null, CustomerSource | null][] = [
    ["qsamplebench", "Cedar garden bench", "Cedar", "price", "social"],
    ["qsamplestool", "Pine step stool", "Pine", null, null],
  ];
  for (const [id, name, wood, why, source] of lostSpecs) {
    const lq: Quote = {
      id,
      jobName: name,
      kind: "Small piece",
      description: "",
      draft: null,
      versions: [],
      approvedAt: null,
      approvedVersion: null,
      jobId: null,
      lostAt: now,
      lostReason: why,
      ...(source ? { customerSource: source } : {}),
      createdAt: now,
      updatedAt: now,
    };
    const dl = draft(
      [[wood, "8", "board_foot", "6.50", "15"]],
      [
        ["Milling", "1", "0"],
        ["Joinery", "2", "0"],
        ["Finish", "1", "0"],
      ],
      [],
      { margin: "30", rounding: "dollar", deposit: "50" },
    );
    lq.versions.push(await lockVersion(lq, dl, rate.rateCents, now));
    state.quotes[lq.id] = lq;
  }
  q2.customerSource = "repeat";
  q3.customerSource = "word_of_mouth";

  state.quotes[q1.id] = q1;
  state.quotes[q2.id] = q2;
  state.quotes[q3.id] = q3;
  state.jobs[j3.id] = j3;

  // Four finished dining tables, so suggestions appear.
  const quoted: [string, number][] = [
    ["Design", 90],
    ["Milling", 300],
    ["Joinery", 720],
    ["Sanding", 240],
    ["Finish", 240],
  ];
  const actuals: Record<string, number[]> = {
    Design: [90, 90, 90, 90],
    Milling: [300, 330, 330, 360],
    Joinery: [792, 864, 864, 936],
    Sanding: [312, 336, 336, 360],
    Finish: [216, 240, 240, 264],
  };
  const names = [
    "Maple dining table",
    "Ash dining table",
    "Oak dining table",
    "Cherry dining table",
  ];
  const overReasons: (OverReason | null)[] = [
    "underestimated",
    "underestimated",
    "customer_changes",
    null,
  ];
  names.forEach((name, i) => {
    const job: Job = {
      id: `jsampletable${i + 1}`,
      quoteId: null,
      versionN: null,
      name,
      kind: "Dining table",
      startedAt: now,
      status: "closed",
      quotedStages: quoted.map(([stage, minutes]) => ({ stage, minutes })),
      quotedMaterialsCents: 95524,
      quotedExtrasCents: 15000,
      quotedPriceCents: 478000,
      depositDueCents: 239000,
      entries: quoted.map(([stage], k) => ({
        id: `tsampletable${i + 1}${k}`,
        stage,
        seconds: (actuals[stage]?.[i] ?? 0) * 60,
        date: dayText(base, 40 + i * 10),
        note: "",
        source: "hand" as const,
        at: now,
      })),
      expenses: [
        {
          id: `xsampletable${i + 1}a`,
          what: "Hardwood",
          cents: 101250,
          type: "materials",
          date: dayText(base, 45 + i * 10),
          at: now,
        },
        {
          id: `xsampletable${i + 1}b`,
          what: "Delivery",
          cents: 15000,
          type: "other",
          date: dayText(base, 38 + i * 10),
          at: now,
        },
      ],
      deposits: [
        { id: `dsampletable${i + 1}`, cents: 239000, date: dayText(base, 50 + i * 10), at: now },
      ],
      closeout: {
        priceCents: 478000,
        feePercent: 3,
        closedAt: now,
        ...(overReasons[i] ? { overReason: overReasons[i] } : {}),
        rate: {
          overheadPerHourCents: rate.overheadPerHourCents,
          payPerHourCents: rate.payPerHourCents,
        },
      },
      updatedAt: now,
    };
    // Prove each closed job runs through the engine.
    computeJobCloseout(job, 478000, 3, job.closeout!.rate);
    state.jobs[job.id] = job;
  });

  return state;
}
