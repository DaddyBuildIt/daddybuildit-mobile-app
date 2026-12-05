import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  demoFingerprint,
  sha256Hex,
  withUser,
  type Db,
  type DbConnection,
  type DemoSeed,
} from "../src/index";
import { attempt, count, one, rolledBack, seededDb } from "./helpers";

/** What can never change: sent quote versions with their lines, and logged time. */

let db: DbConnection;
let seed: DemoSeed;

beforeAll(async () => {
  ({ db, seed } = await seededDb());
});

afterAll(async () => {
  await db.close();
});

const asOwnerA = <T>(tx: Db, fn: (as: Db) => Promise<T>) => withUser(tx, seed.shopA.ownerId, fn);

describe("a sent quote version", () => {
  const changes = (versionId: string): [string, unknown[]][] => [
    ["update app.quote_versions set price_cents = price_cents + 100 where id = $1", [versionId]],
    ["update app.quote_versions set sent_at = null where id = $1", [versionId]],
    ["update app.quote_versions set engine_input = '{}'::jsonb where id = $1", [versionId]],
    ["delete from app.quote_versions where id = $1", [versionId]],
    ["update app.quote_lines set total_cents = 1 where quote_version_id = $1", [versionId]],
    ["update app.quote_lines set name = 'Changed' where quote_version_id = $1", [versionId]],
    ["delete from app.quote_lines where quote_version_id = $1", [versionId]],
    [
      `insert into app.quote_lines (org_id, quote_version_id, position, kind, name, total_cents)
       select org_id, id, 99, 'extra', 'Sneaked in', 100 from app.quote_versions where id = $1`,
      [versionId],
    ],
  ];

  it("cannot be changed or deleted, nor its lines, by the shop", async () => {
    for (const [sql, params] of changes(seed.shopA.sent.versionId)) {
      await rolledBack(db, (tx) =>
        asOwnerA(tx, async (as) => {
          const r = await attempt(as, sql, params);
          expect(r.ok, sql).toBe(false);
          if (!r.ok) expect(r.code, `${sql}: ${r.message}`).toBe("BB001");
        }),
      );
    }
  });

  it("cannot be changed even by the table owner or a superuser", async () => {
    for (const role of ["bb_owner", null]) {
      for (const [sql, params] of changes(seed.shopA.sent.versionId)) {
        await rolledBack(db, async (tx) => {
          if (role) await tx.exec(`set local role ${role}`);
          const r = await attempt(tx, sql, params);
          expect(r.ok, `${String(role)}: ${sql}`).toBe(false);
          if (!r.ok) expect(r.code, sql).toBe("BB001");
        });
      }
    }
  });

  it("still matches its fingerprint", async () => {
    const v = await one<{
      engine_version: string;
      engine_input: unknown;
      engine_result: unknown;
      fingerprint: string;
    }>(
      db,
      "select engine_version, engine_input, engine_result, fingerprint from app.quote_versions where id = $1",
      [seed.shopA.sent.versionId],
    );
    expect(v.fingerprint).toBe(seed.shopA.sent.fingerprint);
    expect(
      demoFingerprint({
        engineVersion: v.engine_version,
        engineInput: v.engine_input,
        engineResult: v.engine_result,
      }),
    ).toBe(v.fingerprint);
  });

  it("cannot be deleted by deleting its quote", async () => {
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const r = await attempt(as, "delete from app.quotes where id = $1", [
          seed.shopA.sent.quoteId,
        ]);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.code).toBe("BB001");
      }),
    );
  });
});

describe("an unsent quote version", () => {
  it("can be changed, its lines edited, added and removed, and deleted", async () => {
    const id = seed.shopA.draft.versionId;
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        for (const sql of [
          "update app.quote_versions set price_cents = price_cents + 100 where id = $1",
          "update app.quote_lines set name = 'Walnut, 8/4' where quote_version_id = $1 and position = 0",
          `insert into app.quote_lines (org_id, quote_version_id, position, kind, name, total_cents)
           select org_id, id, 99, 'extra', 'Hinges', 2400 from app.quote_versions where id = $1`,
          "delete from app.quote_lines where quote_version_id = $1 and position = 99",
        ]) {
          const r = await attempt(as, sql, [id]);
          expect(r.ok && r.rowCount, sql).toBe(1);
        }
        const gone = await attempt(as, "delete from app.quote_versions where id = $1", [id]);
        expect(gone.ok && gone.rowCount).toBe(1);
        expect(
          await count(as, "select count(*) as n from app.quote_lines where quote_version_id = $1", [
            id,
          ]),
        ).toBe(0);
      }),
    );
  });

  it("can be sent, and is frozen from then on", async () => {
    const id = seed.shopA.draft.versionId;
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const sent = await attempt(
          as,
          "update app.quote_versions set sent_at = now() where id = $1",
          [id],
        );
        expect(sent.ok && sent.rowCount).toBe(1);
        const after = await attempt(
          as,
          "update app.quote_versions set price_cents = 1 where id = $1",
          [id],
        );
        expect(!after.ok && after.code).toBe("BB001");
      }),
    );
  });

  it("cannot become a job, a link or a customer's copy before it is sent", async () => {
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const { quoteId, versionId } = seed.shopA.draft;
        const job = await attempt(
          as,
          "insert into app.jobs (org_id, quote_id, quote_version_id) values ($1, $2, $3)",
          [seed.shopA.orgId, quoteId, versionId],
        );
        expect(!job.ok && job.code).toBe("BB002");
        const link = await attempt(
          as,
          "insert into app.share_links (org_id, quote_version_id, token_hash, expires_at) values ($1, $2, repeat('b', 64), now() + interval '1 day')",
          [seed.shopA.orgId, versionId],
        );
        expect(!link.ok && link.code).toBe("BB002");
      }),
    );
  });
});

describe("time entries", () => {
  it("cannot be edited or deleted by the shop", async () => {
    const id = seed.shopA.openJob.timeEntryIds[0] as string;
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        for (const sql of [
          "update app.time_entries set minutes = 1 where id = $1",
          "update app.time_entries set note = 'edited' where id = $1",
          "delete from app.time_entries where id = $1",
        ]) {
          const r = await attempt(as, sql, [id]);
          expect(r.ok, sql).toBe(false);
          if (!r.ok) expect(r.code, sql).toBe("42501");
        }
      }),
    );
  });

  it("cannot be edited or deleted even by the owner role or a superuser", async () => {
    const id = seed.shopA.openJob.timeEntryIds[0] as string;
    for (const role of ["bb_owner", null]) {
      for (const sql of [
        "update app.time_entries set minutes = 1 where id = $1",
        "update app.time_entries set note = 'edited', replaced_by_id = (select id from app.time_entries t where t.id <> $1 and t.job_id = (select job_id from app.time_entries where id = $1) and t.replaced_by_id is null limit 1) where id = $1",
        "delete from app.time_entries where id = $1",
      ]) {
        await rolledBack(db, async (tx) => {
          if (role) await tx.exec(`set local role ${role}`);
          const r = await attempt(tx, sql, [id]);
          expect(r.ok, sql).toBe(false);
          if (!r.ok) expect(r.code, `${sql}: ${r.message}`).toBe("BB004");
        });
      }
    }
  });

  it("are corrected by a new entry that replaces the old one, once, on the same job", async () => {
    const [first, second] = seed.shopA.openJob.timeEntryIds as [string, string];
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const fix = await one<{ id: string }>(
          as,
          "insert into app.time_entries (org_id, job_id, stage, minutes, note) values ($1, $2, 'design', 140, 'fixed') returning id",
          [seed.shopA.orgId, seed.shopA.openJob.jobId],
        );
        const ok = await attempt(
          as,
          "update app.time_entries set replaced_by_id = $2 where id = $1",
          [first, fix.id],
        );
        expect(ok.ok && ok.rowCount).toBe(1);
        const row = await one<{ replaced_at: Date | null; minutes: number }>(
          as,
          "select replaced_at, minutes from app.time_entries where id = $1",
          [first],
        );
        expect(row.replaced_at).toBeInstanceOf(Date);
        expect(row.minutes).toBe(130);
        const again = await attempt(
          as,
          "update app.time_entries set replaced_by_id = $2 where id = $1",
          [first, second],
        );
        expect(!again.ok && again.code).toBe("BB004");
        const otherJob = await one<{ id: string }>(
          as,
          "select id from app.time_entries where job_id <> $1 and org_id = $2 limit 1",
          [seed.shopA.openJob.jobId, seed.shopA.orgId],
        );
        const wrongJob = await attempt(
          as,
          "update app.time_entries set replaced_by_id = $2 where id = $1",
          [second, otherJob.id],
        );
        expect(!wrongJob.ok && wrongJob.code).toBe("BB004");
        const self = await attempt(
          as,
          "update app.time_entries set replaced_by_id = id where id = $1",
          [second],
        );
        expect(self.ok).toBe(false);
      }),
    );
  });

  it("are added only once for the same phone-made id", async () => {
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const clientId = "6f1c2a8e-3b7d-4c55-9a0e-2d4b8f1e7c90";
        const insert = () =>
          attempt(
            as,
            "insert into app.time_entries (org_id, job_id, stage, minutes, client_id) values ($1, $2, 'finish', 30, $3)",
            [seed.shopA.orgId, seed.shopA.openJob.jobId, clientId],
          );
        expect((await insert()).ok).toBe(true);
        const again = await insert();
        expect(!again.ok && again.code).toBe("23505");
      }),
    );
  });

  it("record who logged them, whatever the request claims", async () => {
    await rolledBack(db, (tx) =>
      withUser(tx, seed.shopA.memberId as string, async (as) => {
        const r = await one<{ logged_by: string }>(
          as,
          "insert into app.time_entries (org_id, job_id, stage, minutes, logged_by) values ($1, $2, 'finish', 30, $3) returning logged_by",
          [seed.shopA.orgId, seed.shopA.openJob.jobId, seed.shopA.ownerId],
        );
        expect(r.logged_by).toBe(seed.shopA.memberId);
      }),
    );
  });
});

describe("the customer's copy of a sent version (migration 0010)", () => {
  const copyChanges = (versionId: string): [string, unknown[]][] => [
    [
      "update app.public_quotes set quote_title = 'Changed' where quote_version_id = $1",
      [versionId],
    ],
    [
      `update app.public_quotes set lines = '[{"description": "Other wording"}]'::jsonb
        where quote_version_id = $1`,
      [versionId],
    ],
    [
      "update app.public_quotes set consent_wording = 'Other' where quote_version_id = $1",
      [versionId],
    ],
    ["delete from app.public_quotes where quote_version_id = $1", [versionId]],
  ];

  it("the shop can neither change nor delete it (no privilege)", async () => {
    for (const [sql, params] of copyChanges(seed.shopA.sent.versionId)) {
      await rolledBack(db, (tx) =>
        asOwnerA(tx, async (as) => {
          const r = await attempt(as, sql, params);
          expect(r.ok, sql).toBe(false);
          if (!r.ok) expect(r.code, `${sql}: ${r.message}`).toBe("42501");
        }),
      );
    }
    for (const what of ["update", "delete", "truncate"]) {
      const r = await one<{ ok: boolean }>(
        db,
        "select has_table_privilege('bb_app', 'app.public_quotes', $1) as ok",
        [what],
      );
      expect(r.ok, what).toBe(false);
    }
  });

  it("cannot be deleted and written again with other lines and wording", async () => {
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const gone = await attempt(
          as,
          "delete from app.public_quotes where quote_version_id = $1",
          [seed.shopA.sent.versionId],
        );
        expect(gone.ok).toBe(false);
        // The copy is still there, so a second one for the same version is refused.
        const again = await attempt(
          as,
          `insert into app.public_quotes (org_id, quote_version_id, shop_name, quote_title, lines,
             total_cents, deposit_cents, consent_wording, fingerprint)
           select org_id, quote_version_id, shop_name, 'Other title',
                  '[{"description": "Other wording"}]'::jsonb, total_cents, deposit_cents,
                  'Other wording', fingerprint
             from app.public_quotes where quote_version_id = $1`,
          [seed.shopA.sent.versionId],
        );
        expect(!again.ok && again.code).toBe("23505");
      }),
    );
  });

  it("cannot be changed or deleted even by the table owner or a superuser", async () => {
    for (const role of ["bb_owner", null]) {
      for (const [sql, params] of copyChanges(seed.shopA.sent.versionId)) {
        await rolledBack(db, async (tx) => {
          if (role) await tx.exec(`set local role ${role}`);
          const r = await attempt(tx, sql, params);
          expect(r.ok, `${String(role)}: ${sql}`).toBe(false);
          if (!r.ok) expect(r.code, `${sql}: ${r.message}`).toBe("BB001");
        });
      }
    }
  });

  it("goes only with its whole shop", async () => {
    await rolledBack(db, async (tx) => {
      await withUser(tx, seed.shopA.ownerId, (as) =>
        as.query("select app.delete_shop($1)", [seed.shopA.orgId]),
      );
      expect(
        await count(tx, "select count(*) as n from app.public_quotes where org_id = $1", [
          seed.shopA.orgId,
        ]),
      ).toBe(0);
      expect(
        await count(tx, "select count(*) as n from app.public_quotes where org_id = $1", [
          seed.shopB.orgId,
        ]),
      ).toBeGreaterThan(0);
    });
  });
});

describe("a link to a sent version (migration 0010)", () => {
  const byToken = "where token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')";

  it("once turned off, stays off, for every role", async () => {
    const token = seed.shopA.sent.revokedToken;
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        const r = await attempt(as, `update app.share_links set revoked_at = null ${byToken}`, [
          token,
        ]);
        expect(!r.ok && r.code).toBe("BB008");
      }),
    );
    for (const role of ["bb_owner", null]) {
      for (const set of ["revoked_at = null", "revoked_at = revoked_at + interval '1 day'"]) {
        await rolledBack(db, async (tx) => {
          if (role) await tx.exec(`set local role ${role}`);
          const r = await attempt(tx, `update app.share_links set ${set} ${byToken}`, [token]);
          expect(!r.ok && r.code, `${String(role)}: ${set}`).toBe("BB008");
        });
      }
    }
  });

  it("never ends later than it was made to; the shop cannot move its end at all", async () => {
    const token = seed.shopA.sent.token;
    await rolledBack(db, (tx) =>
      asOwnerA(tx, async (as) => {
        for (const set of [
          "expires_at = expires_at + interval '30 days'",
          "expires_at = expires_at - interval '1 day'",
        ]) {
          const r = await attempt(as, `update app.share_links set ${set} ${byToken}`, [token]);
          expect(!r.ok && r.code, set).toBe("42501");
        }
      }),
    );
    for (const role of ["bb_owner", null]) {
      await rolledBack(db, async (tx) => {
        if (role) await tx.exec(`set local role ${role}`);
        const later = await attempt(
          tx,
          `update app.share_links set expires_at = expires_at + interval '1 second' ${byToken}`,
          [token],
        );
        expect(!later.ok && later.code, String(role)).toBe("BB008");
        // Ending sooner is allowed (the browser tests age a link this way).
        const sooner = await attempt(
          tx,
          `update app.share_links set expires_at = now() - interval '1 minute' ${byToken}`,
          [token],
        );
        expect(sooner.ok && sooner.rowCount, String(role)).toBe(1);
      });
    }
  });

  it("can still be turned off by the shop, and opened by the customer's page", async () => {
    await rolledBack(db, async (tx) => {
      await tx.exec("set local role bb_public");
      const read = await tx.query("select * from app.public_quote_by_token_hash($1)", [
        sha256Hex(seed.shopA.sent.token),
      ]);
      expect(read.rowCount).toBe(1);
      await tx.exec("reset role");
      const opened = await one<{ times_opened: number }>(
        tx,
        `select times_opened from app.share_links ${byToken}`,
        [seed.shopA.sent.token],
      );
      expect(opened.times_opened).toBeGreaterThan(0);
      await asOwnerA(tx, async (as) => {
        const off = await attempt(
          as,
          `update app.share_links set revoked_at = now() ${byToken} and revoked_at is null`,
          [seed.shopA.sent.token],
        );
        expect(off.ok && off.rowCount).toBe(1);
      });
    });
  });
});
