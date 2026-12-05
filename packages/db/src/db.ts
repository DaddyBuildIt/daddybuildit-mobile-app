import { AsyncLocalStorage } from "node:async_hooks";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

/** The rows a query returned, and how many rows it touched. */
export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

/**
 * The one database interface the rest of Benchbook uses. The same shape is
 * given for the whole connection and for a transaction handle inside `tx`.
 *
 * - `query` runs one statement with `$1, $2, ...` parameters. Pass jsonb
 *   values as `JSON.stringify(value)` with a `::jsonb` cast.
 * - `exec` runs a script of several statements with no parameters.
 * - `tx` runs `fn` in a transaction (a savepoint when already inside one) and
 *   commits when `fn` resolves, or rolls back when it throws.
 */
export interface Db {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}

/** A whole connection: a `Db` that can be closed. */
export interface DbConnection extends Db {
  readonly driver: "pglite" | "pg";
  close(): Promise<void>;
}

/** What a driver must provide for one connection. */
interface Runner {
  query(sql: string, params?: readonly unknown[]): Promise<QueryResult<unknown>>;
  exec(sql: string): Promise<void>;
}

const INT8 = 20;
const DATE = 1082;

/**
 * bigint columns (money in cents) come back as JavaScript numbers. A value
 * too large to hold exactly is an error, never a rounded number.
 */
export function parseInt8(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`bigint ${value} is too large to be read exactly`);
  }
  return n;
}

/** Both drivers read values the same way: see README "Values in and out". */
const parsers: Record<number, (value: string) => unknown> = {
  [INT8]: parseInt8,
  [DATE]: (value) => value,
};

interface TxState {
  open: boolean;
  aborted: boolean;
}

function txHandle(runner: Runner, state: TxState, depth: number): Db {
  const guard = () => {
    if (!state.open) throw new Error("this transaction has already finished");
  };
  const track = async <R>(work: () => Promise<R>): Promise<R> => {
    guard();
    try {
      return await work();
    } catch (error) {
      state.aborted = true;
      throw error;
    }
  };
  return {
    query: <T>(sql: string, params?: readonly unknown[]) =>
      track(() => runner.query(sql, params) as Promise<QueryResult<T>>),
    exec: (sql: string) => track(() => runner.exec(sql)),
    tx: async <T>(fn: (tx: Db) => Promise<T>): Promise<T> => {
      guard();
      const savepoint = `bb_savepoint_${depth}`;
      await track(() => runner.exec(`savepoint ${savepoint}`));
      const inner: TxState = { open: true, aborted: false };
      const innerHandle = txHandle(runner, inner, depth + 1);
      let result: T;
      try {
        result = await fn(innerHandle);
        if (inner.aborted) {
          throw new Error("a statement failed inside this savepoint; it was rolled back");
        }
      } catch (error) {
        inner.open = false;
        try {
          await runner.exec(`rollback to savepoint ${savepoint}`);
          await runner.exec(`release savepoint ${savepoint}`);
        } catch {
          // The outer transaction cannot go on; it will roll back.
          state.aborted = true;
        }
        throw error;
      }
      inner.open = false;
      await track(() => runner.exec(`release savepoint ${savepoint}`));
      return result;
    },
  };
}

async function runTransaction<T>(runner: Runner, fn: (tx: Db) => Promise<T>): Promise<T> {
  await runner.exec("begin");
  const state: TxState = { open: true, aborted: false };
  let result: T;
  try {
    result = await fn(txHandle(runner, state, 1));
    if (state.aborted) {
      // Postgres turns COMMIT of a failed transaction into a silent ROLLBACK.
      throw new Error("a statement failed inside this transaction; it was rolled back");
    }
  } catch (error) {
    state.open = false;
    try {
      await runner.exec("rollback");
    } catch {
      // The original error matters more than a failed rollback.
    }
    throw error;
  }
  state.open = false;
  await runner.exec("commit");
  return result;
}

/** Runs one piece of work at a time, in the order asked. */
class Queue {
  #tail: Promise<unknown> = Promise.resolve();
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work, work);
    this.#tail = next.catch(() => undefined);
    return next;
  }
}

export interface PgliteOptions {
  /** A data directory to keep the database in. In memory when left out. */
  dataDir?: string;
}

/**
 * An in-process Postgres (PGlite) for development and tests: no server, no
 * network. It is one connection, so every query and transaction is run one
 * at a time. Inside `tx`, use the handle `tx` gives you: calling the outer
 * connection from inside its own transaction throws instead of waiting
 * forever.
 */
export async function createPgliteDb(options: PgliteOptions = {}): Promise<DbConnection> {
  const pglite = new PGlite(options.dataDir);
  await pglite.waitReady;
  const queue = new Queue();
  const inside = new AsyncLocalStorage<true>();

  const runner: Runner = {
    async query(sql, params) {
      // Parsers are given per query: PGlite 0.6 does not apply them from its constructor options.
      const result = await pglite.query(sql, params ? [...params] : undefined, { parsers });
      // PGlite reports 0 affected rows for a SELECT; pg reports the rows read.
      return { rows: result.rows, rowCount: result.affectedRows || result.rows.length };
    },
    async exec(sql) {
      await pglite.exec(sql);
    },
  };

  const outside = () => {
    if (inside.getStore()) {
      throw new Error(
        "the PGlite connection was used from inside its own transaction; use the handle tx() gave you",
      );
    }
  };

  return {
    driver: "pglite",
    query: <T>(sql: string, params?: readonly unknown[]) => {
      outside();
      return queue.run(() => runner.query(sql, params) as Promise<QueryResult<T>>);
    },
    exec: (sql: string) => {
      outside();
      return queue.run(() => runner.exec(sql));
    },
    tx: <T>(fn: (tx: Db) => Promise<T>) => {
      outside();
      return queue.run(() => inside.run(true, () => runTransaction(runner, fn)));
    },
    close: () => queue.run(() => pglite.close()),
  };
}

export interface PgOptions {
  /** Most connections the pool opens (default 10). */
  max?: number;
}

/**
 * Plain Postgres through the `pg` driver, for staging and production. Each
 * `tx` takes one pooled connection for its whole life. Connect with a login
 * that is a member of bb_app, bb_public and bb_auth and holds no table
 * privileges of its own (README "Connecting in production").
 */
export function createPgDb(connectionString: string, options: PgOptions = {}): DbConnection {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    types: {
      getTypeParser: ((oid: number, format?: string) => {
        const custom = parsers[oid];
        if (custom && (format === undefined || format === "text")) return custom;
        return pg.types.getTypeParser(oid, format as "text");
      }) as typeof pg.types.getTypeParser,
    },
  });

  const fromClient = (client: pg.PoolClient | pg.Pool): Runner => ({
    async query(sql, params) {
      const result = await client.query(sql, params ? [...params] : undefined);
      return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
    },
    async exec(sql) {
      await client.query(sql);
    },
  });
  const poolRunner = fromClient(pool);

  return {
    driver: "pg",
    query: <T>(sql: string, params?: readonly unknown[]) =>
      poolRunner.query(sql, params) as Promise<QueryResult<T>>,
    exec: (sql: string) => poolRunner.exec(sql),
    tx: async <T>(fn: (tx: Db) => Promise<T>) => {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        return await runTransaction(fromClient(client), fn);
      } catch (error) {
        // A connection whose rollback failed is not reused.
        if (error instanceof Error && /connection|terminat/i.test(error.message)) broken = error;
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
