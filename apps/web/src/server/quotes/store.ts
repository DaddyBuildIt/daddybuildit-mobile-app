import "server-only";
import type { Db } from "@benchbook/db";
import {
  ENGINE_VERSION,
  type LostReason,
  type QuoteInput,
  type QuoteResult,
} from "@benchbook/engine";
import { randomUUID } from "node:crypto";
import {
  type CustomerLine,
  type EarlierVersion,
  type LinkOpened,
  type PriceNumbers,
  type QuoteDetail,
  type QuoteKind,
  type QuoteChange,
  type QuoteListItem,
  type QuoteStatus,
} from "@/lib/quotes";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { notFound } from "@/server/ids";
import { customerCopy } from "./customer-copy";
import { notDropped } from "./live";
import { quoteFingerprint } from "./fingerprint";
import { buildInput, priceQuote } from "./pricing";
import type { DraftBody } from "./schema";

/** The shop's current shop rate in cents an hour, or null when none is set. */
export async function currentShopRateCents(tx: Db, shopId: string): Promise<number | null> {
  const r = await tx.query<{ rate_cents: number }>(
    `select rate_cents from app.rate_settings where org_id = $1 and is_current
      order by version desc limit 1`,
    [shopId],
  );
  return r.rows[0]?.rate_cents ?? null;
}

export const noShopRate = () =>
  new ApiError(
    409,
    "no_shop_rate",
    "Set your shop rate first. A quote needs it to put a price on your time.",
  );

/** Another shop's customer or kind of job looks exactly like one that is not there. */
async function requireOwn(
  tx: Db,
  shopId: string,
  table: "customers" | "job_types",
  id: string | null,
): Promise<void> {
  if (id === null) return;
  const r = await tx.query(`select 1 from app.${table} where id = $1 and org_id = $2`, [
    id,
    shopId,
  ]);
  if (r.rowCount === 0) throw notFound(table === "customers" ? "customer" : "kind of job");
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export async function listQuotes(
  tx: Db,
  shopId: string,
  status?: QuoteStatus,
): Promise<QuoteListItem[]> {
  const r = await tx.query<{
    id: string;
    title: string;
    status: QuoteStatus;
    customer_name: string | null;
    price_cents: number;
    deposit_cents: number;
    version_no: number;
    updated_at: Date;
  }>(
    `select q.id, q.title, q.status, c.name as customer_name,
            v.price_cents, v.deposit_cents, v.version_no, q.updated_at
       from app.quotes q
       left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
       join lateral (
         select lv.price_cents, lv.deposit_cents, lv.version_no from app.quote_versions lv
          where lv.org_id = q.org_id and lv.quote_id = q.id and ${notDropped("lv")}
          order by lv.version_no desc limit 1
       ) v on true
      where q.org_id = $1 and ($2::text is null or q.status = $2)
      order by q.created_at desc, q.id`,
    [shopId, status ?? null],
  );
  return r.rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status,
    customerName: row.customer_name,
    priceCents: row.price_cents,
    depositCents: row.deposit_cents,
    versionNo: row.version_no,
    updatedAt: row.updated_at.toISOString(),
  }));
}

interface QuoteRow {
  id: string;
  title: string;
  status: QuoteStatus;
  customer_id: string | null;
  customer_name: string | null;
  job_type_id: string | null;
  lost_reason: LostReason | null;
  created_at: Date;
  updated_at: Date;
}

interface VersionRow {
  id: string;
  version_no: number;
  engine_input: QuoteInput;
  engine_result: QuoteResult;
  engine_version: string;
  price_cents: number;
  deposit_cents: number;
  customer_lines: CustomerLine[];
  sent_at: Date | null;
  created_at: Date;
  dropped: boolean;
}

/** The quote with its newest version, earlier versions in brief and the shop rate now. Null when not this shop's. */
export async function getQuoteDetail(
  tx: Db,
  shopId: string,
  quoteId: string,
): Promise<QuoteDetail | null> {
  const q = await tx.query<QuoteRow>(
    `select q.id, q.title, q.status, q.customer_id, c.name as customer_name, q.job_type_id,
            q.lost_reason, q.created_at, q.updated_at
       from app.quotes q
       left join app.customers c on c.org_id = q.org_id and c.id = q.customer_id
      where q.id = $1 and q.org_id = $2`,
    [quoteId, shopId],
  );
  const quote = q.rows[0];
  if (!quote) return null;

  const versions = await tx.query<VersionRow>(
    `select v.id, v.version_no, v.engine_input, v.engine_result, v.engine_version, v.price_cents,
            v.deposit_cents, v.customer_lines, v.sent_at, v.created_at,
            not ${notDropped("v")} as dropped
       from app.quote_versions v where v.quote_id = $1 and v.org_id = $2
      order by v.version_no desc`,
    [quoteId, shopId],
  );
  // The newest version that counts: a dropped change to a job never does.
  const newest = versions.rows.find((v) => !v.dropped);
  if (!newest) return null;

  let jobType: QuoteKind | null = null;
  if (quote.job_type_id) {
    const k = await tx.query<{
      id: string;
      name: string;
      stages: string[];
      stage_multipliers: Record<string, number>;
    }>(
      `select id, name, stages, stage_multipliers from app.job_types where id = $1 and org_id = $2`,
      [quote.job_type_id, shopId],
    );
    const row = k.rows[0];
    if (row) {
      jobType = {
        id: row.id,
        name: row.name,
        stages: row.stages,
        stageMultipliers: row.stage_multipliers,
      };
    }
  }

  const earlierVersions: EarlierVersion[] = versions.rows
    .filter((v) => v.id !== newest.id)
    .map((v) => ({
      versionNo: v.version_no,
      priceCents: v.price_cents,
      depositCents: v.deposit_cents,
      sentAt: v.sent_at ? v.sent_at.toISOString() : null,
      createdAt: v.created_at.toISOString(),
      ...(v.dropped ? { dropped: true } : {}),
    }));

  const job = await tx.query<{ id: string }>(
    "select id from app.jobs where quote_id = $1 and org_id = $2",
    [quoteId, shopId],
  );

  return {
    id: quote.id,
    title: quote.title,
    status: quote.status,
    customer:
      quote.customer_id && quote.customer_name
        ? { id: quote.customer_id, name: quote.customer_name }
        : null,
    jobType,
    createdAt: quote.created_at.toISOString(),
    updatedAt: quote.updated_at.toISOString(),
    version: {
      id: newest.id,
      versionNo: newest.version_no,
      isDraft: newest.sent_at === null,
      sentAt: newest.sent_at ? newest.sent_at.toISOString() : null,
      engineVersion: newest.engine_version,
      input: newest.engine_input,
      result: newest.engine_result,
      customerLines: newest.customer_lines,
      createdAt: newest.created_at.toISOString(),
    },
    earlierVersions,
    shopRateCents: await currentShopRateCents(tx, shopId),
    jobId: job.rows[0]?.id ?? null,
    change: await changeOfVersion(tx, shopId, newest.id),
    lostReason: quote.lost_reason,
    opened: await currentLinkOpened(tx, shopId, quoteId),
  };
}

/**
 * When the customer opened the quote's current link: the newest link made for
 * a version that counts (a dropped change's never does). Null when the quote
 * has no such link. The database marks a link opened each time the customer's
 * page reads it (migration 0008); the shop can only read these.
 */
export async function currentLinkOpened(
  tx: Db,
  shopId: string,
  quoteId: string,
): Promise<LinkOpened | null> {
  const r = await tx.query<{
    created_at: Date;
    first_opened_at: Date | null;
    last_opened_at: Date | null;
    times_opened: number;
  }>(
    `select l.created_at, l.first_opened_at, l.last_opened_at, l.times_opened
       from app.share_links l
       join app.quote_versions v on v.org_id = l.org_id and v.id = l.quote_version_id
      where l.org_id = $1 and v.quote_id = $2 and ${notDropped("v")}
      order by l.created_at desc, l.id desc limit 1`,
    [shopId, quoteId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    linkCreatedAt: row.created_at.toISOString(),
    firstOpenedAt: row.first_opened_at ? row.first_opened_at.toISOString() : null,
    lastOpenedAt: row.last_opened_at ? row.last_opened_at.toISOString() : null,
    timesOpened: Number(row.times_opened),
  };
}

/** The change to a job that a quote version holds, or null for a version that is not one. */
export async function changeOfVersion(
  tx: Db,
  shopId: string,
  versionId: string,
): Promise<QuoteChange | null> {
  const r = await tx.query<{ job_id: string; reason: string; earlier_total_cents: number }>(
    `select co.job_id, co.reason, pv.price_cents as earlier_total_cents
       from app.change_orders co
       join app.quote_versions pv on pv.org_id = co.org_id and pv.id = co.previous_version_id
      where co.org_id = $1 and co.quote_version_id = $2`,
    [shopId, versionId],
  );
  const row = r.rows[0];
  return row
    ? { jobId: row.job_id, reason: row.reason, earlierTotalCents: row.earlier_total_cents }
    : null;
}

/** The cleaned copy of the newest version, or null when the quote is not this shop's. */
export async function getCustomerCopy(tx: Db, shopId: string, quoteId: string) {
  const q = await tx.query<{ title: string; shop_name: string }>(
    `select q.title, o.name as shop_name
       from app.quotes q join app.organizations o on o.id = q.org_id
      where q.id = $1 and q.org_id = $2`,
    [quoteId, shopId],
  );
  const quote = q.rows[0];
  if (!quote) return null;
  const v = await tx.query<{
    id: string;
    price_cents: number;
    deposit_cents: number;
    customer_lines: CustomerLine[];
  }>(
    `select v.id, v.price_cents, v.deposit_cents, v.customer_lines from app.quote_versions v
      where v.quote_id = $1 and v.org_id = $2 and ${notDropped("v")}
      order by v.version_no desc limit 1`,
    [quoteId, shopId],
  );
  const version = v.rows[0];
  if (!version) return null;
  const change = await changeOfVersion(tx, shopId, version.id);
  return customerCopy({
    shopName: quote.shop_name,
    title: quote.title,
    customerLines: version.customer_lines,
    priceCents: version.price_cents,
    depositCents: version.deposit_cents,
    change: change ? { reason: change.reason, earlierTotalCents: change.earlierTotalCents } : null,
  });
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** What is stored for one priced version. */
export interface Priced {
  input: QuoteInput;
  result: QuoteResult;
  priceCents: number;
  depositCents: number;
}

function price(body: Parameters<typeof buildInput>[0], shopRateCents: number): Priced {
  const input = buildInput(body, shopRateCents);
  const result = priceQuote(input);
  return {
    input,
    result,
    priceCents: result.priceCents,
    depositCents: result.depositCents ?? 0,
  };
}

/** Prices an exact engine input (a sent version's, with the rate swapped for today's, say). */
export function priceInput(input: QuoteInput): Priced {
  const result = priceQuote(input);
  return { input, result, priceCents: result.priceCents, depositCents: result.depositCents ?? 0 };
}

/** The `quote_lines` rows for a version: materials, then labour, then extras, in order. */
async function writeLines(tx: Db, shopId: string, versionId: string, p: Priced): Promise<void> {
  const rows: unknown[][] = [];
  let position = 0;
  for (const m of p.result.materials) {
    rows.push([
      position++,
      "material",
      m.name,
      m.quantity,
      m.unit,
      m.unitCostCents,
      m.wastePercent,
      null,
      null,
      m.totalCents,
    ]);
  }
  for (const l of p.result.labour) {
    rows.push([
      position++,
      "labour",
      l.stage,
      null,
      null,
      null,
      null,
      l.stage,
      l.minutes,
      l.totalCents,
    ]);
  }
  for (const e of p.result.extras) {
    rows.push([
      position++,
      "extra",
      e.name,
      null,
      null,
      e.totalCents,
      null,
      null,
      null,
      e.totalCents,
    ]);
  }
  for (const r of rows) {
    await tx.query(
      `insert into app.quote_lines
         (org_id, quote_version_id, position, kind, name, quantity, unit, unit_cost_cents,
          waste_percent, stage, minutes, total_cents)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [shopId, versionId, ...r],
    );
  }
}

const money = (r: QuoteResult) => [
  r.materialsSubtotalCents,
  r.labourSubtotalCents,
  r.extrasSubtotalCents,
  r.costCents,
];

export async function createQuote(
  tx: Db,
  shopId: string,
  body: { title: string; customerId: string | null; jobTypeId: string | null },
): Promise<QuoteDetail> {
  const rate = await currentShopRateCents(tx, shopId);
  if (rate === null) throw noShopRate();
  await requireOwn(tx, shopId, "customers", body.customerId);
  await requireOwn(tx, shopId, "job_types", body.jobTypeId);

  const org = await tx.query<{ margin: string; deposit: string }>(
    `select default_margin_percent::text as margin, default_deposit_percent::text as deposit
       from app.organizations where id = $1`,
    [shopId],
  );
  const stages = body.jobTypeId
    ? (
        await tx.query<{ stages: string[] }>(
          "select stages from app.job_types where id = $1 and org_id = $2",
          [body.jobTypeId, shopId],
        )
      ).rows[0]!.stages
    : [];

  // The kind's stages as labour lines at 0 minutes, the shop's defaults, no final rounding.
  const start = {
    materials: [],
    labour: stages.map((stage) => ({ id: randomUUID(), stage, minutes: 0 })),
    extras: [],
    marginPercent: Number(org.rows[0]!.margin),
    finalRounding: "none" as const,
    depositPercent: Number(org.rows[0]!.deposit),
  };
  const priced = price(start, rate);

  const q = await tx.query<{ id: string }>(
    `insert into app.quotes (org_id, customer_id, job_type_id, title)
     values ($1, $2, $3, $4) returning id`,
    [shopId, body.customerId, body.jobTypeId, body.title],
  );
  const quoteId = q.rows[0]!.id;
  await insertVersion(tx, shopId, quoteId, body.title, [], priced);
  await recordEvent(tx, shopId, "quote_created", {
    has_customer: body.customerId !== null,
    has_job_type: body.jobTypeId !== null,
    stage_count: stages.length,
    engine_version: ENGINE_VERSION,
  });
  return (await getQuoteDetail(tx, shopId, quoteId))!;
}

/** Adds a new draft version (the next version number) with its lines and fingerprint. Returns its id. */
export async function insertVersion(
  tx: Db,
  shopId: string,
  quoteId: string,
  title: string,
  customerLines: CustomerLine[],
  p: Priced,
): Promise<string> {
  const fingerprint = quoteFingerprint({
    input: p.input,
    title,
    customerLines,
    priceCents: p.priceCents,
    depositCents: p.depositCents,
  });
  const v = await tx.query<{ id: string }>(
    `insert into app.quote_versions
       (org_id, quote_id, engine_input, engine_result, engine_version,
        materials_cents, labour_cents, extras_cents, cost_cents, price_cents, deposit_cents,
        fingerprint, customer_lines)
     values ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
     returning id`,
    [
      shopId,
      quoteId,
      JSON.stringify(p.input),
      JSON.stringify(p.result),
      p.result.engineVersion,
      ...money(p.result),
      p.priceCents,
      p.depositCents,
      fingerprint,
      JSON.stringify(customerLines),
    ],
  );
  await writeLines(tx, shopId, v.rows[0]!.id, p);
  return v.rows[0]!.id;
}

export const priceChangedNumbers = (rate: number, p: Priced): PriceNumbers => ({
  shopRateCents: rate,
  priceCents: p.priceCents,
  depositCents: p.depositCents,
  costCents: p.result.costCents,
  profitCents: p.result.profitCents,
});

export type SaveOutcome = { saved: QuoteDetail } | { conflict: PriceNumbers } | { missing: true };

/**
 * Replaces the draft version's contents and its lines. The server builds the
 * engine input itself with the shop's CURRENT rate and compares its price
 * with what the screen expected; on a difference it saves nothing.
 */
export async function saveDraft(
  tx: Db,
  shopId: string,
  quoteId: string,
  body: DraftBody,
): Promise<SaveOutcome> {
  const found = await tx.query(
    "select id from app.quotes where id = $1 and org_id = $2 for update",
    [quoteId, shopId],
  );
  if (found.rowCount === 0) return { missing: true };

  const newest = await tx.query<{ id: string; sent_at: Date | null }>(
    `select v.id, v.sent_at from app.quote_versions v
      where v.quote_id = $1 and v.org_id = $2 and ${notDropped("v")}
      order by v.version_no desc limit 1 for update of v`,
    [quoteId, shopId],
  );
  const version = newest.rows[0];
  if (!version) return { missing: true };
  if (version.sent_at !== null) {
    throw new ApiError(
      409,
      "quote_sent",
      "This quote was sent, so it can no longer be changed. Make a new version instead.",
    );
  }

  await requireOwn(tx, shopId, "customers", body.customerId);
  await requireOwn(tx, shopId, "job_types", body.jobTypeId);
  const rate = await currentShopRateCents(tx, shopId);
  if (rate === null) throw noShopRate();

  const p = price(body, rate);
  if (p.priceCents !== body.expectedPriceCents) return { conflict: priceChangedNumbers(rate, p) };

  const lines: CustomerLine[] = body.customerLines.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    unit: l.unit,
  }));
  const fingerprint = quoteFingerprint({
    input: p.input,
    title: body.title,
    customerLines: lines,
    priceCents: p.priceCents,
    depositCents: p.depositCents,
  });
  await tx.query(
    `update app.quote_versions
        set engine_input = $3::jsonb, engine_result = $4::jsonb, engine_version = $5,
            materials_cents = $6, labour_cents = $7, extras_cents = $8, cost_cents = $9,
            price_cents = $10, deposit_cents = $11, fingerprint = $12, customer_lines = $13::jsonb
      where id = $1 and org_id = $2`,
    [
      version.id,
      shopId,
      JSON.stringify(p.input),
      JSON.stringify(p.result),
      p.result.engineVersion,
      ...money(p.result),
      p.priceCents,
      p.depositCents,
      fingerprint,
      JSON.stringify(lines),
    ],
  );
  await tx.query("delete from app.quote_lines where quote_version_id = $1 and org_id = $2", [
    version.id,
    shopId,
  ]);
  await writeLines(tx, shopId, version.id, p);
  await tx.query(
    "update app.quotes set title = $3, customer_id = $4, job_type_id = $5 where id = $1 and org_id = $2",
    [quoteId, shopId, body.title, body.customerId, body.jobTypeId],
  );
  return { saved: (await getQuoteDetail(tx, shopId, quoteId))! };
}

/** Deletes a quote that has never been sent. Returns false when it is not this shop's. */
export async function deleteQuote(tx: Db, shopId: string, quoteId: string): Promise<boolean> {
  const found = await tx.query<{ status: QuoteStatus }>(
    "select status from app.quotes where id = $1 and org_id = $2 for update",
    [quoteId, shopId],
  );
  const quote = found.rows[0];
  if (!quote) return false;
  const sent = await tx.query(
    "select 1 from app.quote_versions where quote_id = $1 and org_id = $2 and sent_at is not null limit 1",
    [quoteId, shopId],
  );
  if (quote.status !== "draft" || sent.rowCount > 0) {
    throw new ApiError(
      409,
      "quote_sent",
      "This quote was sent, so it cannot be deleted. A sent quote stays on record.",
    );
  }
  const count = await tx.query<{ n: number }>(
    "select count(*)::int as n from app.quote_versions where quote_id = $1 and org_id = $2",
    [quoteId, shopId],
  );
  await tx.query("delete from app.quotes where id = $1 and org_id = $2", [quoteId, shopId]);
  await recordEvent(tx, shopId, "quote_deleted", { version_count: count.rows[0]!.n });
  return true;
}
