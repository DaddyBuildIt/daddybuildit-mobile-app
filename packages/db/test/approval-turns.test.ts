import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex, withPublic, withUser, type DbConnection, type DemoSeed } from "../src/index";
import {
  attempt,
  count,
  insertRowSql,
  newerVersionRow,
  one,
  rolledBack,
  seededDb,
} from "./helpers";
import type { Db } from "../src/index";

/**
 * Migration 0006: approving takes turns with the shop's changes, the waste
 * limit matches the pricing engine, and the customer's page learns the shop's
 * time zone.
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

const setStatus = (on: Db, ownerId: string, quoteId: string, status: string) =>
  withUser(on, ownerId, (tx) =>
    tx.query("update app.quotes set status = $2 where id = $1", [quoteId, status]),
  );

const statusOf = async (on: Db, quoteId: string) =>
  (await one<{ status: string }>(on, "select status from app.quotes where id = $1", [quoteId]))
    .status;

/** Adds an unsent version after the given one, the way "change this quote" does. */
async function addNewerVersion(on: Db, ownerId: string, versionId: string): Promise<string> {
  const copy = await newerVersionRow(on, versionId);
  await withUser(on, ownerId, (tx) =>
    tx.query(insertRowSql("quote_versions"), [JSON.stringify(copy)]),
  );
  return String(copy.id);
}

describe("approving a quote the shop has changed or closed", () => {
  it("refuses a link that is still live when the quote is no longer open, writing nothing", async () => {
    const { token, fingerprint, quoteId, versionId } = seed.shopB.sent;
    for (const status of ["draft", "declined", "expired", "cancelled"]) {
      await rolledBack(db, async (tx) => {
        await setStatus(tx, seed.shopB.ownerId, quoteId, status);
        expect((await approve(tx, token, fingerprint)).status, status).toBe("not_found");
        expect(await statusOf(tx, quoteId), status).toBe(status);
        expect(
          await count(tx, "select count(*) as n from app.approvals where quote_version_id = $1", [
            versionId,
          ]),
          status,
        ).toBe(0);
      });
    }
  });

  it("refuses a version that has been replaced by a newer one, and takes it again once the newer one is gone", async () => {
    const { token, fingerprint, quoteId, versionId } = seed.shopB.sent;
    const approvalsBefore = await count(db, "select count(*) as n from app.approvals");
    await rolledBack(db, async (tx) => {
      const newer = await addNewerVersion(tx, seed.shopB.ownerId, versionId);
      expect((await approve(tx, token, fingerprint)).status).toBe("not_found");
      expect(await statusOf(tx, quoteId)).toBe("sent");
      expect(await count(tx, "select count(*) as n from app.approvals")).toBe(approvalsBefore);

      await withUser(tx, seed.shopB.ownerId, (as) =>
        as.query("delete from app.quote_versions where id = $1", [newer]),
      );
      expect((await approve(tx, token, fingerprint)).status).toBe("approved");
      expect(await statusOf(tx, quoteId)).toBe("approved");
    });
  });

  it("lets the customer add their own approval to a quote the shop marked approved by hand", async () => {
    const { token, fingerprint, quoteId, versionId } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      await setStatus(tx, seed.shopB.ownerId, quoteId, "approved");
      expect((await approve(tx, token, fingerprint)).status).toBe("approved");
      expect(await statusOf(tx, quoteId)).toBe("approved");
      expect(
        await count(tx, "select count(*) as n from app.approvals where quote_version_id = $1", [
          versionId,
        ]),
      ).toBe(1);
    });
  });

  it("still answers already_approved for an approved version after the shop starts a newer one", async () => {
    const { token, fingerprint, versionId } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      const first = await approve(tx, token, fingerprint);
      expect(first.status).toBe("approved");
      await addNewerVersion(tx, seed.shopB.ownerId, versionId);
      const again = await approve(tx, token, fingerprint, "Someone Else");
      expect(again.status).toBe("already_approved");
      expect(again.approval_id).toBe(first.approval_id);
    });
  });

  it("never moves a quote that is not sent to approved", async () => {
    const { token, fingerprint, quoteId } = seed.shopB.sent;
    await rolledBack(db, async (tx) => {
      await setStatus(tx, seed.shopB.ownerId, quoteId, "draft");
      await approve(tx, token, fingerprint);
      expect(await statusOf(tx, quoteId)).toBe("draft");
    });
  });
});

describe("the customer's page and the shop's time zone", () => {
  it("is told the time zone of the shop behind the link, and nothing else new", async () => {
    for (const shop of [seed.shopA, seed.shopB]) {
      const zone = await one<{ time_zone: string }>(
        db,
        "select time_zone from app.organizations where id = $1",
        [shop.orgId],
      );
      const page = await withPublic(db, (tx) =>
        one<{ shop_time_zone: string }>(
          tx,
          "select shop_time_zone from app.public_quote_by_token_hash($1)",
          [sha256Hex(shop.sent.token)],
        ),
      );
      expect(page.shop_time_zone).toBe(zone.time_zone);
    }
    const zones = await db.query<{ time_zone: string }>(
      "select distinct time_zone from app.organizations",
    );
    expect(zones.rows.length).toBeGreaterThan(1);
  });
});

describe("waste on a material line", () => {
  it("takes what the pricing engine allows (0 to 1000 percent) and no more", async () => {
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const set = (value: string) =>
          attempt(
            as,
            `update app.quote_lines set waste_percent = ${value}
              where quote_version_id = $1 and kind = 'material'`,
            [seed.shopA.draft.versionId],
          );
        for (const fine of ["0", "12.5", "999.99", "1000", "1000.00"]) {
          const r = await set(fine);
          expect(r.ok, fine).toBe(true);
          if (r.ok) expect(r.rowCount, fine).toBeGreaterThan(0);
        }
        for (const [bad, code] of [
          ["1000.01", "23514"],
          ["1500", "23514"],
          ["-1", "23514"],
          ["100000", "22003"],
        ] as const) {
          const r = await set(bad);
          expect(r.ok, bad).toBe(false);
          if (!r.ok) expect(r.code, bad).toBe(code);
        }
      });
    });
  });
});
