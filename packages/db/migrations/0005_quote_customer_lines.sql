-- 0005: what the customer is told they get.
--
-- The maker writes these lines while building a quote. They live on the quote
-- version, so they are frozen with it when it is sent, and the server copies
-- them into the customer's copy (app.public_quotes.lines) at that moment. They
-- are never worked out from cost lines, so a cost, an hour or a margin cannot
-- leak through them.
set local role bb_owner;

alter table app.quote_versions
  add column customer_lines jsonb not null default '[]'::jsonb;

alter table app.quote_versions
  add constraint quote_versions_customer_lines_ok
  check (app.public_lines_ok(customer_lines));

alter table app.quote_versions
  add constraint quote_versions_customer_lines_count
  check (
    case when jsonb_typeof(customer_lines) = 'array'
      then jsonb_array_length(customer_lines) <= 50
      else false
    end
  );

comment on column app.quote_versions.customer_lines is
  'JSON array of the lines the customer will see, written by the maker: each has a description and may have quantity, unit and amount_cents, nothing else. At most 50. Copied into the customer''s copy when the version is sent. Personal data: no.';
