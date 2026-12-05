# Working in this code base (Benchbook)

Benchbook (a working name) is a pricing and job-costing app for small custom
wood shops. The owner is Kylan, who runs Daddy Build It. He reads plain
language on a phone. He decided on 2026-12-05 to build the app without the
six-week test first.

## Where this code lives, for now

This is a separate product from the Daddy Build It shop. GitHub refused to let
the build create a new repository, so the code is parked on an orphan branch
(`claude/benchbook-app-*`) of the shop's repository. It shares no history and no
files with the shop.

- **Never merge this branch into the shop's `main`, and never open a pull
  request for it in the shop's repository.** When the owner creates a private
  `benchbook` repository, this history moves there unchanged.
- Never read or write the shop's database, Netlify sites, Stripe account or
  secrets from here. This product gets its own of each, later, on the owner's
  word.

## Rules that always apply

- **Spend nothing and create no accounts.** No hosting, database project, web
  address, Stripe object, email domain or paid service without the owner's
  explicit yes. Everything runs on this machine with made-up data.
- **No real customer data anywhere**: not in code, tests, seeds, prompts or
  logs. Seeds use invented shops and people.
- **No secrets in the code base.** Document names only, in `.env.example`.
- **No AI features inside the product** in version one.
- Read `docs/ARCHITECTURE.md` before changing anything. It is the design. If a
  change needs a different design, add a dated record to `docs/DECISIONS.md` in
  the same change.
- Keep `docs/BUILD-PLAN.md` current: tick a slice when it is done and checked.

## How a change is made

1. Work on your own branch in your own git worktree. Keep to the folders your
   task names. Do not reformat or rename files your task does not need.
2. Prove it before handing it back. From the repository root:
   `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`,
   and, once the web app exists, `npm run build` and `npm run test:e2e`.
3. Add or extend tests for the behaviour you changed. Never weaken, skip or
   loosen a test to get green.
4. Commit with a clear message. Do not push; the main chat merges, runs every
   check again and pushes.
5. GitHub Actions minutes are scarce (the shop needs them). Do not add a
   workflow that runs on `push`. The CI workflow runs on pull requests only,
   and no pull requests are opened while the code is parked here.

## Writing for the owner

Anything the owner reads (screens, emails, error messages, docs for him): plain
everyday words, short sentences, no jargon, no em dashes or en dashes, times in
US Eastern Time.

## Money and safety rules that tests enforce

- Money is whole cents (integers) from start to finish. All pricing math comes
  from `packages/engine`; no screen or route does its own money math.
- Every table carries the shop's id (`org_id`) and has row security on. One
  shop can never read, change, delete or link to another shop's rows.
- A sent quote version can never be changed.
- The customer's quote page can read only the cleaned copy of one quote.
