/**
 * The version of a dropped change to a job never counts: it is not "the
 * newest version" of its quote for the builder, the send step, the list or a
 * new link, and the customer can never approve it (the database's own
 * approve function skips it the same way, migration 0007).
 *
 * `notDropped("v")` is SQL that is true when the quote version with alias `v`
 * is not the version of a dropped change. It takes no values from outside.
 */
export const notDropped = (alias: string): string =>
  `not exists (select 1 from app.change_orders dropped
                where dropped.org_id = ${alias}.org_id and dropped.quote_version_id = ${alias}.id
                  and dropped.status = 'dropped')`;
