import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type Db, type DbConnection, type DemoSeed } from "../src/index";
import {
  appTables,
  attempt,
  count,
  foreignKeys,
  freshen,
  insertRowSql,
  NO_SHOP_TABLES,
  one,
  rolledBack,
  seededDb,
  shopTables,
  type ForeignKey,
} from "./helpers";

/**
 * Keeping shops apart, for every shop-owned table the catalogue lists. A
 * table added later is covered here without editing this file: if the seed
 * gives it no rows in both shops, the first check fails.
 *
 * Every check runs inside a transaction that is rolled back, as the owner of
 * shop A (role bb_app), against rows of shop B.
 */

let db: DbConnection;
let seed: DemoSeed;
let tables: string[];
let fks: ForeignKey[];

beforeAll(async () => {
  ({ db, seed } = await seededDb());
  tables = await shopTables(db);
  fks = await foreignKeys(db);
});

afterAll(async () => {
  await db.close();
});

const A = () => seed.shopA.orgId;
const B = () => seed.shopB.orgId;

async function rowOf(
  tx: Db,
  table: string,
  org: string,
  where = "true",
): Promise<Record<string, unknown>> {
  const r = await tx.query<{ row: Record<string, unknown> }>(
    `select to_jsonb(t) as row from app.${table} t where org_id = $1 and (${where}) order by id limit 1`,
    [org],
  );
  const row = r.rows[0]?.row;
  if (!row) throw new Error(`no ${table} row in shop ${org}`);
  return row;
}

async function canInsert(tx: Db, table: string): Promise<boolean> {
  return (
    await one<{ ok: boolean }>(tx, "select has_table_privilege('bb_app', $1, 'insert') as ok", [
      `app.${table}`,
    ])
  ).ok;
}

describe("the catalogue's shop-owned tables", () => {
  it("are every table except the five with no shop", async () => {
    const all = await appTables(db);
    expect(tables.length).toBeGreaterThanOrEqual(24);
    expect(all.filter((t) => !tables.includes(t)).sort()).toEqual(NO_SHOP_TABLES);
  });

  it("each hold demo rows in both shops, so no check below is empty", async () => {
    for (const t of tables) {
      expect(
        await count(db, `select count(*) as n from app.${t} where org_id = $1`, [A()]),
        `${t} in A`,
      ).toBeGreaterThan(0);
      expect(
        await count(db, `select count(*) as n from app.${t} where org_id = $1`, [B()]),
        `${t} in B`,
      ).toBeGreaterThan(0);
    }
  });
});

describe("a member of shop A, as bb_app", () => {
  it("sees exactly shop A's rows and none of shop B's, in every table", async () => {
    for (const t of tables) {
      const own = await count(db, `select count(*) as n from app.${t} where org_id = $1`, [A()]);
      await withUser(db, seed.shopA.ownerId, async (tx) => {
        expect(
          await count(tx, `select count(*) as n from app.${t} where org_id = $1`, [B()]),
          t,
        ).toBe(0);
        expect(
          await count(tx, `select count(*) as n from app.${t} where org_id is distinct from $1`, [
            A(),
          ]),
          t,
        ).toBe(0);
        expect(await count(tx, `select count(*) as n from app.${t}`), t).toBe(own);
      });
    }
  });

  it("cannot change or delete any row of shop B (zero rows, or refused)", async () => {
    for (const t of tables) {
      await rolledBack(db, async (tx) => {
        const target = await rowOf(tx, t, B());
        await withUser(tx, seed.shopA.ownerId, async (as) => {
          const moved = await attempt(as, `update app.${t} set org_id = $1 where id = $2`, [
            A(),
            target.id,
          ]);
          if (moved.ok) expect(moved.rowCount, `${t} update`).toBe(0);
          else expect(moved.code, `${t} update: ${moved.message}`).toBe("42501");
          const same = await attempt(as, `update app.${t} set org_id = org_id where id = $1`, [
            target.id,
          ]);
          if (same.ok) expect(same.rowCount, `${t} update`).toBe(0);
          else expect(same.code, `${t} update: ${same.message}`).toBe("42501");
          const gone = await attempt(as, `delete from app.${t} where id = $1`, [target.id]);
          if (gone.ok) expect(gone.rowCount, `${t} delete`).toBe(0);
          else expect(gone.code, `${t} delete: ${gone.message}`).toBe("42501");
        });
        const after = await one<{ row: unknown }>(
          tx,
          `select to_jsonb(t) as row from app.${t} t where id = $1`,
          [target.id],
        );
        expect(after.row, t).toEqual(target);
      });
    }
  });

  it("cannot move a row of its own shop into shop B", async () => {
    for (const t of tables) {
      await rolledBack(db, async (tx) => {
        const own = await rowOf(tx, t, A());
        await withUser(tx, seed.shopA.ownerId, async (as) => {
          const r = await attempt(as, `update app.${t} set org_id = $1 where id = $2`, [
            B(),
            own.id,
          ]);
          if (r.ok) expect(r.rowCount, t).toBe(0);
          else expect(["42501", "23503", "BB001", "BB004"], `${t}: ${r.message}`).toContain(r.code);
        });
        expect((await rowOf(tx, t, A(), `id = '${String(own.id)}'`)).org_id).toBe(A());
      });
    }
  });

  it("cannot insert a row carrying shop B's id", async () => {
    for (const t of tables) {
      await rolledBack(db, async (tx) => {
        const copy = await freshen(tx, t, await rowOf(tx, t, B()), new Set());
        const allowed = await canInsert(tx, t);
        await withUser(tx, seed.shopA.ownerId, async (as) => {
          const r = await attempt(as, insertRowSql(t), [JSON.stringify(copy)]);
          expect(r.ok, `${t} insert with shop B's id was accepted`).toBe(false);
          if (!r.ok) {
            expect(r.code, `${t}: ${r.message}`).toBe("42501");
            if (allowed) expect(r.message, t).toMatch(/row-level security/);
          }
        });
      });
    }
  });

  it("cannot insert a row in shop A that points at a row of shop B, through any link", async () => {
    const links = fks.filter((f) => tables.includes(f.table) && tables.includes(f.refTable));
    expect(links.length).toBeGreaterThanOrEqual(20);
    for (const fk of links) {
      const swapped = fk.columns.filter((c) => c !== "org_id");
      const overlapping = fks
        .filter((f) => f.table === fk.table && f.columns.some((c) => swapped.includes(c)))
        .map((f) => f.name);
      await rolledBack(db, async (tx) => {
        const notNull = swapped.map((c) => `${c} is not null`).join(" and ");
        const source = await rowOf(tx, fk.table, A(), notNull).catch(() =>
          rowOf(tx, fk.table, A()),
        );
        const target = await rowOf(tx, fk.refTable, B());
        const row = await freshen(tx, fk.table, source, new Set(swapped));
        fk.columns.forEach((c, i) => {
          if (c !== "org_id") row[c] = target[fk.refColumns[i] as string];
        });
        expect(row.org_id).toBe(A());

        // Inserting may first trip over the copied row's own unique keys; then
        // the source row is removed (inside this rolled-back transaction).
        const tryAs = async (role: "bb_app" | "bb_owner") =>
          tx.tx(async (sp) => {
            const run = async (removeSource: boolean) =>
              sp.tx(async (inner) => {
                if (removeSource) {
                  await inner.exec("set local role bb_owner");
                  await inner.query(`delete from app.${fk.table} where id = $1`, [source.id]);
                  await inner.exec("reset role");
                }
                if (role === "bb_app") {
                  return withUser(inner, seed.shopA.ownerId, (as) =>
                    attempt(as, insertRowSql(fk.table), [JSON.stringify(row)]),
                  );
                }
                await inner.exec("set local role bb_owner");
                const r = await attempt(inner, insertRowSql(fk.table), [JSON.stringify(row)]);
                await inner.exec("reset role");
                return r;
              });
            const first = await run(false);
            return !first.ok && first.code === "23505" ? run(true) : first;
          });

        const label = `${fk.table} -> ${fk.refTable} (${fk.name})`;
        if (await canInsert(tx, fk.table)) {
          const r = await tryAs("bb_app");
          expect(r.ok, `${label} was accepted`).toBe(false);
          if (!r.ok) {
            expect(r.code, `${label}: ${r.message}`).toBe("23503");
            expect(overlapping, label).toContain(r.constraint);
          }
        } else {
          // bb_app may not insert here at all; the owner role proves the key itself refuses.
          const asApp = await tryAs("bb_app");
          expect(asApp.ok, label).toBe(false);
          if (!asApp.ok) expect(asApp.code, `${label}: ${asApp.message}`).toBe("42501");
          const asOwner = await tryAs("bb_owner");
          expect(asOwner.ok, `${label} accepted for the owner role`).toBe(false);
          if (!asOwner.ok) {
            expect(asOwner.code, `${label}: ${asOwner.message}`).toBe("23503");
            expect(overlapping, label).toContain(asOwner.constraint);
          }
        }
      });
    }
  });

  it("cannot point an existing row of shop A at a row of shop B", async () => {
    const links = fks.filter((f) => tables.includes(f.table) && tables.includes(f.refTable));
    for (const fk of links) {
      const swapped = fk.columns.filter((c) => c !== "org_id");
      await rolledBack(db, async (tx) => {
        const source = await rowOf(tx, fk.table, A());
        const target = await rowOf(tx, fk.refTable, B());
        const sets = swapped.map((c, i) => `${c} = $${i + 2}`).join(", ");
        const values = swapped.map((c) => target[fk.refColumns[fk.columns.indexOf(c)] as string]);
        await withUser(tx, seed.shopA.ownerId, async (as) => {
          const r = await attempt(as, `update app.${fk.table} set ${sets} where id = $1`, [
            source.id,
            ...values,
          ]);
          expect(
            r.ok && r.rowCount > 0,
            `${fk.table}.${swapped.join(",")} now points at shop B`,
          ).toBe(false);
        });
      });
    }
  });
});

describe("shops and people", () => {
  it("shop A cannot see, change or delete shop B's shop row, or make one with its id", async () => {
    await rolledBack(db, async (tx) => {
      const before = await one<{ row: unknown }>(
        tx,
        "select to_jsonb(o) as row from app.organizations o where id = $1",
        [B()],
      );
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        expect(await count(as, "select count(*) as n from app.organizations")).toBe(1);
        expect(
          await count(as, "select count(*) as n from app.organizations where id = $1", [B()]),
        ).toBe(0);
        const upd = await attempt(
          as,
          "update app.organizations set name = 'Taken over' where id = $1",
          [B()],
        );
        expect(upd.ok && upd.rowCount).toBe(0);
        const del = await attempt(as, "delete from app.organizations where id = $1", [B()]);
        expect(del.ok).toBe(false);
        const ins = await attempt(
          as,
          "insert into app.organizations (id, name) values ($1, 'Copy')",
          [B()],
        );
        expect(ins.ok).toBe(false);
        if (!ins.ok) expect(ins.code).toBe("42501");
      });
      const after = await one<{ row: unknown }>(
        tx,
        "select to_jsonb(o) as row from app.organizations o where id = $1",
        [B()],
      );
      expect(after.row).toEqual(before.row);
    });
  });

  it("only an owner can change the shop's settings", async () => {
    await rolledBack(db, async (tx) => {
      const memberId = seed.shopA.memberId as string;
      await withUser(tx, memberId, async (as) => {
        const r = await attempt(as, "update app.organizations set name = 'Renamed' where id = $1", [
          A(),
        ]);
        expect(r.ok && r.rowCount).toBe(0);
      });
      await withUser(tx, seed.shopA.ownerId, async (as) => {
        const r = await attempt(as, "update app.organizations set name = 'Renamed' where id = $1", [
          A(),
        ]);
        expect(r.ok && r.rowCount).toBe(1);
      });
    });
  });

  it("a person sees themself and their shopmates, never people of other shops", async () => {
    await withUser(db, seed.shopA.ownerId, async (as) => {
      const ids = (await as.query<{ id: string }>("select id from app.users order by id")).rows.map(
        (r) => r.id,
      );
      expect(ids.sort()).toEqual([seed.shopA.ownerId, seed.shopA.memberId].sort());
    });
    await withUser(db, seed.shopB.ownerId, async (as) => {
      const ids = (await as.query<{ id: string }>("select id from app.users")).rows.map(
        (r) => r.id,
      );
      expect(ids).toEqual([seed.shopB.ownerId]);
      const r = await attempt(as, "update app.users set name = 'Changed' where id = $1", [
        seed.shopA.ownerId,
      ]);
      expect(r.ok && r.rowCount).toBe(0);
    });
  });
});

describe("nobody in particular", () => {
  it("a signed-in person with no shop sees nothing anywhere but themself", async () => {
    const all = await appTables(db);
    await withUser(db, seed.outsider.userId, async (as) => {
      for (const t of all) {
        const r = await attempt(as, `select count(*) as n from app.${t}`);
        const seen = r.ok ? Number(r.rows[0]?.n) : 0;
        if (!r.ok) expect(r.code, t).toBe("42501");
        expect(seen, t).toBe(t === "users" ? 1 : 0);
      }
    });
  });

  it("bb_app with no user set, or a malformed one, sees nothing at all", async () => {
    const all = await appTables(db);
    for (const userId of [null, "", "not-a-uuid", "00000000-0000-0000-0000-000000000000"]) {
      await rolledBack(db, async (tx) => {
        if (userId !== null) await tx.query("select set_config('app.user_id', $1, true)", [userId]);
        await tx.exec("set local role bb_app");
        for (const t of all) {
          const r = await attempt(tx, `select count(*) as n from app.${t}`);
          if (r.ok) expect(Number(r.rows[0]?.n), `${t} with user ${String(userId)}`).toBe(0);
          else expect(r.code, t).toBe("42501");
        }
      });
    }
  });
});
