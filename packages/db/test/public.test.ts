import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex, withPublic, withUser, type DbConnection, type DemoSeed } from "../src/index";
import type { Db } from "../src/index";
import {
  appTables,
  attempt,
  count,
  one,
  rolledBack,
  seededDb,
  sendVersion,
  startChange,
} from "./helpers";

/** The customer's quote page: the role bb_public and its two functions. */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

const read = (tokenHash: string) =>
  withPublic(db, (tx) =>
    tx.query<Record<string, unknown>>("select * from app.public_quote_by_token_hash($1)", [
      tokenHash,
    ]),
  );

const approve = (token: string, fingerprint: string, name = "Morgan Placeholder") =>
  withPublic(db, (tx) =>
    one<{ status: string; approval_id: string | null; approved_at: Date | null }>(
      tx,
      "select * from app.approve_public_quote($1, $2, $3, $4::inet, $5)",
      [sha256Hex(token), fingerprint, name, "198.51.100.7", "Mozilla/5.0 (test phone)"],
    ),
  );

const SHOWN = [
  "approved_at",
  "approved_by_shop",
  "can_approve",
  "change_reason",
  "consent_wording",
  "deposit_cents",
  "earlier_total_cents",
  "fingerprint",
  "lines",
  "link_expires_at",
  "payment_link",
  "quote_title",
  "shop_name",
  "shop_time_zone",
  "total_cents",
  "version_no",
];

describe("reading a quote by its link", () => {
  it("returns one cleaned quote for the hash of a live link", async () => {
    const r = await read(sha256Hex(seed.shopA.sent.token));
    expect(r.rows).toHaveLength(1);
    const q = r.rows[0] as Record<string, unknown>;
    expect(Object.keys(q).sort()).toEqual(SHOWN);
    expect(q.shop_name).toBe("Birchbrook Demo Joinery");
    expect(q.shop_time_zone).toBe("America/New_York");
    expect(q.quote_title).toBe("Walnut wall of shelves");
    expect(q.fingerprint).toBe(seed.shopA.sent.fingerprint);
    expect(q.approved_at).toBeNull();
    // A first quote, not a change to a job.
    expect(q.change_reason).toBeNull();
    expect(q.earlier_total_cents).toBeNull();
    const version = await one<{ price_cents: number; deposit_cents: number }>(
      db,
      "select price_cents, deposit_cents from app.quote_versions where id = $1",
      [seed.shopA.sent.versionId],
    );
    expect(q.total_cents).toBe(version.price_cents);
    expect(q.deposit_cents).toBe(version.deposit_cents);
  });

  it("holds no cost, hours, margin or customer contact, anywhere in it", async () => {
    const q = (await read(sha256Hex(seed.shopA.sent.token))).rows[0] as Record<string, unknown>;
    const text = JSON.stringify(q).toLowerCase();
    for (const word of [
      "cost",
      "minute",
      "hour",
      "margin",
      "markup",
      "labour",
      "waste",
      "email",
      "phone",
      "customer",
    ]) {
      expect(text, word).not.toContain(word);
    }
    for (const line of q.lines as Record<string, unknown>[]) {
      for (const key of Object.keys(line))
        expect(["description", "quantity", "unit", "amount_cents"]).toContain(key);
    }
    const customers = await db.query<{ name: string; email: string; phone: string }>(
      "select name, email, phone from app.customers",
    );
    for (const c of customers.rows) {
      for (const value of [c.name, c.email, c.phone])
        expect(text).not.toContain(value.toLowerCase());
    }
  });

  it("the customer's copy cannot be given a cost or hours field, even by the shop", async () => {
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const r = await attempt(
          as,
          "update app.public_quotes set lines = $2::jsonb where org_id = $1",
          [seed.shopA.orgId, JSON.stringify([{ description: "x", cost_cents: 100 }])],
        );
        expect(r.ok).toBe(false);
      });
      // Since 0010 no role may change a copy at all (BB001), so the lines check is
      // shown on a new copy written by the database owner: it refuses the hours field.
      const r = await attempt(
        tx,
        "update app.public_quotes set lines = $2::jsonb where org_id = $1",
        [seed.shopA.orgId, JSON.stringify([{ description: "Bookcase", minutes: 600 }])],
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("BB001");
      const made = await attempt(
        tx,
        `insert into app.public_quotes (org_id, quote_version_id, shop_name, quote_title, lines,
           total_cents, deposit_cents, consent_wording, fingerprint)
         select org_id, quote_version_id, shop_name, quote_title, $2::jsonb, total_cents,
                deposit_cents, consent_wording, fingerprint
           from app.public_quotes where quote_version_id = $1`,
        [seed.shopA.sent.versionId, JSON.stringify([{ description: "Bookcase", minutes: 600 }])],
      );
      expect(made.ok).toBe(false);
      if (!made.ok) expect(made.code).toBe("23514");
    });
  });

  it("gives the same empty answer for a wrong, an expired and a revoked link", async () => {
    const answers = await Promise.all([
      read(sha256Hex("not-a-real-token")),
      read(sha256Hex(seed.shopA.sent.expiredToken)),
      read(sha256Hex(seed.shopA.sent.revokedToken)),
      read("not even a hash"),
      read(sha256Hex(seed.shopA.sent.token).toUpperCase()),
    ]);
    for (const a of answers) expect(a).toEqual({ rows: [], rowCount: 0 });
  });

  it("records that the quote was viewed, with no personal data", async () => {
    const before = await count(
      db,
      "select count(*) as n from app.events where name = 'quote_viewed' and org_id = $1",
      [seed.shopB.orgId],
    );
    await read(sha256Hex(seed.shopB.sent.token));
    await read(sha256Hex("wrong"));
    const after = await count(
      db,
      "select count(*) as n from app.events where name = 'quote_viewed' and org_id = $1",
      [seed.shopB.orgId],
    );
    expect(after).toBe(before + 1);
  });
});

describe("bb_public can do nothing else", () => {
  it("cannot select from any table", async () => {
    for (const t of await appTables(db)) {
      await rolledBack(db, async (tx) => {
        await withPublic(tx, async (as) => {
          const r = await attempt(as, `select * from app.${t} limit 1`);
          expect(r.ok, t).toBe(false);
          if (!r.ok) expect(r.code, t).toBe("42501");
        });
      });
    }
  });

  it("cannot call the sign-in functions or delete a shop", async () => {
    await rolledBack(db, async (tx) => {
      await withPublic(tx, async (as) => {
        for (const sql of [
          "select app.auth_request_code('x@example.com', repeat('a', 64))",
          "select * from app.auth_session_by_token_hash(repeat('a', 64))",
          `select app.delete_shop('${seed.shopA.orgId}')`,
          "select app.outbox_add('x@example.com', 's', 'b', 'test')",
          "select * from app.member_org_ids()",
        ]) {
          const r = await attempt(as, sql);
          expect(r.ok, sql).toBe(false);
          if (!r.ok) expect(r.code, sql).toBe("42501");
        }
      });
    });
  });
});

describe("approving", () => {
  it("records the exact version and fingerprint, once, however often it is sent", async () => {
    const { token, fingerprint, versionId, quoteId } = seed.shopA.sent;
    const first = await approve(token, fingerprint);
    expect(first.status).toBe("approved");
    const second = await approve(token, fingerprint, "Someone Else");
    expect(second.status).toBe("already_approved");
    expect(second.approval_id).toBe(first.approval_id);
    expect(second.approved_at).toEqual(first.approved_at);

    const rows = await db.query<Record<string, unknown>>(
      "select * from app.approvals where quote_version_id = $1",
      [versionId],
    );
    expect(rows.rows).toHaveLength(1);
    const a = rows.rows[0] as Record<string, unknown>;
    expect(a.fingerprint).toBe(fingerprint);
    expect(a.typed_name).toBe("Morgan Placeholder");
    expect(a.ip_address).toBe("198.51.100.7");
    expect(a.device).toBe("Mozilla/5.0 (test phone)");
    const shown = await one<{ consent_wording: string }>(
      db,
      "select consent_wording from app.public_quotes where quote_version_id = $1",
      [versionId],
    );
    expect(a.consent_wording).toBe(shown.consent_wording);
    const quote = await one<{ status: string }>(db, "select status from app.quotes where id = $1", [
      quoteId,
    ]);
    expect(quote.status).toBe("approved");
    const page = (await read(sha256Hex(token))).rows[0] as Record<string, unknown>;
    expect(page.approved_at).toEqual(first.approved_at);
  });

  it("refuses a different fingerprint, a blank name, and a dead link, writing nothing", async () => {
    const { token, fingerprint, versionId, expiredToken, revokedToken } = seed.shopB.sent;
    const before = await count(db, "select count(*) as n from app.approvals");
    expect((await approve(token, sha256Hex("something else"))).status).toBe("fingerprint_mismatch");
    expect((await approve(token, fingerprint, "   ")).status).toBe("invalid_name");
    expect((await approve(expiredToken, fingerprint)).status).toBe("not_found");
    expect((await approve(revokedToken, fingerprint)).status).toBe("not_found");
    expect((await approve("wrong", fingerprint)).status).toBe("not_found");
    expect(await count(db, "select count(*) as n from app.approvals")).toBe(before);
    expect(
      await count(db, "select count(*) as n from app.approvals where quote_version_id = $1", [
        versionId,
      ]),
    ).toBe(0);
  });
});

/**
 * Whether the page may show the Approve form (migration 0013). The page asks
 * the database, so the answer must be the answer approve_public_quote gives.
 */
describe("whether an approval through the link would be accepted", () => {
  const facts = async (tx: Db, token: string) =>
    withPublic(tx, (as) =>
      one<{ can_approve: boolean; approved_by_shop: boolean; approved_at: Date | null }>(
        as,
        "select can_approve, approved_by_shop, approved_at from app.public_quote_by_token_hash($1)",
        [sha256Hex(token)],
      ),
    );

  /** Tries the approval and says whether the database took it (or had it already). */
  const accepted = async (tx: Db, token: string, fingerprint: string) => {
    const r = await withPublic(tx, (as) =>
      one<{ status: string }>(
        as,
        "select status from app.approve_public_quote($1, $2, 'Morgan Placeholder', '198.51.100.7'::inet, 'test')",
        [sha256Hex(token), fingerprint],
      ),
    );
    return r.status !== "not_found";
  };

  const asB = <T>(tx: Db, fn: (as: Db) => Promise<T>) => withUser(tx, seed.shopB.ownerId, fn);
  const setStatus = (tx: Db, status: string) =>
    asB(tx, (as) =>
      as.query("update app.quotes set status = $2 where id = $1", [
        seed.shopB.sent.quoteId,
        status,
      ]),
    );
  /** The customer said yes in person: the quote is approved and a job stands on its version. */
  const handApproveWithJob = (tx: Db) =>
    asB(tx, async (as) => {
      await as.query("update app.quotes set status = 'approved' where id = $1", [
        seed.shopB.sent.quoteId,
      ]);
      const job = await one<{ id: string }>(
        as,
        "insert into app.jobs (org_id, quote_id, quote_version_id) values ($1, $2, $3) returning id",
        [seed.shopB.orgId, seed.shopB.sent.quoteId, seed.shopB.sent.versionId],
      );
      return job.id;
    });

  it("a sent quote nobody has settled: yes, and not marked by the shop", async () => {
    const { token, fingerprint } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      expect(await facts(tx, token)).toMatchObject({
        can_approve: true,
        approved_by_shop: false,
        approved_at: null,
      });
      expect(await accepted(tx, token, fingerprint)).toBe(true);
    });
  });

  it("approved by hand, newest version: yes, and marked by the shop", async () => {
    const { token, fingerprint } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      await setStatus(tx, "approved");
      expect(await facts(tx, token)).toMatchObject({
        can_approve: true,
        approved_by_shop: true,
        approved_at: null,
      });
      expect(await accepted(tx, token, fingerprint)).toBe(true);
    });
  });

  it("approved by hand, then a change is being written: no, and marked by the shop", async () => {
    const { token, fingerprint } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      const jobId = await handApproveWithJob(tx);
      await asB(tx, (as) => startChange(as, jobId));
      expect(await facts(tx, token)).toMatchObject({
        can_approve: false,
        approved_by_shop: true,
        approved_at: null,
      });
      expect(await accepted(tx, token, fingerprint)).toBe(false);
    });
  });

  it("a change the shop sent: yes for the change, no for the version before it", async () => {
    const { token, fingerprint } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      const jobId = await handApproveWithJob(tx);
      const changeId = await asB(tx, (as) => startChange(as, jobId));
      const sent = await asB(tx, (as) => sendVersion(as, changeId));
      expect(await facts(tx, sent.token)).toMatchObject({
        can_approve: true,
        approved_by_shop: false,
      });
      expect(await facts(tx, token)).toMatchObject({ can_approve: false, approved_by_shop: true });
      expect(await accepted(tx, token, fingerprint)).toBe(false);
      expect(await accepted(tx, sent.token, sent.fingerprint)).toBe(true);
    });
  });

  it("a change that was dropped does not count: the version before it can be approved again", async () => {
    const { token, fingerprint } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      const jobId = await handApproveWithJob(tx);
      const changeId = await asB(tx, (as) => startChange(as, jobId));
      const sent = await asB(tx, (as) => sendVersion(as, changeId));
      await asB(tx, async (as) => {
        await as.query(
          "update app.change_orders set status = 'dropped' where quote_version_id = $1",
          [changeId],
        );
        await as.query("update app.quotes set status = 'approved' where id = $1", [
          seed.shopB.sent.quoteId,
        ]);
      });
      expect(await facts(tx, token)).toMatchObject({ can_approve: true, approved_by_shop: true });
      expect(await accepted(tx, token, fingerprint)).toBe(true);
      // The dropped change itself can never be approved.
      expect(await facts(tx, sent.token)).toMatchObject({ can_approve: false });
      expect(await accepted(tx, sent.token, sent.fingerprint)).toBe(false);
    });
  });

  it("approved by the customer: no form, the approval time is shown, and not marked by the shop", async () => {
    const { token, fingerprint, versionId } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      expect(await accepted(tx, token, fingerprint)).toBe(true);
      const page = await facts(tx, token);
      expect(page).toMatchObject({ can_approve: false, approved_by_shop: false });
      expect(page.approved_at).not.toBeNull();
      // Still so when a job stands on it and the shop is writing a change.
      await asB(tx, async (as) => {
        const job = await one<{ id: string }>(
          as,
          "insert into app.jobs (org_id, quote_id, quote_version_id) values ($1, $2, $3) returning id",
          [seed.shopB.orgId, seed.shopB.sent.quoteId, versionId],
        );
        await startChange(as, job.id);
      });
      const later = await facts(tx, token);
      expect(later).toMatchObject({ can_approve: false, approved_by_shop: false });
      expect(later.approved_at).not.toBeNull();
    });
  });

  it("closed or settled the other way with a link still live: no, and not marked by the shop", async () => {
    const { token, fingerprint } = seed.shopB.sent;
    for (const status of ["declined", "cancelled", "draft", "expired"]) {
      await rolledBack(db, async (tx) => {
        await setStatus(tx, status);
        expect(await facts(tx, token), status).toMatchObject({
          can_approve: false,
          approved_by_shop: false,
        });
        expect(await accepted(tx, token, fingerprint), status).toBe(false);
      });
    }
  });

  it("adds only two yes or no facts, never a status text, a count or a name", async () => {
    const q = (await read(sha256Hex(seed.shopB.sent.token))).rows[0] as Record<string, unknown>;
    expect(typeof q.can_approve).toBe("boolean");
    expect(typeof q.approved_by_shop).toBe("boolean");
  });
});
