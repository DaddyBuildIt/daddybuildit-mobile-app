import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  randomToken,
  sha256Hex,
  withAuth,
  withPublic,
  withUser,
  type Db,
  type DbConnection,
  type DemoSeed,
} from "../src/index";
import { attempt, count, one, rolledBack, seededDb } from "./helpers";

/**
 * Migration 0008: the facts collected with one tap (when a customer opened a
 * link, why a quote was lost, why a job ran over, where a customer came
 * from), the job a receipt photo was added to, the index for old idempotency
 * keys, and checking a sign-in code with the same steps either way.
 */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

interface Opened {
  first_opened_at: Date | null;
  last_opened_at: Date | null;
  times_opened: number;
}

const openedOf = (tx: Db, token: string) =>
  one<Opened>(
    tx,
    "select first_opened_at, last_opened_at, times_opened from app.share_links where token_hash = $1",
    [sha256Hex(token)],
  );

const readLink = (tx: Db, token: string) =>
  withPublic(tx, (p) =>
    p.query("select * from app.public_quote_by_token_hash($1)", [sha256Hex(token)]),
  );

describe("when a customer opened a quote", () => {
  it("a link starts unopened, and each read by the customer's page marks it opened", async () => {
    await rolledBack(db, async (tx) => {
      const token = seed.shopA.sent.token;
      expect(await openedOf(tx, token)).toEqual({
        first_opened_at: null,
        last_opened_at: null,
        times_opened: 0,
      });
      expect((await readLink(tx, token)).rows).toHaveLength(1);
      const first = await openedOf(tx, token);
      expect(first.times_opened).toBe(1);
      expect(first.first_opened_at).not.toBeNull();
      expect(first.last_opened_at).toEqual(first.first_opened_at);
      await readLink(tx, token);
      await readLink(tx, token);
      const third = await openedOf(tx, token);
      expect(third.times_opened).toBe(3);
      expect(third.first_opened_at).toEqual(first.first_opened_at);
      expect(third.last_opened_at!.getTime()).toBeGreaterThanOrEqual(
        first.last_opened_at!.getTime(),
      );
    });
  });

  it("a wrong, expired, revoked or malformed link marks nothing", async () => {
    await rolledBack(db, async (tx) => {
      const before = await tx.query(
        "select id, times_opened, first_opened_at from app.share_links order by id",
      );
      for (const hash of [
        sha256Hex(randomToken()),
        sha256Hex(seed.shopA.sent.expiredToken),
        sha256Hex(seed.shopA.sent.revokedToken),
        "not a hash",
      ]) {
        const r = await withPublic(tx, (p) =>
          p.query("select * from app.public_quote_by_token_hash($1)", [hash]),
        );
        expect(r.rows).toHaveLength(0);
      }
      const after = await tx.query(
        "select id, times_opened, first_opened_at from app.share_links order by id",
      );
      expect(after.rows).toEqual(before.rows);
    });
  });

  it("opening writes no row to the audit log, and still records quote_viewed", async () => {
    await rolledBack(db, async (tx) => {
      const audit = () => count(tx, "select count(*) as n from app.audit_log");
      const viewed = () =>
        count(tx, "select count(*) as n from app.events where name = 'quote_viewed'");
      const [a0, v0] = [await audit(), await viewed()];
      await readLink(tx, seed.shopA.sent.token);
      expect(await audit()).toBe(a0);
      expect(await viewed()).toBe(v0 + 1);
      // A change by the shop to the same link is still written there.
      await withUser(tx, seed.shopA.ownerId, (as) =>
        as.query("update app.share_links set revoked_at = now() where token_hash = $1", [
          sha256Hex(seed.shopA.sent.token),
        ]),
      );
      expect(await audit()).toBe(a0 + 1);
    });
  });

  it("the shop cannot set or change the opened columns, and a new link starts unopened", async () => {
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const upd = await attempt(
          as,
          "update app.share_links set times_opened = 9, first_opened_at = now(), last_opened_at = now() where token_hash = $1",
          [sha256Hex(seed.shopA.sent.token)],
        );
        expect(upd.ok).toBe(false);
        if (!upd.ok) expect(upd.code).toBe("42501");
        const made = await one<Opened>(
          as,
          `insert into app.share_links
             (org_id, quote_version_id, token_hash, expires_at, first_opened_at, last_opened_at, times_opened)
           values ($1, $2, $3, now() + interval '1 day', now(), now(), 7)
           returning first_opened_at, last_opened_at, times_opened`,
          [seed.shopA.orgId, seed.shopA.sent.versionId, sha256Hex(randomToken())],
        );
        expect(made).toEqual({ first_opened_at: null, last_opened_at: null, times_opened: 0 });
      });
    });
  });

  it("the three columns always agree with each other", async () => {
    await rolledBack(db, async (tx) => {
      await tx.exec("set local role bb_owner");
      for (const set of [
        "times_opened = 2",
        "first_opened_at = now()",
        "times_opened = 1, first_opened_at = now()",
        "times_opened = 1, first_opened_at = now(), last_opened_at = now() - interval '1 day'",
        "times_opened = -1",
      ]) {
        const r = await attempt(tx, `update app.share_links set ${set} where token_hash = $1`, [
          sha256Hex(seed.shopA.sent.token),
        ]);
        expect(r.ok, set).toBe(false);
        if (!r.ok) expect(r.code, set).toBe("23514");
      }
    });
  });

  it("shop B never sees when shop A's customer opened a link", async () => {
    await rolledBack(db, async (tx) => {
      await readLink(tx, seed.shopA.sent.token);
      await withUser(tx, seed.shopB.ownerId, async (as) => {
        expect(
          await count(as, "select count(*) as n from app.share_links where times_opened > 0"),
        ).toBe(0);
        expect(
          await count(as, "select count(*) as n from app.share_links where token_hash = $1", [
            sha256Hex(seed.shopA.sent.token),
          ]),
        ).toBe(0);
      });
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        expect(
          await count(as, "select count(*) as n from app.share_links where times_opened > 0"),
        ).toBe(1);
      });
    });
  });
});

describe("why a quote was lost", () => {
  it("is one of the listed reasons, and only on a declined quote", async () => {
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const id = seed.shopA.sent.quoteId;
        const sent = await attempt(
          as,
          "update app.quotes set lost_reason = 'price' where id = $1",
          [id],
        );
        expect(sent.ok).toBe(false);
        if (!sent.ok) expect(sent.code).toBe("23514");
        const declined = await attempt(
          as,
          "update app.quotes set status = 'declined', lost_reason = 'went_elsewhere' where id = $1",
          [id],
        );
        expect(declined.ok && declined.rowCount).toBe(1);
        const other = await attempt(
          as,
          "update app.quotes set lost_reason = 'too expensive' where id = $1",
          [id],
        );
        expect(other.ok).toBe(false);
        if (!other.ok) expect(other.code).toBe("23514");
        // Leaving declined needs the reason cleared with it.
        const reopened = await attempt(as, "update app.quotes set status = 'draft' where id = $1", [
          id,
        ]);
        expect(reopened.ok).toBe(false);
        const cleared = await attempt(
          as,
          "update app.quotes set status = 'draft', lost_reason = null where id = $1",
          [id],
        );
        expect(cleared.ok && cleared.rowCount).toBe(1);
      });
    });
  });

  it("shop A can neither see nor set shop B's", async () => {
    await rolledBack(db, async (tx) => {
      await tx.query(
        "update app.quotes set status = 'declined', lost_reason = 'timing' where id = $1",
        [seed.shopB.sent.quoteId],
      );
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        expect(
          await count(as, "select count(*) as n from app.quotes where lost_reason is not null"),
        ).toBe(0);
        const r = await attempt(as, "update app.quotes set lost_reason = 'price' where id = $1", [
          seed.shopB.sent.quoteId,
        ]);
        expect(r.ok && r.rowCount).toBe(0);
      });
      expect(
        (
          await one<{ lost_reason: string }>(
            tx,
            "select lost_reason from app.quotes where id = $1",
            [seed.shopB.sent.quoteId],
          )
        ).lost_reason,
      ).toBe("timing");
    });
  });
});

describe("why a job ran over", () => {
  it("is written with the close-out and frozen with it", async () => {
    const reasons = await db.query<{ over_reason: string | null }>(
      "select over_reason from app.closeouts where org_id = $1 order by closed_at, id",
      [seed.shopA.orgId],
    );
    expect(reasons.rows.filter((r) => r.over_reason === "underestimated").length).toBe(3);
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const r = await attempt(as, "update app.closeouts set over_reason = 'rework'");
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.code).toBe("42501");
      });
    });
  });

  it("is one of the listed reasons", async () => {
    await rolledBack(db, async (tx) => {
      await tx.exec("set local role bb_owner");
      const r = await attempt(
        tx,
        "update app.closeouts set over_reason = 'the weather' where org_id = $1",
        [seed.shopA.orgId],
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("23514");
    });
  });

  it("shop A never sees shop B's", async () => {
    await withUser(db, seed.shopA.ownerId, async (as) => {
      const seen = await as.query<{ job_id: string }>(
        "select job_id from app.closeouts where over_reason is not null",
      );
      expect(seen.rows.length).toBe(3);
      for (const r of seen.rows) expect(seed.shopB.closedJobIds).not.toContain(r.job_id);
    });
  });
});

describe("where a customer came from", () => {
  it("is one of the listed sources, or empty, and the shop may change it", async () => {
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const id = seed.shopA.customerIds[2]!;
        const ok = await attempt(
          as,
          "update app.customers set source = 'marketplace' where id = $1",
          [id],
        );
        expect(ok.ok && ok.rowCount).toBe(1);
        const bad = await attempt(
          as,
          "update app.customers set source = 'my cousin Pat' where id = $1",
          [id],
        );
        expect(bad.ok).toBe(false);
        if (!bad.ok) expect(bad.code).toBe("23514");
      });
    });
  });

  it("shop A can neither see nor change shop B's", async () => {
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const seen = await as.query<{ id: string }>(
          "select id from app.customers where source is not null",
        );
        expect(seen.rows.map((r) => r.id).sort()).toEqual(
          seed.shopA.customerIds.slice(0, 2).sort(),
        );
        const r = await attempt(as, "update app.customers set source = 'other' where id = $1", [
          seed.shopB.customerIds[0],
        ]);
        expect(r.ok && r.rowCount).toBe(0);
      });
      expect(
        (
          await one<{ source: string }>(tx, "select source from app.customers where id = $1", [
            seed.shopB.customerIds[0],
          ])
        ).source,
      ).toBe("word_of_mouth");
    });
  });
});

describe("a receipt photo records its job", () => {
  it("only a receipt may name a job, and only a job of its own shop", async () => {
    const receipt = await one<{ job_id: string | null }>(
      db,
      "select job_id from app.files where org_id = $1 and kind = 'receipt'",
      [seed.shopA.orgId],
    );
    expect(receipt.job_id).toBe(seed.shopA.openJob.jobId);
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const exportWithJob = await attempt(
          as,
          "insert into app.files (org_id, kind, storage_path, content_type, size_bytes, job_id) values ($1, 'export', 'demo/x/e.zip', 'application/zip', 1, $2)",
          [seed.shopA.orgId, seed.shopA.openJob.jobId],
        );
        expect(exportWithJob.ok).toBe(false);
        if (!exportWithJob.ok) expect(exportWithJob.code).toBe("23514");
        const otherShopsJob = await attempt(
          as,
          "insert into app.files (org_id, kind, storage_path, content_type, size_bytes, job_id) values ($1, 'receipt', 'demo/x/r.jpg', 'image/jpeg', 1, $2)",
          [seed.shopA.orgId, seed.shopB.openJob.jobId],
        );
        expect(otherShopsJob.ok).toBe(false);
        if (!otherShopsJob.ok) expect(otherShopsJob.code).toBe("23503");
        const noJob = await attempt(
          as,
          "insert into app.files (org_id, kind, storage_path, content_type, size_bytes) values ($1, 'receipt', 'demo/x/old.jpg', 'image/jpeg', 1)",
          [seed.shopA.orgId],
        );
        expect(noJob.ok).toBe(true);
      });
    });
  });
});

describe("indexes", () => {
  it("old idempotency keys and a job's receipt photos are found by index", async () => {
    const r = await db.query<{ name: string; def: string }>(
      `select c.relname as name, pg_get_indexdef(c.oid) as def
         from pg_index i join pg_class c on c.oid = i.indexrelid
        where i.indrelid in ('app.idempotency_keys'::regclass, 'app.files'::regclass)`,
    );
    const defs = Object.fromEntries(r.rows.map((x) => [x.name, x.def]));
    expect(defs.idempotency_keys_org_created_idx).toMatch(/\(org_id, created_at\)/);
    expect(defs.files_job_idx).toMatch(/\(org_id, job_id\) WHERE \(job_id IS NOT NULL\)/);
  });
});

describe("checking a sign-in code", () => {
  const verify = (tx: Db, email: string, code: string) =>
    withAuth(tx, (a) =>
      one<{ status: string; attempts_left: number }>(
        a,
        "select status, attempts_left from app.auth_verify_code($1, $2, $3, $4)",
        [email, sha256Hex(code), sha256Hex(randomToken()), "Mozilla/5.0 (test)"],
      ),
    );
  const requestCode = (tx: Db, email: string, code: string) =>
    withAuth(tx, (a) => a.query("select app.auth_request_code($1, $2)", [email, sha256Hex(code)]));

  /** Look-ups of login_codes made in this transaction so far. */
  const lookUps = async (tx: Db) =>
    Number(
      (
        await one<{ n: string }>(
          tx,
          `select (coalesce(seq_scan, 0) + coalesce(idx_scan, 0))::text as n
             from pg_stat_xact_user_tables where relid = 'app.login_codes'::regclass`,
        )
      ).n,
    );

  it("looks up the table the same number of times whether or not a code was asked for", async () => {
    const steps = async (asked: boolean, guess: string) =>
      rolledBack(db, async (tx) => {
        const email = `timing.${randomToken().slice(0, 8).toLowerCase()}@example.com`;
        if (asked) await requestCode(tx, email, "123456");
        const before = await lookUps(tx);
        const answer = await verify(tx, email, guess);
        return { answer, lookUps: (await lookUps(tx)) - before };
      });
    const never = await steps(false, "111111");
    const wrong = await steps(true, "111111");
    expect(never.answer).toEqual({ status: "invalid", attempts_left: 0 });
    expect(wrong.answer).toEqual({ status: "invalid", attempts_left: 4 });
    expect(never.lookUps).toBeGreaterThan(0);
    expect(never.lookUps).toBe(wrong.lookUps);
  });

  it("gives the same answers as before: invalid, expired, locked and ok", async () => {
    await rolledBack(db, async (tx) => {
      const email = "answers.check@example.com";
      expect(await verify(tx, email, "000000")).toEqual({ status: "invalid", attempts_left: 0 });
      await requestCode(tx, email, "654321");
      for (const left of [4, 3, 2, 1]) {
        expect(await verify(tx, email, "000000")).toEqual({
          status: "invalid",
          attempts_left: left,
        });
      }
      expect(await verify(tx, email, "000000")).toEqual({ status: "locked", attempts_left: 0 });
      expect(await verify(tx, email, "654321")).toEqual({ status: "locked", attempts_left: 0 });
      const tries = await one<{ attempts: number }>(
        tx,
        "select attempts from app.login_codes where email = $1",
        [email],
      );
      // A try on a locked code is not counted.
      expect(tries.attempts).toBe(5);

      const late = "answers.late@example.com";
      await requestCode(tx, late, "222222");
      await tx.query(
        "update app.login_codes set expires_at = now() - interval '1 minute' where email = $1",
        [late],
      );
      expect(await verify(tx, late, "222222")).toEqual({ status: "expired", attempts_left: 0 });
      expect(
        (
          await one<{ attempts: number }>(
            tx,
            "select attempts from app.login_codes where email = $1",
            [late],
          )
        ).attempts,
      ).toBe(0);

      const right = "answers.right@example.com";
      await requestCode(tx, right, "333333");
      expect(await verify(tx, right, "333333")).toEqual({ status: "ok", attempts_left: 5 });
    });
  });
});
