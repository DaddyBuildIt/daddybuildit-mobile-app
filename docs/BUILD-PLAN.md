# Build plan and status

The owner said on 2026-12-05: no test first, build the app, and do not stop
until it exists. This file is the checklist. Tick a slice only when its checks
pass from the repository root.

## Finish line for this build

The core loop in `docs/ARCHITECTURE.md` works end to end on this machine with
made-up data, proven by tests at phone size, and the owner has a working
version on his phone. Going live (hosting, a hosted database, real email, a
web address, Stripe) needs his yes, because each costs money or an account.

## Slices

- [ ] 0. Foundation: workspace, rules, design (this commit)
- [ ] 1. `packages/engine`: the pricing engine and its worked examples
- [ ] 2. `packages/db`: migrations, row security, access layer, tests
- [ ] 3. `apps/web` shell: Next.js, look and feel, checks, phone-size browser tests
- [ ] 4. Phone prototype: the core loop for one shop, published as a private artifact
- [ ] 5. Sign-in (emailed one-time code), shops and members, request context
- [ ] 6. Shop rate, kinds of job, customers
- [ ] 7. Quotes: builder, versions, send, the customer's page, approval
- [ ] 8. Jobs: timer with no signal, time entries, expenses, deposit marked, change orders
- [ ] 9. Close-out and suggestions
- [ ] 10. Export, delete account, events, audit log
- [ ] 11. Hardening: security headers, rate limits, accessibility, full phone-size run of the core loop
- [ ] 12. Final check by a senior reviewer, and the list of what waits for the owner

## Notes

- Checks run on this machine. GitHub Actions minutes are kept for the shop.
- Each slice lands as one or more commits on the parked branch, after the main
  chat has merged it and run every check again.
