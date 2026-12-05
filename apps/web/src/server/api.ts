import "server-only";
import { createHash } from "node:crypto";
import { canonicalJson, sha256Hex, withUser, type Db } from "@benchbook/db";
import { z } from "zod";
import { readCookie } from "@/lib/session-cookie";
import { cookieName } from "./auth";
import { getConfig } from "./config";
import { isRefused, planSettings } from "./plan";
import { PLAN_LIMIT_CODE, PLAN_LIMIT_MESSAGE, type GatedAction } from "@/lib/plan";
import { OTHER_PERSON, OTHER_PERSON_MESSAGE, writtenByOther } from "@/lib/written-by";
import { resolveShop, resolveUser, type ShopContext, type UserContext } from "./context";
import { getDb } from "./db";
import { clientAddress } from "./client-address";
import { getRateLimiter, RULES, scaled, type Rule } from "./rate-limit";

/**
 * The one wrapper every API route uses. A route is a schema and a function:
 *
 *   export const POST = api.post({
 *     auth: "shop",
 *     body: z.object({ name: z.string().trim().min(1).max(120) }),
 *     idempotency: "optional",
 *     handler: async ({ body, shop }) => created(await shop.run(...)),
 *   });
 *
 * Before the handler runs, the wrapper has: checked the method; for anything
 * that changes data, refused cross-site requests and anything but JSON;
 * found who is signed in and their shop (from the server, never from the
 * request); applied the rate limits; read the body within its size limit;
 * and parsed body, query and params with their Zod schemas. Errors always
 * come back as { "error": { "code", "message" } } in plain words, and every
 * response has Cache-Control: no-store. See apps/web/README.md.
 */

// ---------------------------------------------------------------------------
// Errors and replies
// ---------------------------------------------------------------------------

/** Throw this from a handler to answer with an error. The message is shown to people. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
    readonly headers?: Record<string, string>,
    /** Extra plain values sent next to `error` (the refused action of a plan limit). */
    readonly extra?: Record<string, string | number | boolean>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * A response with a status other than 200, or with extra headers.
 *
 * `replayBody` is for an answer that holds something shown only once (a new
 * quote link): on an idempotent route, that is what is stored and what a
 * repeat with the same Idempotency-Key gets, instead of `body`. So the secret
 * is never written to the database.
 */
export class Reply {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly headers: [string, string][] = [],
    readonly replayBody?: unknown,
  ) {}
}

/** 201 Created with this body. */
export const created = (body: unknown) => new Reply(201, body);

/**
 * An answer that is a file to save instead of JSON. The wrapper adds
 * `Content-Disposition: attachment` and keeps `Cache-Control: no-store`. The
 * file name is limited to letters, digits and `. _ -`, so it can never break
 * the header. Not for idempotent routes (the stored answer would be the file).
 */
export class FileReply {
  constructor(
    readonly filename: string,
    readonly contentType: string,
    readonly content: string,
  ) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(filename)) {
      throw new Error("A file name may only hold letters, digits and . _ -");
    }
  }
}

/**
 * An answer that is a file shown in the page or tab (a receipt photo): the
 * bytes with a content type, `Content-Disposition: inline` under a fixed safe
 * file name, `X-Content-Type-Options: nosniff` and `Cache-Control: private,
 * no-store`. Not for idempotent routes. The file name follows the same
 * letters, digits and `. _ -` rule as FileReply.
 */
export class BytesReply {
  constructor(
    readonly filename: string,
    readonly contentType: string,
    readonly bytes: Uint8Array,
  ) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(filename)) {
      throw new Error("A file name may only hold letters, digits and . _ -");
    }
  }
}

const SERVER_ERROR = "Something went wrong on our side. Try again in a moment.";

/**
 * Database errors in plain words. BB001 to BB007 are the database's own
 * rules (packages/db/README.md, "Rules the database enforces").
 */
export function dbErrorToApi(error: unknown): ApiError | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return null;
  switch (code) {
    case "BB001":
      return new ApiError(
        409,
        "quote_sent",
        "This quote was sent, so it can no longer be changed. Make a new version instead.",
      );
    case "BB002":
      return new ApiError(409, "quote_not_sent", "That quote has not been sent yet.");
    case "BB003":
      return new ApiError(
        409,
        "copy_mismatch",
        "The customer's copy does not match the quote. Try again.",
      );
    case "BB004":
      return new ApiError(
        409,
        "time_entry_locked",
        "Time entries cannot be changed or deleted. Add a correcting entry instead.",
      );
    case "BB005":
      return new ApiError(
        409,
        "change_dropped",
        "This change to the job was dropped, so it cannot have a link or be approved.",
      );
    case "BB006":
      return new ApiError(
        409,
        "change_settled",
        "This change to the job was already approved or dropped. Load the job again.",
      );
    case "BB007":
      return new ApiError(
        409,
        "change_waiting",
        "A change to this job is waiting. Send it and wait for your customer, or drop it, first.",
      );
    case "23505":
      return new ApiError(409, "already_exists", "That already exists.");
    case "23503":
      return new ApiError(404, "not_found", "Something this refers to could not be found.");
    case "23514":
    case "22023":
    case "22P02":
    case "22001":
      return new ApiError(400, "invalid", "Something in what you sent is not allowed.");
    case "42501":
      return new ApiError(403, "not_allowed", "You are not allowed to do that.");
    case "28000":
      return signedOut();
    default:
      return null;
  }
}

const signedOut = () => new ApiError(401, "signed_out", "Please sign in again.");
/** A call saved on the phone for someone else (src/lib/written-by.ts). Checked before anything else runs. */
const otherPerson = () => new ApiError(409, OTHER_PERSON, OTHER_PERSON_MESSAGE);

function json(status: number, body: unknown, extra: [string, string][] = []): Response {
  const headers = new Headers(extra);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(e: ApiError): Response {
  const body: {
    error: { code: string; message: string; fields?: Record<string, string> };
    [more: string]: unknown;
  } = { ...e.extra, error: { code: e.code, message: e.message } };
  if (e.fields) body.error.fields = e.fields;
  return json(e.status, body, Object.entries(e.headers ?? {}));
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** Zod's default messages are for programmers; these are for people. A schema's own message wins. */
function plainIssue(issue: z.core.$ZodRawIssue): string {
  switch (issue.code) {
    case "invalid_type":
      return issue.input === undefined || issue.input === null
        ? "This is needed."
        : "This is not the right kind of value.";
    case "too_small":
      return issue.origin === "string" && issue.minimum === 1
        ? "This is needed."
        : "This is too short or too small.";
    case "too_big":
      return "This is too long or too large.";
    case "invalid_format":
      return issue.format === "email"
        ? "That does not look like an email address."
        : "This is not in the right format.";
    case "unrecognized_keys":
      return "Something extra was sent that is not expected.";
    default:
      return "This is not right.";
  }
}

function parseWith<S extends z.ZodType>(schema: S, value: unknown, what: string): z.output<S> {
  const result = schema.safeParse(value, { error: plainIssue });
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.length ? issue.path.join(".") : what;
    fields[key] ??= issue.message;
  }
  const first = result.error.issues[0]?.message ?? "Something in what you sent is not right.";
  throw new ApiError(400, "invalid", first, fields);
}

/** Reads the body as bytes, refusing more than `max` bytes without reading the rest. */
async function readBytes(req: Request, max: number): Promise<Buffer> {
  const tooLarge = () =>
    new ApiError(413, "too_large", "That is more than we can take in one go. Send less.");
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > max) throw tooLarge();
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Reads the body as text, refusing more than `max` bytes without reading the rest. */
async function readBody(req: Request, max: number): Promise<string> {
  return new TextDecoder("utf-8", { fatal: false }).decode(await readBytes(req, max));
}

// ---------------------------------------------------------------------------
// Cross-site requests
// ---------------------------------------------------------------------------

const CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * True when a request that changes data comes from our own pages. Browsers
 * send Sec-Fetch-Site; when they do, it must be "same-origin". Otherwise
 * Origin must be exactly APP_URL. With neither, the request is refused.
 * This sits on top of SameSite=Lax cookies and the JSON-only rule.
 */
export function isSameOrigin(req: Request, appUrl: string): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  const origin = req.headers.get("origin");
  return origin !== null && origin === appUrl;
}

function isJson(req: Request): boolean {
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  return type === "application/json";
}

export { clientAddress } from "./client-address";

async function limit(key: string, rule: Rule): Promise<void> {
  const verdict = await getRateLimiter().hit(key, scaled(rule));
  if (!verdict.allowed) {
    throw new ApiError(
      429,
      "too_many_requests",
      "That is a lot of tries in a short time. Wait a bit and try again.",
      undefined,
      { "Retry-After": String(verdict.retryAfterSeconds) },
    );
  }
}

// ---------------------------------------------------------------------------
// Route definitions
// ---------------------------------------------------------------------------

type Auth = "none" | "user" | "shop";
type Schema = z.ZodType;
type Out<S> = S extends z.ZodType ? z.output<S> : undefined;

interface BaseContext<B, Q, P> {
  req: Request;
  /** The parsed body (undefined when the route has no body schema). */
  body: B;
  /** The raw body, only on a route with `raw` (otherwise undefined). */
  bytes: Uint8Array | undefined;
  query: Q;
  params: P;
}

/** What a route gets for each kind of `auth`. */
type AuthContext<A extends Auth> = A extends "shop"
  ? Omit<ShopContext, "token">
  : A extends "user"
    ? UserContext
    : {
        /** The session cookie's token, if any. Only the sign-in routes need it. */
        sessionToken: string | undefined;
        /** The caller's address, for the sign-in routes' own needs (never logged). */
        clientAddress: string;
      };

export type HandlerContext<A extends Auth, B, Q, P> = BaseContext<B, Q, P> & AuthContext<A>;

export interface RouteSpec<
  A extends Auth,
  B extends Schema | undefined,
  Q extends Schema | undefined,
  P extends Schema | undefined,
> {
  /**
   * "shop": signed in with a shop (most routes). "user": signed in, shop or
   * not. "none": anyone (the sign-in routes and the customer's approval), limited per
   * client address.
   */
  auth: A;
  body?: B;
  query?: Q;
  /** For routes in a [folder]: the path parts, such as z.object({ id: z.uuid() }). */
  params?: P;
  /**
   * For calls that create something ("shop" routes only). The client sends an
   * Idempotency-Key header; a repeat with the same key and the same request
   * gets the first response again, and with a different request is refused.
   * "required" refuses a call without a key (use it for anything the phone
   * may resend after losing signal).
   */
  idempotency?: A extends "shop" ? "optional" | "required" : never;
  /**
   * "none" routes: "signIn" for the stricter sign-in limit, "approve" for the
   * customer's approval (the tightest), "public" (the default) otherwise.
   */
  rateLimit?: A extends "none" ? "signIn" | "approve" | "public" : never;
  /**
   * For a route that starts new work ("shop" routes only): the action the
   * free plan's limit can refuse. When the limit is enforced and the shop has
   * reached it with no live subscription, the route answers 402
   * `plan_limit_reached` (with `action`) before its handler runs. A repeat of
   * a call that already succeeded still gets its stored answer. Leave it off
   * everything else: reading, time, expenses, close-out, export and delete
   * are never refused. See src/server/plan.ts.
   */
  plan?: A extends "shop" ? GatedAction : never;
  /**
   * With `plan`: answers true when this call is not new work, so the limit
   * leaves it alone. One use: sending a change to a job that is already
   * running goes through the same route as sending a new quote, and a
   * running job is never held back. Runs in the shop's own transaction,
   * before the handler, and only when the limit would refuse.
   */
  planExempt?: A extends "shop"
    ? (tx: Db, shopId: string, params: Out<P>) => Promise<boolean>
    : never;
  /** Largest body accepted, in bytes. Default 16 KB. */
  maxBodyBytes?: number;
  /**
   * For a route whose body is a file, not JSON (a receipt photo): the handler
   * gets the bytes as `bytes`, up to `maxBytes` (413 above that), and the
   * JSON-only rule is lifted for this route alone. Everything else still
   * applies: signed in with a shop, the same-site check (a page on another
   * site cannot make the browser send our Origin), the rate limits and the
   * error shape. Content-Type is never trusted: the handler looks at the
   * bytes. `body` is not used with it.
   */
  raw?: { maxBytes: number };
  handler: (ctx: HandlerContext<A, Out<B>, Out<Q>, Out<P>>) => Promise<unknown>;
}

type RouteHandler = (
  req: Request,
  context: { params: Promise<Record<string, string | string[] | undefined>> },
) => Promise<Response>;

const DEFAULT_MAX_BODY = 16 * 1024;
/** A shop's Idempotency-Keys older than this many days are removed (a repeat that late is not expected). */
export const IDEMPOTENCY_KEEP_DAYS = 5;
/** At most this many old keys are removed each time a new key is stored, so a write stays small. */
export const IDEMPOTENCY_KEYS_PER_SWEEP = 25;

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,200}$/;

/** A path safe to log: long parts (which could be tokens) are hidden. */
const loggable = (pathname: string) => pathname.replace(/[^/]{20,}/g, ":hidden");

function define<
  A extends Auth,
  B extends Schema | undefined = undefined,
  Q extends Schema | undefined = undefined,
  P extends Schema | undefined = undefined,
>(method: string, spec: RouteSpec<A, B, Q, P>): RouteHandler {
  return async (req, context) => {
    const url = new URL(req.url);
    try {
      if (req.method !== method && !(method === "GET" && req.method === "HEAD")) {
        throw new ApiError(
          405,
          "method_not_allowed",
          "That kind of request is not used here.",
          undefined,
          {
            Allow: method,
          },
        );
      }
      const config = getConfig();
      const changing = CHANGING.has(method);
      if (changing) {
        if (!isSameOrigin(req, config.appUrl)) {
          throw new ApiError(
            403,
            "cross_site",
            "This request did not come from Benchbook, so it was refused.",
          );
        }
        if (!spec.raw && !isJson(req)) {
          throw new ApiError(415, "json_only", "Please send this as JSON.");
        }
      }

      const token = readCookie(req.headers.get("cookie"), cookieName());
      const address = clientAddress(req);
      let userCtx: UserContext | null = null;
      if (spec.auth === "none") {
        const kind = spec.rateLimit ?? "public";
        const rule =
          kind === "signIn"
            ? RULES.signInPerAddress
            : kind === "approve"
              ? RULES.approvePerAddress
              : RULES.publicPerAddress;
        await limit(`${kind}:${address}`, rule);
      } else {
        userCtx = await resolveUser(token);
        if (!userCtx) throw signedOut();
        await limit(`user:${userCtx.user.id}`, RULES.perUser);
        if (writtenByOther(req.headers, { userId: userCtx.user.id })) throw otherPerson();
      }

      // Body, query and params, parsed before anything uses them.
      let rawBody: unknown = undefined;
      let bytes: Uint8Array | undefined;
      if (changing && spec.raw) {
        bytes = await readBytes(req, spec.raw.maxBytes);
        // A repeat of the same Idempotency-Key must carry the same bytes: compare their hash.
        rawBody = { bytesSha256: createHash("sha256").update(bytes).digest("hex") };
      } else if (changing) {
        const text = await readBody(req, spec.maxBodyBytes ?? DEFAULT_MAX_BODY);
        if (text.trim() !== "") {
          try {
            rawBody = JSON.parse(text);
          } catch {
            throw new ApiError(400, "bad_json", "What was sent could not be read. Try again.");
          }
        }
      }
      const body = spec.body && !spec.raw ? parseWith(spec.body, rawBody ?? {}, "body") : undefined;
      const query = spec.query
        ? parseWith(spec.query, Object.fromEntries(url.searchParams), "query")
        : undefined;
      const params = spec.params
        ? parseWith(spec.params, (await context?.params) ?? {}, "params")
        : undefined;
      const base = { req, body, bytes, query, params };
      // The types above make sure each route gets the context its `auth` promises.
      const handler = spec.handler as (ctx: object) => Promise<unknown>;

      let result: unknown;
      if (spec.auth === "none") {
        result = await handler({ ...base, sessionToken: token, clientAddress: address });
      } else if (spec.auth === "user") {
        result = await handler({ ...base, ...userCtx! });
      } else {
        const db = await getDb();
        const shop = await resolveShop(userCtx!, { db });
        if (writtenByOther(req.headers, { shopId: shop?.shop.id ?? null })) throw otherPerson();
        if (!shop) {
          throw new ApiError(409, "no_shop", "Set up your shop first.");
        }
        await limit(`shop:${shop.shop.id}`, RULES.perShop);
        // Shop routes never see the raw session token.
        const call = async (ctx: ShopContext) => {
          if (spec.plan) {
            const settings = planSettings(config, req.headers.get("cookie"));
            const refused = await ctx.run(
              async (tx) =>
                (await isRefused(tx, ctx.shop.id, settings)) &&
                !(await spec.planExempt?.(tx, ctx.shop.id, params as Out<P>)),
            );
            if (refused) {
              throw new ApiError(402, PLAN_LIMIT_CODE, PLAN_LIMIT_MESSAGE, undefined, undefined, {
                action: spec.plan,
              });
            }
          }
          const visible: Partial<ShopContext> = { ...ctx };
          delete visible.token;
          return handler({ ...base, ...visible });
        };
        if (spec.idempotency) {
          return await idempotent(req, url, spec.idempotency, rawBody, db, shop, call);
        }
        result = await call(shop);
      }
      return toResponse(result);
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error);
      const mapped = dbErrorToApi(error);
      if (mapped) return errorResponse(mapped);
      // Never log the message: it can hold values (an email, a code). Name and SQLSTATE only.
      const e = error as { name?: string; code?: string };
      console.error("[api] unexpected error", {
        method: req.method,
        path: loggable(url.pathname),
        name: e?.name,
        code: typeof e?.code === "string" ? e.code : undefined,
      });
      return errorResponse(new ApiError(500, "server_error", SERVER_ERROR));
    }
  };
}

function normalize(result: unknown): Reply {
  return result instanceof Reply ? result : new Reply(200, result ?? null);
}

function toResponse(result: unknown): Response {
  if (result instanceof BytesReply) {
    return new Response(Buffer.from(result.bytes), {
      status: 200,
      headers: {
        "Content-Type": result.contentType,
        "Content-Disposition": `inline; filename="${result.filename}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  }
  if (result instanceof FileReply) {
    return new Response(result.content, {
      status: 200,
      headers: {
        "Content-Type": result.contentType,
        "Content-Disposition": `attachment; filename="${result.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  const r = normalize(result);
  return json(r.status, r.body, r.headers);
}

/**
 * Runs a create call at most once per Idempotency-Key and shop. The check,
 * the handler's database work and the stored response share one
 * transaction, so either all of it happened or none did. Two identical
 * calls at the same moment: the second waits on the unique key, then gets
 * the stored response.
 */
async function idempotent(
  req: Request,
  url: URL,
  mode: "optional" | "required",
  rawBody: unknown,
  db: Db,
  shop: ShopContext,
  call: (ctx: ShopContext) => Promise<unknown>,
): Promise<Response> {
  const key = req.headers.get("idempotency-key");
  if (key === null) {
    if (mode === "required") {
      throw new ApiError(
        400,
        "idempotency_key_needed",
        "This request needs an Idempotency-Key header.",
      );
    }
    return toResponse(await call(shop));
  }
  if (!IDEMPOTENCY_KEY.test(key)) {
    throw new ApiError(
      400,
      "idempotency_key_invalid",
      "The Idempotency-Key must be 8 to 200 letters, numbers or the marks _ . : -",
    );
  }
  // The same key from another person in the shop counts as a different request.
  const fingerprint = sha256Hex(
    canonicalJson({
      method: req.method,
      path: url.pathname,
      query: url.search,
      user: shop.user.id,
      body: rawBody ?? null,
    }),
  );

  const stored = async (tx: Db) => {
    const r = await tx.query<{
      request_fingerprint: string;
      response_status: number;
      response_body: unknown;
    }>(
      `select request_fingerprint, response_status, response_body
         from app.idempotency_keys where org_id = $1 and key = $2`,
      [shop.shop.id, key],
    );
    const row = r.rows[0];
    if (!row) return null;
    if (row.request_fingerprint !== fingerprint) {
      throw new ApiError(
        409,
        "idempotency_key_reused",
        "This Idempotency-Key was already used for a different request.",
      );
    }
    return json(row.response_status, row.response_body, [["Idempotent-Replayed", "true"]]);
  };

  try {
    return await withUser(db, shop.user.id, async (tx) => {
      const replay = await stored(tx);
      if (replay) return replay;
      const inTx: ShopContext = { ...shop, run: (fn) => withUser(tx, shop.user.id, fn) };
      const answer = await call(inTx);
      // A file is never stored as a replayed answer.
      if (answer instanceof FileReply || answer instanceof BytesReply) return toResponse(answer);
      const reply = normalize(answer);
      if (reply.status < 300) {
        // An answer with a secret shown once stores its replay body instead (see Reply).
        const keep = reply.replayBody !== undefined ? reply.replayBody : reply.body;
        await tx.query(
          `insert into app.idempotency_keys (org_id, key, request_fingerprint, response_status, response_body)
           values ($1, $2, $3, $4, $5::jsonb)`,
          [shop.shop.id, key, fingerprint, reply.status, JSON.stringify(keep ?? null)],
        );
        // Lazy clean-up: a few of this shop's old keys go each time a new one is stored.
        await tx.query(
          `delete from app.idempotency_keys
            where org_id = $1 and id in (
              select id from app.idempotency_keys
               where org_id = $1 and created_at < now() - ($2::int * interval '1 day')
               order by created_at
               limit $3)`,
          [shop.shop.id, IDEMPOTENCY_KEEP_DAYS, IDEMPOTENCY_KEYS_PER_SWEEP],
        );
      }
      return json(reply.status, reply.body, reply.headers);
    });
  } catch (error) {
    const e = error as { code?: string; constraint?: string; table?: string };
    const lostRace =
      e?.code === "23505" &&
      (e.table === "idempotency_keys" || (e.constraint ?? "").startsWith("idempotency_keys"));
    if (!lostRace) throw error;
    const replay = await withUser(db, shop.user.id, stored);
    if (replay) return replay;
    throw error;
  }
}

/** Define a route: `export const POST = api.post({ ... })`. */
export const api = {
  get: <
    A extends Auth,
    Q extends Schema | undefined = undefined,
    P extends Schema | undefined = undefined,
  >(
    spec: Omit<
      RouteSpec<A, undefined, Q, P>,
      "body" | "idempotency" | "maxBodyBytes" | "raw" | "plan" | "planExempt"
    >,
  ) => define("GET", spec as RouteSpec<A, undefined, Q, P>),
  post: <
    A extends Auth,
    B extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    P extends Schema | undefined = undefined,
  >(
    spec: RouteSpec<A, B, Q, P>,
  ) => define("POST", spec),
  put: <
    A extends Auth,
    B extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    P extends Schema | undefined = undefined,
  >(
    spec: RouteSpec<A, B, Q, P>,
  ) => define("PUT", spec),
  patch: <
    A extends Auth,
    B extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    P extends Schema | undefined = undefined,
  >(
    spec: RouteSpec<A, B, Q, P>,
  ) => define("PATCH", spec),
  delete: <
    A extends Auth,
    B extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    P extends Schema | undefined = undefined,
  >(
    spec: RouteSpec<A, B, Q, P>,
  ) => define("DELETE", spec),
};
