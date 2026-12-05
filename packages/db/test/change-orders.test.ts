import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex, withPublic, withUser, type DbConnection, type DemoSeed } from "../src/index";
import type { Db } from "../src/index";
import { attempt, count, one, rolledBack, seededDb, sendVersion, startChange } from "./helpers";

/**
 * Migration 0007: a change to a job counts only once it is approved. The job
 * keeps its version until then; approving moves it, once; a dropped change
 * never counts, never gets a link and is never approved.
 */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

const approve = (on: Db, token: string, fingerprint: string, name = "Morgan Placeholder") =>
  withPublic(on, (tx) =>
    one<{ status: string; approval_id: string | null }>(
      tx,
      "select * from app.approve_public_quote($1, $2, $3, $4::inet, $5)",
      [sha256Hex(token), fingerprint, name, "198.51.100.7", "Mozilla/5.0 (test phone)"],
    ),
  );

const asA = <T>(on: Db, fn: (tx: Db) => Promise<T>) => withUser(on, seed.shopA.ownerId, fn);
const asB = <T>(on: Db, fn: (tx: Db) => Promise<T>) => withUser(on, seed.shopB.ownerId, fn);

const jobVersion = async (on: Db, jobId: string) =>
  (
    await one<{ quote_version_id: string }>(
      on,
      "select quote_version_id from app.jobs where id = $1",
      [jobId],
    )
  ).quote_version_id;

const changeOf = (on: Db, versionId: string) =>
  one<{ status: string; decided_at: Date | null; previous_version_id: string; job_id: string }>(
    on,
    "select status, decided_at, previous_version_id, job_id from app.change_orders where quote_version_id = $1",
    [versionId],
  );

const quoteStatus = async (on: Db, quoteId: string) =>
  (await one<{ status: string }>(on, "select status from app.quotes where id = $1", [quoteId]))
    .status;

/** Shop B's sent quote, marked approved by hand, with a job on its only version. */
async function jobFromHandApproval(tx: Db): Promise<string> {
  const { quoteId, versionId } = seed.shopB.sent;
  return asB(tx, async (as) => {
    await as.query("update app.quotes set status = 'approved' where id = $1", [quoteId]);
    const job = await one<{ id: string }>(
      as,
      "insert into app.jobs (org_id, quote_id, quote_version_id) values ($1, $2, $3) returning id",
      [seed.shopB.orgId, quoteId, versionId],
    );
    return job.id;
  });
}

describe("starting a change", () => {
  it("the demo job has one open change that starts from the job's own version, and the quote is a draft", async () => {
    const { jobId, quoteId, versionId, changeOrderVersionId } = seed.shopA.openJob;
    const change = await changeOf(db, changeOrderVersionId);
    expect(change).toEqual({
      status: "open",
      decided_at: null,
      previous_version_id: versionId,
      job_id: jobId,
    });
    expect(await jobVersion(db, jobId)).toBe(versionId);
    expect(await quoteStatus(db, quoteId)).toBe("draft");
  });

  it("takes one open change per job: a second is refused", async () => {
    await rolledBack(db, async (tx) => {
      const refused = await asA(tx, (as) => startChange(as, seed.shopA.openJob.jobId)).then(
        () => null,
        (e: { code?: string; constraint?: string }) => ({ code: e.code, constraint: e.constraint }),
      );
      expect(refused).toEqual({ code: "23505", constraint: "change_orders_one_open" });
    });
  });

  it("starts open, from the version the job has now, on a job that is still going (BB006)", async () => {
    const { jobId, quoteId, versionId, changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      await asA(tx, async (as) => {
        // The demo's draft change is dropped by deleting its version, so the job has none open.
        await as.query("delete from app.quote_versions where id = $1", [changeOrderVersionId]);
        expect(
          await count(as, "select count(*) as n from app.change_orders where job_id = $1", [jobId]),
        ).toBe(0);
        const newer = async () =>
          (
            await one<{ id: string }>(
              as,
              `insert into app.quote_versions (org_id, quote_id, engine_input, engine_result, engine_version,
                 materials_cents, labour_cents, extras_cents, cost_cents, price_cents, deposit_cents, fingerprint)
               select org_id, quote_id, engine_input, engine_result, engine_version, materials_cents,
                 labour_cents, extras_cents, cost_cents, price_cents, deposit_cents, fingerprint
                 from app.quote_versions where id = $1
               returning id`,
              [versionId],
            )
          ).id;
        const first = await newer();
        const second = await newer();
        const insert = (status: string, previous: string) =>
          attempt(
            as,
            `insert into app.change_orders (org_id, job_id, quote_id, quote_version_id, previous_version_id, reason, status, decided_at)
             values ($1, $2, $3, $4, $5, 'More shelves', $6, case when $6 = 'open' then null else now() end)`,
            [seed.shopA.orgId, jobId, quoteId, second, previous, status],
          );
        expect(await insert("approved", versionId)).toMatchObject({ ok: false, code: "BB006" });
        expect(await insert("dropped", versionId)).toMatchObject({ ok: false, code: "BB006" });
        // From another version of the same quote, not the one the job has.
        expect(await insert("open", first)).toMatchObject({ ok: false, code: "BB006" });

        for (const status of ["closed", "cancelled"]) {
          await as.query("update app.jobs set status = $2 where id = $1", [jobId, status]);
          expect(await insert("open", versionId), status).toMatchObject({
            ok: false,
            code: "BB006",
          });
          await as.query("update app.jobs set status = 'in_progress' where id = $1", [jobId]);
        }
        expect(await insert("open", versionId)).toMatchObject({ ok: true });
      });
    });
  });
});

describe("approving or dropping a change", () => {
  it("moves an open change to approved or dropped once, sets when, and changes nothing else", async () => {
    const { changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      await asA(tx, async (as) => {
        const update = (sql: string) =>
          attempt(as, sql + " where quote_version_id = $1", [changeOrderVersionId]);
        // A draft change was never sent, so it cannot be approved.
        expect(await update("update app.change_orders set status = 'approved'")).toMatchObject({
          ok: false,
          code: "BB006",
        });
        // The shop may change the status only.
        expect(
          await update("update app.change_orders set reason = 'Something else'"),
        ).toMatchObject({ ok: false, code: "42501" });
        expect(await update("update app.change_orders set status = 'dropped'")).toMatchObject({
          ok: true,
          rowCount: 1,
        });
        const dropped = await changeOf(as, changeOrderVersionId);
        expect(dropped.status).toBe("dropped");
        expect(dropped.decided_at).not.toBeNull();
        for (const status of ["approved", "open", "dropped"]) {
          expect(
            await update(`update app.change_orders set status = '${status}'`),
            status,
          ).toMatchObject({ ok: false, code: "BB006" });
        }
      });
    });
  });

  it("refuses any other change to the row, even from the table's owner", async () => {
    const { changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      for (const sql of [
        "update app.change_orders set reason = 'Something else'",
        "update app.change_orders set status = 'dropped', reason = 'Something else'",
        "update app.change_orders set decided_at = now()",
        "update app.change_orders set previous_version_id = quote_version_id",
      ]) {
        expect(
          await attempt(tx, sql + " where quote_version_id = $1", [changeOrderVersionId]),
          sql,
        ).toMatchObject({ ok: false, code: "BB006" });
      }
    });
  });

  it("a dropped change's version gets no new link (BB005) and is never approved, even through a link left on", async () => {
    const { changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      const sent = await asA(tx, (as) => sendVersion(as, changeOrderVersionId));
      // Dropped without turning the link off (the app turns it off; this checks the database's own rule).
      await asA(tx, (as) =>
        as.query("update app.change_orders set status = 'dropped' where quote_version_id = $1", [
          changeOrderVersionId,
        ]),
      );
      expect((await approve(tx, sent.token, sent.fingerprint)).status).toBe("not_found");
      expect(
        await count(tx, "select count(*) as n from app.approvals where quote_version_id = $1", [
          changeOrderVersionId,
        ]),
      ).toBe(0);
      const link = await asA(tx, (as) =>
        attempt(
          as,
          `insert into app.share_links (org_id, quote_version_id, token_hash, expires_at)
           values ($1, $2, $3, now() + interval '1 day')`,
          [seed.shopA.orgId, changeOrderVersionId, sha256Hex("a-new-token-for-a-dropped-version")],
        ),
      );
      expect(link).toMatchObject({ ok: false, code: "BB005" });
      // Pointing an existing link at it is refused too.
      const moved = await attempt(
        tx,
        "update app.share_links set quote_version_id = $1 where token_hash = $2",
        [changeOrderVersionId, sha256Hex(seed.shopA.sent.token)],
      );
      expect(moved).toMatchObject({ ok: false, code: "BB005" });
    });
  });
});

describe("a job's version", () => {
  it("moves only to the version of its own approved change", async () => {
    const { jobId, versionId, changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      await asA(tx, async (as) => {
        await sendVersion(as, changeOrderVersionId);
        const move = (to: string) =>
          attempt(as, "update app.jobs set quote_version_id = $2 where id = $1", [jobId, to]);
        // Sent but not approved: the job keeps its version.
        expect(await move(changeOrderVersionId)).toMatchObject({ ok: false, code: "BB007" });
        await as.query(
          "update app.change_orders set status = 'approved' where quote_version_id = $1",
          [changeOrderVersionId],
        );
        expect(await move(changeOrderVersionId)).toMatchObject({ ok: true, rowCount: 1 });
        // And never back.
        expect(await move(versionId)).toMatchObject({ ok: false, code: "BB007" });
        expect(await jobVersion(as, jobId)).toBe(changeOrderVersionId);
      });
    });
  });

  it("a job with a change waiting cannot be closed or cancelled (BB007), and can once it is dropped", async () => {
    const { jobId, changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      await asA(tx, async (as) => {
        for (const status of ["closed", "cancelled"]) {
          expect(
            await attempt(as, "update app.jobs set status = $2 where id = $1", [jobId, status]),
            status,
          ).toMatchObject({ ok: false, code: "BB007" });
        }
        // Other moves are fine while it waits.
        expect(
          await attempt(as, "update app.jobs set status = 'done' where id = $1", [jobId]),
        ).toMatchObject({ ok: true });
        await as.query(
          "update app.change_orders set status = 'dropped' where quote_version_id = $1",
          [changeOrderVersionId],
        );
        expect(
          await attempt(as, "update app.jobs set status = 'cancelled' where id = $1", [jobId]),
        ).toMatchObject({ ok: true });
      });
    });
  });

  it("deleting a draft change's version deletes its change order and leaves the job as it was", async () => {
    const { jobId, versionId, changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      const entries = await count(
        tx,
        "select count(*) as n from app.time_entries where job_id = $1",
        [jobId],
      );
      await asA(tx, (as) =>
        as.query("delete from app.quote_versions where id = $1", [changeOrderVersionId]),
      );
      expect(
        await count(tx, "select count(*) as n from app.change_orders where job_id = $1", [jobId]),
      ).toBe(0);
      expect(await jobVersion(tx, jobId)).toBe(versionId);
      expect(
        await count(tx, "select count(*) as n from app.time_entries where job_id = $1", [jobId]),
      ).toBe(entries);
    });
  });
});

describe("the customer's copy of a change", () => {
  it("must carry the change's reason and the earlier total, and a first quote's copy must not (BB003)", async () => {
    const { versionId, changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      await asA(tx, async (as) => {
        await as.query("update app.quote_versions set sent_at = now() where id = $1", [
          changeOrderVersionId,
        ]);
        const v = await one<{ price_cents: number; deposit_cents: number; fingerprint: string }>(
          as,
          "select price_cents, deposit_cents, fingerprint from app.quote_versions where id = $1",
          [changeOrderVersionId],
        );
        const earlier = await one<{ price_cents: number }>(
          as,
          "select price_cents from app.quote_versions where id = $1",
          [versionId],
        );
        const copy = (reason: string | null, earlierCents: number | null) =>
          attempt(
            as,
            `insert into app.public_quotes (org_id, quote_version_id, shop_name, quote_title, lines,
               total_cents, deposit_cents, consent_wording, fingerprint, change_reason, earlier_total_cents)
             values ($1, $2, 'Shop', 'Title', '[]'::jsonb, $3, $4, 'I accept.', $5, $6, $7)`,
            [
              seed.shopA.orgId,
              changeOrderVersionId,
              v.price_cents,
              v.deposit_cents,
              v.fingerprint,
              reason,
              earlierCents,
            ],
          );
        expect(await copy(null, null)).toMatchObject({ ok: false, code: "BB003" });
        expect(await copy("Customer added crown moulding", earlier.price_cents + 1)).toMatchObject({
          ok: false,
          code: "BB003",
        });
        expect(await copy("Something else", earlier.price_cents)).toMatchObject({
          ok: false,
          code: "BB003",
        });
        expect(await copy("Customer added crown moulding", null)).toMatchObject({ ok: false });
        expect(await copy("Customer added crown moulding", earlier.price_cents)).toMatchObject({
          ok: true,
        });
      });
      // A first quote's copy carries no reason.
      const first = seed.shopB.draft;
      await asB(tx, async (as) => {
        await as.query("update app.quote_versions set sent_at = now() where id = $1", [
          first.versionId,
        ]);
        const v = await one<{ price_cents: number; deposit_cents: number; fingerprint: string }>(
          as,
          "select price_cents, deposit_cents, fingerprint from app.quote_versions where id = $1",
          [first.versionId],
        );
        const r = await attempt(
          as,
          `insert into app.public_quotes (org_id, quote_version_id, shop_name, quote_title, lines,
             total_cents, deposit_cents, consent_wording, fingerprint, change_reason, earlier_total_cents)
           values ($1, $2, 'Shop', 'Title', '[]'::jsonb, $3, $4, 'I accept.', $5, 'A reason', 100)`,
          [seed.shopB.orgId, first.versionId, v.price_cents, v.deposit_cents, v.fingerprint],
        );
        expect(r).toMatchObject({ ok: false, code: "BB003" });
      });
    });
  });

  it("the customer's page reads the reason and the earlier total", async () => {
    const { versionId, changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      const sent = await asA(tx, (as) => sendVersion(as, changeOrderVersionId));
      const page = await withPublic(tx, (as) =>
        one<{
          change_reason: string | null;
          earlier_total_cents: number | null;
          version_no: number;
        }>(
          as,
          "select change_reason, earlier_total_cents, version_no from app.public_quote_by_token_hash($1)",
          [sha256Hex(sent.token)],
        ),
      );
      const earlier = await one<{ price_cents: number }>(
        tx,
        "select price_cents from app.quote_versions where id = $1",
        [versionId],
      );
      expect(page.change_reason).toBe("Customer added crown moulding");
      expect(Number(page.earlier_total_cents)).toBe(Number(earlier.price_cents));
      expect(page.version_no).toBe(2);
    });
  });
});

describe("approving a change", () => {
  it("moves the job to the new version once, keeps its time, and says so in a plain event", async () => {
    const { jobId, quoteId, changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      const entries = await count(
        tx,
        "select count(*) as n from app.time_entries where job_id = $1",
        [jobId],
      );
      const sent = await asA(tx, (as) => sendVersion(as, changeOrderVersionId));
      expect(await quoteStatus(tx, quoteId)).toBe("sent");

      const first = await approve(tx, sent.token, sent.fingerprint);
      expect(first.status).toBe("approved");
      expect(await quoteStatus(tx, quoteId)).toBe("approved");
      const change = await changeOf(tx, changeOrderVersionId);
      expect(change.status).toBe("approved");
      expect(change.decided_at).not.toBeNull();
      expect(await jobVersion(tx, jobId)).toBe(changeOrderVersionId);
      expect(
        await count(tx, "select count(*) as n from app.time_entries where job_id = $1", [jobId]),
      ).toBe(entries);
      const events = await tx.query<{ props: Record<string, unknown> }>(
        "select props from app.events where org_id = $1 and name = 'change_order_approved'",
        [seed.shopA.orgId],
      );
      expect(events.rows.map((e) => e.props)).toEqual([{ version_no: 2, by_customer: true }]);

      // Again, under another name: the first approval stands and nothing moves twice.
      const again = await approve(tx, sent.token, sent.fingerprint, "Someone Else");
      expect(again).toMatchObject({ status: "already_approved", approval_id: first.approval_id });
      expect(await jobVersion(tx, jobId)).toBe(changeOrderVersionId);
      expect(
        await count(
          tx,
          "select count(*) as n from app.events where org_id = $1 and name = 'change_order_approved'",
          [seed.shopA.orgId],
        ),
      ).toBe(1);
    });
  });

  it("an approved change cannot be dropped afterwards", async () => {
    const { changeOrderVersionId } = seed.shopA.openJob;
    await rolledBack(db, async (tx) => {
      const sent = await asA(tx, (as) => sendVersion(as, changeOrderVersionId));
      expect((await approve(tx, sent.token, sent.fingerprint)).status).toBe("approved");
      const r = await asA(tx, (as) =>
        attempt(as, "update app.change_orders set status = 'dropped' where quote_version_id = $1", [
          changeOrderVersionId,
        ]),
      );
      expect(r).toMatchObject({ ok: false, code: "BB006" });
    });
  });
});

describe("with the rule that a replaced version cannot be approved (0006)", () => {
  it("an open change, even a draft, replaces the job's version until it is gone", async () => {
    const { token, fingerprint, quoteId, versionId } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      const jobId = await jobFromHandApproval(tx);
      const draft = await asB(tx, (as) => startChange(as, jobId));
      expect((await approve(tx, token, fingerprint)).status).toBe("not_found");

      // The draft is dropped by deleting it: the customer can add their own yes to the job's version.
      await asB(tx, async (as) => {
        await as.query("delete from app.quote_versions where id = $1", [draft]);
        await as.query("update app.quotes set status = 'approved' where id = $1", [quoteId]);
      });
      expect((await approve(tx, token, fingerprint)).status).toBe("approved");
      expect(await jobVersion(tx, jobId)).toBe(versionId);
      expect(await quoteStatus(tx, quoteId)).toBe("approved");
    });
  });

  it("a dropped change does not count as a newer version, and a new change after it does", async () => {
    const { token, fingerprint, quoteId, versionId } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      const jobId = await jobFromHandApproval(tx);
      const change = await asB(tx, (as) => startChange(as, jobId));
      const sent = await asB(tx, (as) => sendVersion(as, change));
      expect((await approve(tx, token, fingerprint)).status).toBe("not_found");

      await asB(tx, async (as) => {
        await as.query(
          "update app.share_links set revoked_at = now() where quote_version_id = $1",
          [change],
        );
        await as.query(
          "update app.change_orders set status = 'dropped' where quote_version_id = $1",
          [change],
        );
        await as.query("update app.quotes set status = 'approved' where id = $1", [quoteId]);
      });
      expect((await approve(tx, sent.token, sent.fingerprint)).status).toBe("not_found");

      // A new change after the dropped one replaces the job's version again.
      await rolledBack(tx, async (inner) => {
        await asB(inner, (as) => startChange(as, jobId));
        expect((await approve(inner, token, fingerprint)).status).toBe("not_found");
      });

      // With only the dropped one, the job's own version can be approved by the customer.
      expect((await approve(tx, token, fingerprint)).status).toBe("approved");
      expect(await jobVersion(tx, jobId)).toBe(versionId);
      expect(await changeOf(tx, change)).toMatchObject({ status: "dropped" });
    });
  });
});
