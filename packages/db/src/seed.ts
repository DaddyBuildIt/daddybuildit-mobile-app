import type { Db } from "./db";
import { withPublic, withUser } from "./context";
import { canonicalJson, randomToken, sha256Hex } from "./hash";

/**
 * Demo data: two invented shops with invented people. Every name, address
 * and number here is made up (example.com addresses, 555-01xx phone numbers,
 * a documentation-only internet address). Prices are simple demo sums, not
 * the engine's: the app always recomputes with packages/engine.
 */

export const DEMO_ENGINE_VERSION = "demo-0";

/** How the demo data makes a quote version's fingerprint. */
export function demoFingerprint(v: {
  engineVersion: string;
  engineInput: unknown;
  engineResult: unknown;
}): string {
  return sha256Hex(
    canonicalJson({
      engine_version: v.engineVersion,
      input: v.engineInput,
      result: v.engineResult,
    }),
  );
}

export interface DemoShop {
  orgId: string;
  name: string;
  ownerId: string;
  ownerEmail: string;
  /** A second person in the shop with the member role, if the shop has one. */
  memberId: string | null;
  customerIds: string[];
  /** The kind of work every closed job belongs to. */
  jobTypeId: string;
  /** A quote whose only version has not been sent. */
  draft: { quoteId: string; versionId: string };
  /** A sent quote not yet approved, with a live, an expired and a revoked link. */
  sent: {
    quoteId: string;
    versionId: string;
    fingerprint: string;
    token: string;
    expiredToken: string;
    revokedToken: string;
  };
  /** An approved job in progress, with time logged, one corrected entry and a change order. */
  openJob: {
    jobId: string;
    quoteId: string;
    versionId: string;
    timeEntryIds: string[];
    /** An entry that was corrected: it is marked replaced. */
    replacedEntryId: string;
    /** The unsent version of the job's open change order (the quote is a draft while it is). */
    changeOrderVersionId: string;
  };
  /** Closed jobs of the kind jobTypeId, each with a close-out. */
  closedJobIds: string[];
  /** An offered suggestion for the finish stage, from the closed jobs. */
  suggestionId: string;
}

export interface DemoSeed {
  /** Birchbrook Demo Joinery: an owner, a member, five closed bookcase jobs. */
  shopA: DemoShop;
  /** Oak Lantern Demo Woodshop: one owner, three closed bookcase jobs. */
  shopB: DemoShop;
  /** A signed-up person who belongs to no shop. */
  outsider: { userId: string; email: string };
}

type LineKind = "material" | "labour" | "extra";
interface LineSpec {
  kind: LineKind;
  name: string;
  quantity?: number;
  unit?: string;
  unitCostCents?: number;
  wastePercent?: number;
  stage?: string;
  minutes?: number;
}
interface PricedLine extends LineSpec {
  totalCents: number;
}
interface Priced {
  lines: PricedLine[];
  materialsCents: number;
  labourCents: number;
  extrasCents: number;
  costCents: number;
  priceCents: number;
  depositCents: number;
  engineInput: Record<string, unknown>;
  engineResult: Record<string, unknown>;
  fingerprint: string;
}

const STAGES = ["design", "milling", "joinery", "sanding", "finish", "install"];
const CONSENT =
  "By typing my name I approve this quote, its price and its deposit. This is a demo wording.";

function bookcaseLines(scale: number): LineSpec[] {
  const minutes: Record<string, number> = {
    design: 120,
    milling: 240,
    joinery: 480,
    sanding: 180,
    finish: 240,
    install: 180,
  };
  return [
    {
      kind: "material",
      name: "Walnut, 4/4",
      quantity: 60 * scale,
      unit: "board_foot",
      unitCostCents: 1450,
      wastePercent: 15,
    },
    {
      kind: "material",
      name: "Hardwax oil",
      quantity: 2,
      unit: "each",
      unitCostCents: 3800,
      wastePercent: 0,
    },
    ...STAGES.map((stage) => ({
      kind: "labour" as const,
      name: `Labour: ${stage}`,
      stage,
      minutes: Math.round((minutes[stage] ?? 60) * scale),
    })),
    { kind: "extra", name: "Delivery", quantity: 1, unit: "each", unitCostCents: 7500 },
  ];
}

/** Simple demo sums (the real numbers always come from packages/engine). */
function price(
  lines: LineSpec[],
  rateCents: number,
  marginPercent: number,
  depositPercent: number,
): Priced {
  const priced: PricedLine[] = lines.map((l) => {
    let total = 0;
    if (l.kind === "material") {
      total = Math.round(
        ((l.quantity ?? 0) * (l.unitCostCents ?? 0) * (100 + (l.wastePercent ?? 0))) / 100,
      );
    } else if (l.kind === "labour") {
      total = Math.round(((l.minutes ?? 0) * rateCents) / 60);
    } else {
      total = Math.round((l.quantity ?? 1) * (l.unitCostCents ?? 0));
    }
    return { ...l, totalCents: total };
  });
  const sum = (kind: LineKind) =>
    priced.filter((l) => l.kind === kind).reduce((a, l) => a + l.totalCents, 0);
  const materialsCents = sum("material");
  const labourCents = sum("labour");
  const extrasCents = sum("extra");
  const costCents = materialsCents + labourCents + extrasCents;
  const priceCents = Math.round((costCents * 100) / (100 - marginPercent));
  const depositCents = Math.round((priceCents * depositPercent) / 100);
  const engineInput = { lines, rateCents, marginPercent, depositPercent };
  const engineResult = {
    lines: priced,
    materialsCents,
    labourCents,
    extrasCents,
    costCents,
    priceCents,
    depositCents,
  };
  return {
    lines: priced,
    materialsCents,
    labourCents,
    extrasCents,
    costCents,
    priceCents,
    depositCents,
    engineInput,
    engineResult,
    fingerprint: demoFingerprint({ engineVersion: DEMO_ENGINE_VERSION, engineInput, engineResult }),
  };
}

async function one<T>(tx: Db, sql: string, params: readonly unknown[] = []): Promise<T> {
  const r = await tx.query<T>(sql, params);
  const row = r.rows[0];
  if (!row) throw new Error(`seed: no row from ${sql.slice(0, 60)}`);
  return row;
}

interface ShopPlan {
  orgId: string;
  name: string;
  ownerId: string;
  ownerEmail: string;
  memberId: string | null;
  customers: { name: string; email: string; phone: string; note: string }[];
  closedJobs: number;
  marginPercent: number;
}

async function addVersion(tx: Db, orgId: string, quoteId: string, p: Priced): Promise<string> {
  const v = await one<{ id: string }>(
    tx,
    `insert into app.quote_versions (org_id, quote_id, engine_input, engine_result, engine_version,
       materials_cents, labour_cents, extras_cents, cost_cents, price_cents, deposit_cents, fingerprint)
     values ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
    [
      orgId,
      quoteId,
      JSON.stringify(p.engineInput),
      JSON.stringify(p.engineResult),
      DEMO_ENGINE_VERSION,
      p.materialsCents,
      p.labourCents,
      p.extrasCents,
      p.costCents,
      p.priceCents,
      p.depositCents,
      p.fingerprint,
    ],
  );
  for (const [i, l] of p.lines.entries()) {
    await tx.query(
      `insert into app.quote_lines (org_id, quote_version_id, position, kind, name, quantity, unit,
         unit_cost_cents, waste_percent, stage, minutes, total_cents)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        orgId,
        v.id,
        i,
        l.kind,
        l.name,
        l.quantity ?? null,
        l.unit ?? null,
        l.unitCostCents ?? null,
        l.wastePercent ?? null,
        l.stage ?? null,
        l.minutes ?? null,
        l.totalCents,
      ],
    );
  }
  return v.id;
}

async function addQuote(
  tx: Db,
  orgId: string,
  q: { customerId: string; jobTypeId: string; title: string },
  p: Priced,
): Promise<{ quoteId: string; versionId: string }> {
  const quote = await one<{ id: string }>(
    tx,
    "insert into app.quotes (org_id, customer_id, job_type_id, title) values ($1, $2, $3, $4) returning id",
    [orgId, q.customerId, q.jobTypeId, q.title],
  );
  const versionId = await addVersion(tx, orgId, quote.id, p);
  await tx.query("insert into app.events (org_id, name) values ($1, 'quote_created')", [orgId]);
  return { quoteId: quote.id, versionId };
}

/** Sends a version: freezes it, makes the customer's copy and a link. Returns the raw token. */
async function send(
  tx: Db,
  plan: ShopPlan,
  quoteId: string,
  versionId: string,
  title: string,
  p: Priced,
  paymentLink: string | null,
): Promise<string> {
  await tx.query("update app.quote_versions set sent_at = now() where org_id = $1 and id = $2", [
    plan.orgId,
    versionId,
  ]);
  await tx.query("update app.quotes set status = 'sent' where org_id = $1 and id = $2", [
    plan.orgId,
    quoteId,
  ]);
  await tx.query(
    `insert into app.public_quotes (org_id, quote_version_id, shop_name, quote_title, lines, total_cents,
       deposit_cents, payment_link, consent_wording, fingerprint)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)`,
    [
      plan.orgId,
      versionId,
      plan.name,
      title,
      JSON.stringify([
        { description: title, quantity: 1, unit: "each", amount_cents: p.priceCents },
        { description: "Delivery and installation included" },
      ]),
      p.priceCents,
      p.depositCents,
      paymentLink,
      CONSENT,
      p.fingerprint,
    ],
  );
  const token = randomToken();
  await tx.query(
    "insert into app.share_links (org_id, quote_version_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '30 days')",
    [plan.orgId, versionId, sha256Hex(token)],
  );
  await tx.query(
    "insert into app.events (org_id, name, props) values ($1, 'quote_sent', jsonb_build_object('version_no', 1))",
    [plan.orgId],
  );
  return token;
}

async function approve(db: Db, token: string, fingerprint: string, name: string): Promise<void> {
  await withPublic(db, async (tx) => {
    const r = await one<{ status: string }>(
      tx,
      "select status from app.approve_public_quote($1, $2, $3, $4::inet, $5)",
      [sha256Hex(token), fingerprint, name, "192.0.2.10", "Mozilla/5.0 (demo phone)"],
    );
    if (r.status !== "approved") throw new Error(`seed: approval said ${r.status}`);
  });
}

async function buildShop(db: Db, plan: ShopPlan): Promise<DemoShop> {
  const asOwner = <T>(fn: (tx: Db) => Promise<T>) => withUser(db, plan.ownerId, fn);

  // Setup: rate versions, kinds of work, customers, files.
  const setup = await asOwner(async (tx) => {
    const inputs = (overheadMonthly: number) =>
      JSON.stringify({
        overheadMonthlyCents: overheadMonthly,
        payWantedYearlyCents: 5_500_000,
        helperWagesYearlyCents: 0,
        weeksPerYear: 48,
        hoursPerWeek: 40,
        billablePercent: 50,
      });
    await tx.query(
      "insert into app.rate_settings (org_id, inputs, rate_cents, engine_version) values ($1, $2::jsonb, 6875, $3)",
      [plan.orgId, inputs(100_000), DEMO_ENGINE_VERSION],
    );
    const rate = await one<{ rate_cents: number }>(
      tx,
      "insert into app.rate_settings (org_id, inputs, rate_cents, engine_version) values ($1, $2::jsonb, 7104, $3) returning rate_cents",
      [plan.orgId, inputs(110_000), DEMO_ENGINE_VERSION],
    );
    await tx.query(
      "insert into app.events (org_id, name, props) values ($1, 'rate_setup_done', jsonb_build_object('version', 2))",
      [plan.orgId],
    );
    const jobType = await one<{ id: string }>(
      tx,
      "insert into app.job_types (org_id, name, stages) values ($1, 'Built-in bookcase', $2::jsonb) returning id",
      [plan.orgId, JSON.stringify(STAGES)],
    );
    await tx.query(
      "insert into app.job_types (org_id, name, stages, stage_multipliers) values ($1, 'Small side table', $2::jsonb, $3::jsonb)",
      [
        plan.orgId,
        JSON.stringify(["design", "milling", "joinery", "finish"]),
        JSON.stringify({ finish: 1.1 }),
      ],
    );
    const customerIds: string[] = [];
    // Where each customer came from (migration 0008); the last one has none, as the maker may leave it.
    const sources = ["word_of_mouth", "website", null];
    for (const [i, c] of plan.customers.entries()) {
      const row = await one<{ id: string }>(
        tx,
        "insert into app.customers (org_id, name, email, phone, note, source) values ($1, $2, $3, $4, $5, $6) returning id",
        [
          plan.orgId,
          c.name,
          c.email,
          c.phone,
          c.note,
          i === plan.customers.length - 1 ? null : sources[i % 2],
        ],
      );
      customerIds.push(row.id);
    }
    const slug = plan.orgId.slice(0, 8);
    const exportFile = await one<{ id: string }>(
      tx,
      "insert into app.files (org_id, kind, storage_path, content_type, size_bytes) values ($1, 'export', $2, 'application/zip', 40960) returning id",
      [plan.orgId, `demo/${slug}/exports/everything.zip`],
    );
    const shop = await one<{ payment_link: string | null; default_deposit_percent: string }>(
      tx,
      "select payment_link, default_deposit_percent from app.organizations where id = $1",
      [plan.orgId],
    );
    return {
      rateCents: rate.rate_cents,
      jobTypeId: jobType.id,
      customerIds,
      slug,
      exportFileId: exportFile.id,
      paymentLink: shop.payment_link,
      depositPercent: Number(shop.default_deposit_percent),
    };
  });

  const customerAt = (i: number) => setup.customerIds[i % setup.customerIds.length] as string;
  const priced = (scale: number) =>
    price(bookcaseLines(scale), setup.rateCents, plan.marginPercent, setup.depositPercent);

  // A draft and a sent-but-unapproved quote, with a live, an expired and a revoked link.
  const quotes = await asOwner(async (tx) => {
    const draftPrice = priced(0.5);
    const draft = await addQuote(
      tx,
      plan.orgId,
      { customerId: customerAt(0), jobTypeId: setup.jobTypeId, title: "Oak window seat" },
      draftPrice,
    );
    const sentPrice = priced(1.2);
    const sentTitle = "Walnut wall of shelves";
    const sent = await addQuote(
      tx,
      plan.orgId,
      { customerId: customerAt(1), jobTypeId: setup.jobTypeId, title: sentTitle },
      sentPrice,
    );
    const token = await send(
      tx,
      plan,
      sent.quoteId,
      sent.versionId,
      sentTitle,
      sentPrice,
      setup.paymentLink,
    );
    const expiredToken = randomToken();
    const revokedToken = randomToken();
    await tx.query(
      "insert into app.share_links (org_id, quote_version_id, token_hash, expires_at) values ($1, $2, $3, now() - interval '1 day')",
      [plan.orgId, sent.versionId, sha256Hex(expiredToken)],
    );
    await tx.query(
      "insert into app.share_links (org_id, quote_version_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '30 days')",
      [plan.orgId, sent.versionId, sha256Hex(revokedToken)],
    );
    await tx.query(
      "update app.share_links set revoked_at = now() where org_id = $1 and token_hash = $2",
      [plan.orgId, sha256Hex(revokedToken)],
    );
    return {
      draft,
      sent: { ...sent, fingerprint: sentPrice.fingerprint, token, expiredToken, revokedToken },
    };
  });

  // Approved quotes that become jobs.
  const approvedJob = async (i: number, scale: number) => {
    const p = priced(scale);
    const title = `Built-in bookcase ${i + 1}`;
    const made = await asOwner(async (tx) => {
      const q = await addQuote(
        tx,
        plan.orgId,
        { customerId: customerAt(i), jobTypeId: setup.jobTypeId, title },
        p,
      );
      const token = await send(tx, plan, q.quoteId, q.versionId, title, p, setup.paymentLink);
      return { ...q, token };
    });
    await approve(
      db,
      made.token,
      p.fingerprint,
      plan.customers[i % plan.customers.length]?.name ?? "Demo Customer",
    );
    const job = await asOwner((tx) =>
      one<{ id: string }>(
        tx,
        "insert into app.jobs (org_id, quote_id, quote_version_id, deposit_cents) values ($1, $2, $3, $4) returning id",
        [plan.orgId, made.quoteId, made.versionId, p.depositCents],
      ),
    );
    return { jobId: job.id, quoteId: made.quoteId, versionId: made.versionId, priced: p };
  };

  // Closed jobs: time by stage (finish always runs long), expenses, close-out.
  const closedJobIds: string[] = [];
  for (let i = 0; i < plan.closedJobs; i++) {
    const job = await approvedJob(i, 1 + i * 0.1);
    await asOwner(async (tx) => {
      const stages: Record<string, { quoted_minutes: number; actual_minutes: number }> = {};
      let actualMinutes = 0;
      for (const line of job.priced.lines.filter((l) => l.kind === "labour")) {
        const stage = line.stage as string;
        const factor =
          stage === "finish" ? 1.3 + (i % 3) * 0.05 : 1 + ((i + stage.length) % 3) * 0.05;
        const minutes = Math.round((line.minutes ?? 0) * factor);
        actualMinutes += minutes;
        stages[stage] = { quoted_minutes: line.minutes ?? 0, actual_minutes: minutes };
        await tx.query(
          `insert into app.time_entries (org_id, job_id, stage, started_at, ended_at, minutes)
           values ($1, $2, $3, now() - interval '20 days', now() - interval '20 days' + make_interval(mins => $4), $4)`,
          [plan.orgId, job.jobId, stage, minutes],
        );
      }
      const materials = Math.round(job.priced.materialsCents * 1.08);
      await tx.query(
        "insert into app.expenses (org_id, job_id, kind, name, amount_cents, spent_on) values ($1, $2, 'material', 'Walnut and oil', $3, current_date - 25)",
        [plan.orgId, job.jobId, materials],
      );
      await tx.query(
        "insert into app.expenses (org_id, job_id, kind, name, amount_cents, spent_on) values ($1, $2, 'extra', 'Delivery van hire', 9000, current_date - 21)",
        [plan.orgId, job.jobId],
      );
      const actualCost = materials + 9000;
      await tx.query(
        `insert into app.closeouts (org_id, job_id, snapshot, price_cents, actual_cost_cents, profit_per_hour_cents, engine_version, closed_at, over_reason)
         values ($1, $2, $3::jsonb, $4, $5, $6, $7, now() - interval '18 days', $8)`,
        [
          plan.orgId,
          job.jobId,
          JSON.stringify({
            stages,
            materials: { quoted_cents: job.priced.materialsCents, actual_cents: materials },
            extras: { quoted_cents: job.priced.extrasCents, actual_cents: 9000 },
          }),
          job.priced.priceCents,
          actualCost,
          Math.round(((job.priced.priceCents - actualCost) * 60) / actualMinutes),
          DEMO_ENGINE_VERSION,
          // Finish always ran long; the maker said why on every other job (migration 0008).
          i % 2 === 0 ? "underestimated" : null,
        ],
      );
      await tx.query(
        "update app.jobs set status = 'closed', deposit_received_at = now() - interval '30 days' where org_id = $1 and id = $2",
        [plan.orgId, job.jobId],
      );
      await tx.query("insert into app.events (org_id, name) values ($1, 'job_closed')", [
        plan.orgId,
      ]);
    });
    closedJobIds.push(job.jobId);
  }

  // The job in progress: deposit in, time logged, one entry corrected, a change order.
  const open = await approvedJob(plan.closedJobs, 1.1);
  const openDetails = await asOwner(async (tx) => {
    await tx.query(
      "update app.jobs set status = 'in_progress', deposit_received_at = now() - interval '3 days', deposit_note = 'Paid through the payment link' where org_id = $1 and id = $2",
      [plan.orgId, open.jobId],
    );
    await tx.query("insert into app.events (org_id, name) values ($1, 'deposit_marked')", [
      plan.orgId,
    ]);
    const ids: string[] = [];
    for (const [stage, minutes] of [
      ["design", 130],
      ["milling", 250],
      ["joinery", 90],
    ] as const) {
      const r = await one<{ id: string }>(
        tx,
        `insert into app.time_entries (org_id, job_id, stage, started_at, ended_at, minutes, note)
         values ($1, $2, $3, now() - interval '2 days', now() - interval '2 days' + make_interval(mins => $4), $4, 'Demo entry') returning id`,
        [plan.orgId, open.jobId, stage, minutes],
      );
      ids.push(r.id);
      await tx.query(
        "insert into app.events (org_id, name, props) values ($1, 'time_logged', jsonb_build_object('stage', $2::text, 'minutes', $3::int))",
        [plan.orgId, stage, minutes],
      );
    }
    // The joinery entry was too short: add the right one, mark the old one replaced.
    const wrongId = ids[2] as string;
    const fixed = await one<{ id: string }>(
      tx,
      "insert into app.time_entries (org_id, job_id, stage, minutes, note) values ($1, $2, 'joinery', 190, 'Corrected: forgot to stop the timer') returning id",
      [plan.orgId, open.jobId],
    );
    await tx.query(
      "update app.time_entries set replaced_by_id = $3 where org_id = $1 and id = $2",
      [plan.orgId, wrongId, fixed.id],
    );
    ids.push(fixed.id);
    // The receipt photo records the job it was added to (migration 0008).
    const receipt = await one<{ id: string }>(
      tx,
      "insert into app.files (org_id, kind, storage_path, content_type, size_bytes, job_id) values ($1, 'receipt', $2, 'image/jpeg', 182044, $3) returning id",
      [plan.orgId, `demo/${setup.slug}/receipts/lumber-yard.jpg`, open.jobId],
    );
    await tx.query(
      "insert into app.expenses (org_id, job_id, kind, name, amount_cents, receipt_file_id) values ($1, $2, 'material', 'Walnut from the lumber yard', 98400, $3)",
      [plan.orgId, open.jobId, receipt.id],
    );
    await tx.query("insert into app.events (org_id, name) values ($1, 'receipt_added')", [
      plan.orgId,
    ]);
    const changed = price(
      [
        ...bookcaseLines(1.1),
        { kind: "extra", name: "Crown moulding", quantity: 1, unit: "each", unitCostCents: 22000 },
      ],
      setup.rateCents,
      plan.marginPercent,
      setup.depositPercent,
    );
    const changeVersionId = await addVersion(tx, plan.orgId, open.quoteId, changed);
    await tx.query(
      "insert into app.change_orders (org_id, job_id, quote_id, quote_version_id, previous_version_id, reason) values ($1, $2, $3, $4, $5, 'Customer added crown moulding')",
      [plan.orgId, open.jobId, open.quoteId, changeVersionId, open.versionId],
    );
    // While a change is a draft, the quote is a draft too (as the app leaves it).
    await tx.query("update app.quotes set status = 'draft' where org_id = $1 and id = $2", [
      plan.orgId,
      open.quoteId,
    ]);
    await tx.query("insert into app.events (org_id, name) values ($1, 'change_order_started')", [
      plan.orgId,
    ]);
    return { timeEntryIds: ids, replacedEntryId: wrongId, changeOrderVersionId: changeVersionId };
  });

  // Learning, records and data requests.
  const suggestionId = await asOwner(async (tx) => {
    const s = await one<{ id: string }>(
      tx,
      "insert into app.suggestions (org_id, job_type_id, stage, multiplier, engine_version) values ($1, $2, 'finish', 1.350, $3) returning id",
      [plan.orgId, setup.jobTypeId, DEMO_ENGINE_VERSION],
    );
    for (const jobId of closedJobIds) {
      await tx.query(
        "insert into app.suggestion_jobs (org_id, suggestion_id, job_id) values ($1, $2, $3)",
        [plan.orgId, s.id, jobId],
      );
    }
    await tx.query("insert into app.events (org_id, name) values ($1, 'suggestion_shown')", [
      plan.orgId,
    ]);
    await tx.query(
      "insert into app.privacy_requests (org_id, kind, subject_name, subject_email, details) values ($1, 'access', $2, $3, 'Asked for a copy of what the shop keeps about them (demo).')",
      [plan.orgId, plan.customers[0]?.name ?? "Demo Customer", plan.customers[0]?.email ?? null],
    );
    await tx.query(
      "insert into app.exports (org_id, format, status, file_id, completed_at, expires_at) values ($1, 'csv_zip', 'ready', $2, now(), now() + interval '7 days')",
      [plan.orgId, setup.exportFileId],
    );
    await tx.query("insert into app.events (org_id, name) values ($1, 'export_requested')", [
      plan.orgId,
    ]);
    await tx.query(
      "insert into app.idempotency_keys (org_id, key, request_fingerprint, response_status, response_body) values ($1, 'demo-create-quote-1', $2, 201, $3::jsonb)",
      [
        plan.orgId,
        sha256Hex(`demo request ${plan.orgId}`),
        JSON.stringify({ id: quotes.draft.quoteId }),
      ],
    );
    return s.id;
  });

  return {
    orgId: plan.orgId,
    name: plan.name,
    ownerId: plan.ownerId,
    ownerEmail: plan.ownerEmail,
    memberId: plan.memberId,
    customerIds: setup.customerIds,
    jobTypeId: setup.jobTypeId,
    draft: quotes.draft,
    sent: quotes.sent,
    openJob: {
      jobId: open.jobId,
      quoteId: open.quoteId,
      versionId: open.versionId,
      ...openDetails,
    },
    closedJobIds,
    suggestionId,
  };
}

/**
 * Fills an empty, migrated database with two invented shops (see DemoSeed).
 * Shop rows, people and memberships are written as bb_owner (as sign-up and
 * billing would); everything a shop does is written through withUser as its
 * owner, and approvals through withPublic, so the seed uses the same doors as
 * the app.
 */
export async function seedDemo(db: Db): Promise<DemoSeed> {
  const base = await db.tx(async (tx) => {
    await tx.exec("set local role bb_owner");
    const user = (email: string, name: string) =>
      one<{ id: string }>(tx, "insert into app.users (email, name) values ($1, $2) returning id", [
        email,
        name,
      ]);
    const avery = await user("avery.demo@example.com", "Avery Demo");
    const riley = await user("riley.demo@example.com", "Riley Demo");
    const jordan = await user("jordan.sample@example.org", "Jordan Sample");
    const noel = await user("noel.nomember@example.net", "Noel Nomember");
    const org = (name: string, tz: string, link: string | null, deposit: number) =>
      one<{ id: string }>(
        tx,
        "insert into app.organizations (name, time_zone, payment_link, default_deposit_percent) values ($1, $2, $3, $4) returning id",
        [name, tz, link, deposit],
      );
    const a = await org(
      "Birchbrook Demo Joinery",
      "America/New_York",
      "https://pay.example.com/birchbrook-demo",
      50,
    );
    const b = await org("Oak Lantern Demo Woodshop", "America/Chicago", null, 30);
    const member = (orgId: string, userId: string, role: string) =>
      tx.query("insert into app.memberships (org_id, user_id, role) values ($1, $2, $3)", [
        orgId,
        userId,
        role,
      ]);
    await member(a.id, avery.id, "owner");
    await member(a.id, riley.id, "member");
    await member(b.id, jordan.id, "owner");
    await tx.query(
      `insert into app.subscriptions (org_id, provider_customer_id, provider_subscription_id, plan, status, current_period_end)
       values ($1, 'cus_demo_a', 'sub_demo_a', 'solo', 'trialing', now() + interval '14 days'),
              ($2, 'cus_demo_b', 'sub_demo_b', 'solo', 'active', now() + interval '20 days')`,
      [a.id, b.id],
    );
    await tx.query(
      "insert into app.events (org_id, name) values ($1, 'signed_up'), ($2, 'signed_up'), ($1, 'trial_started'), ($2, 'subscribed')",
      [a.id, b.id],
    );
    return { avery: avery.id, riley: riley.id, jordan: jordan.id, noel: noel.id, a: a.id, b: b.id };
  });

  const shopA = await buildShop(db, {
    orgId: base.a,
    name: "Birchbrook Demo Joinery",
    ownerId: base.avery,
    ownerEmail: "avery.demo@example.com",
    memberId: base.riley,
    customers: [
      {
        name: "Casey Example",
        email: "casey@example.com",
        phone: "555-0101",
        note: "Prefers texts (demo)",
      },
      {
        name: "Morgan Placeholder",
        email: "morgan@example.com",
        phone: "555-0102",
        note: "Demo customer",
      },
      {
        name: "Taylor Testcase",
        email: "taylor@example.com",
        phone: "555-0103",
        note: "Demo customer",
      },
    ],
    closedJobs: 5,
    marginPercent: 30,
  });
  const shopB = await buildShop(db, {
    orgId: base.b,
    name: "Oak Lantern Demo Woodshop",
    ownerId: base.jordan,
    ownerEmail: "jordan.sample@example.org",
    memberId: null,
    customers: [
      { name: "Sam Specimen", email: "sam@example.org", phone: "555-0111", note: "Demo customer" },
      {
        name: "Robin Mockwell",
        email: "robin@example.org",
        phone: "555-0112",
        note: "Demo customer",
      },
    ],
    closedJobs: 3,
    marginPercent: 25,
  });

  return { shopA, shopB, outsider: { userId: base.noel, email: "noel.nomember@example.net" } };
}
