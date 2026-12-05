import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type Db, type DbConnection, type DemoSeed } from "../src/index";
import { attempt, one, rolledBack, seededDb } from "./helpers";

/** The maker's "what you get" lines on a quote version (migration 0005). */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

const asOwnerA = <T>(tx: Db, fn: (as: Db) => Promise<T>) => withUser(tx, seed.shopA.ownerId, fn);

const setLines = "update app.quote_versions set customer_lines = $2::jsonb where id = $1";

describe("customer lines on a quote version", () => {
  it("start empty and can be written on a draft by the shop", async () => {
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const before = await one<{ customer_lines: unknown }>(
          as,
          "select customer_lines from app.quote_versions where id = $1",
          [seed.shopA.draft.versionId],
        );
        expect(before.customer_lines).toEqual([]);

        const lines = [
          { description: "Walnut dining table, seats eight" },
          { description: "Delivery", quantity: 1, unit: "each" },
        ];
        const r = await attempt(as, setLines, [seed.shopA.draft.versionId, JSON.stringify(lines)]);
        expect(r.ok, r.ok ? "" : r.message).toBe(true);

        const after = await one<{ customer_lines: unknown }>(
          as,
          "select customer_lines from app.quote_versions where id = $1",
          [seed.shopA.draft.versionId],
        );
        expect(after.customer_lines).toEqual(lines);
      }),
    );
  });

  it("refuse anything but a list of plain lines, so a cost or hours cannot ride along", async () => {
    const bad: unknown[] = [
      { description: "Not a list" },
      [{ description: "Table", unit_cost_cents: 12000 }],
      [{ description: "Table", minutes: 600 }],
      [{ description: "Table", margin_percent: 30 }],
      [{ quantity: 2 }],
      ["Table"],
      [{ description: "Table", amount_cents: 12.5 }],
      Array.from({ length: 51 }, (_, i) => ({ description: `Line ${i + 1}` })),
    ];
    for (const value of bad) {
      await rolledBack(db, (tx) =>
        asOwnerA(tx, async (as) => {
          const r = await attempt(as, setLines, [
            seed.shopA.draft.versionId,
            JSON.stringify(value),
          ]);
          expect(r.ok, JSON.stringify(value).slice(0, 80)).toBe(false);
          if (!r.ok) expect(r.code, r.message).toBe("23514");
        }),
      );
    }
  });

  it("are frozen with the version once it is sent", async () => {
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const r = await attempt(as, setLines, [
          seed.shopA.sent.versionId,
          JSON.stringify([{ description: "Changed after sending" }]),
        ]);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.code, r.message).toBe("BB001");
      }),
    );
  });

  it("cannot be read or written by another shop", async () => {
    await rolledBack(db, (tx) =>
      withUser(tx, seed.shopB.ownerId, async (as) => {
        const seen = await as.query("select id from app.quote_versions where id = $1", [
          seed.shopA.draft.versionId,
        ]);
        expect(seen.rows).toHaveLength(0);
        const changed = await as.query(setLines, [
          seed.shopA.draft.versionId,
          JSON.stringify([{ description: "From the wrong shop" }]),
        ]);
        expect(changed.rowCount).toBe(0);
      }),
    );
  });
});
