// A fake of the platform's db capability that follows the shapes in db.d.ts:
// documents have an even number of path segments, collections an odd number,
// and a read of a missing document says exists: false.
export interface FakeDb extends BBDb {
  data: Map<string, Record<string, unknown>>;
  /** Make every write fail (true) or succeed (false). */
  failWrites: boolean;
  writes: string[];
}

function check(path: string, wantDoc: boolean) {
  const parts = path.split("/");
  if (parts.some((p) => !/^[A-Za-z0-9_\-.~:@+]+$/.test(p) || p === "." || p === "..")) {
    throw new TypeError("bad segment in " + path);
  }
  if (parts.length > 16) throw new TypeError("too many segments");
  if (wantDoc && parts.length % 2 !== 0) throw new TypeError(`${path} is a collection path`);
  if (!wantDoc && parts.length % 2 !== 1) throw new TypeError(`${path} is a document path`);
}

export function createFakeDb(): FakeDb {
  const data = new Map<string, Record<string, unknown>>();
  const snap = (path: string): BBDocSnapshot => {
    const body = data.get(path);
    return {
      id: path.split("/").pop() as string,
      exists: body !== undefined,
      data: () =>
        body === undefined
          ? undefined
          : (Object.freeze(JSON.parse(JSON.stringify(body))) as Record<string, unknown>),
    };
  };
  const db: FakeDb = {
    data,
    failWrites: false,
    writes: [],
    doc(path: string) {
      check(path, true);
      return {
        async get() {
          return snap(path);
        },
        async set(body: Record<string, unknown>) {
          if (db.failWrites) throw { code: "unavailable", message: "try later" };
          if (typeof body !== "object" || body === null || Array.isArray(body)) {
            throw { code: "invalid_argument", message: "not an object" };
          }
          const text = JSON.stringify(body);
          if (text.length > 256 * 1024) throw { code: "invalid_argument", message: "over 256 KiB" };
          data.set(path, JSON.parse(text));
          db.writes.push(path);
        },
        async delete() {
          if (db.failWrites) throw { code: "unavailable", message: "try later" };
          data.delete(path);
        },
      };
    },
    collection(path: string) {
      check(path, false);
      return {
        async get() {
          const docs: BBDocSnapshot[] = [];
          for (const key of data.keys()) {
            if (key.startsWith(path + "/") && key.slice(path.length + 1).split("/").length === 1) {
              docs.push(snap(key));
            }
          }
          return { docs };
        },
      };
    },
  };
  return db;
}
