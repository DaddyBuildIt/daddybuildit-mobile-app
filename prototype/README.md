# Benchbook phone version

One self-contained page for a private Claude artifact. It keeps its data on the
phone and uses the same pricing and numbers engine as the app (`@benchbook/engine`).
The page only formats; every money and time figure comes from the engine.

- Build: `node build.mjs` (writes `dist/benchbook.html`; `dist/` is not committed).
- Run the page locally: `node serve.mjs`.
- Tests: `npm test` (unit) and `npm run test:e2e` (browser, phone sizes). Set
  `BB_PROTO_E2E_PORT` to use a port other than 3210.

## One-tap facts

All optional, all one tap, nothing chosen by default, each with a way to clear it.

- Why a quote was lost: "The customer said no" on a quote that is out with the customer.
- Why a job ran over: asked at close-out, only when the logged minutes are more than the quoted minutes.
- Where a customer came from: on the quote, since the phone version has no customer list.

The words for every code live in `src/labels.ts`. Your numbers shows "Why quotes
were lost", "Why jobs ran over" and "Where your work comes from" from the engine's
`computeLostReasons`, `computeOverReasons` and `computeWinsBySource`.
