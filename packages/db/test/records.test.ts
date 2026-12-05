import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type DbConnection, type DemoSeed } from "../src/index";
import { attempt, one, rolledBack, seededDb } from "./helpers";

/** The records a shop cannot fake: the audit log, and events that hold no personal data. */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

describe("the audit log", () => {
  it("records who changed which row and which columns, never the values", async () => {
    await rolledBack(db, (tx) =>
      withUser(tx, seed.shopA.memberId as string, async (as) => {
        const id = seed.shopA.customerIds[0] as string;
        await as.query("update app.customers set phone = '555-0199' where id = $1", [id]);
        const row = await one<Record<string, unknown>>(
          as,
          "select * from app.audit_log where row_id = $1 and action = 'update' order by at desc limit 1",
          [id],
        );
        expect(row).toMatchObject({
          org_id: seed.shopA.orgId,
          actor_user_id: seed.shopA.memberId,
          table_name: "customers",
          changed_columns: ["phone", "updated_at"],
        });
        expect(JSON.stringify(row)).not.toContain("555-0199");
      }),
    );
  });

  it("cannot be written, changed or emptied by the shop", async () => {
    await rolledBack(db, (tx) =>
      withUser(tx, seed.shopA.ownerId, async (as) => {
        for (const sql of [
          `insert into app.audit_log (org_id, action, table_name, row_id) values ('${seed.shopA.orgId}', 'delete', 'quotes', gen_random_uuid())`,
          "update app.audit_log set actor_user_id = null",
          "delete from app.audit_log",
        ]) {
          const r = await attempt(as, sql);
          expect(!r.ok && r.code, sql).toBe("42501");
        }
      }),
    );
  });
});

describe("events", () => {
  it("take a name and a few plain fields", async () => {
    await rolledBack(db, (tx) =>
      withUser(tx, seed.shopA.ownerId, async (as) => {
        const r = await attempt(
          as,
          "insert into app.events (org_id, name, props) values ($1, 'timer_started', $2::jsonb)",
          [
            seed.shopA.orgId,
            JSON.stringify({
              stage: "finish",
              minutes: 30,
              offline: true,
              job: "3f1b2c4d-0000-4000-8000-000000000001",
            }),
          ],
        );
        expect(r.ok).toBe(true);
      }),
    );
  });

  it("refuse a name, an email, free text, nesting, and another shop's id", async () => {
    const bad: [string, unknown][] = [
      [seed.shopA.orgId, { customer: "Casey Example" }],
      [seed.shopA.orgId, { to: "casey@example.com" }],
      [seed.shopA.orgId, { note: "called back, wants oak" }],
      [seed.shopA.orgId, { nested: { a: 1 } }],
      [seed.shopA.orgId, ["a", "b"]],
      [seed.shopB.orgId, {}],
    ];
    for (const [org, props] of bad) {
      await rolledBack(db, (tx) =>
        withUser(tx, seed.shopA.ownerId, async (as) => {
          const r = await attempt(
            as,
            "insert into app.events (org_id, name, props) values ($1, 'quote_sent', $2::jsonb)",
            [org, JSON.stringify(props)],
          );
          expect(r.ok, JSON.stringify(props)).toBe(false);
          if (!r.ok) expect(["23514", "42501"], r.message).toContain(r.code);
        }),
      );
    }
  });
});
