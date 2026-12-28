# V2 isolated development foundation

This branch is not ready for deployment. Automatic Git deployments are disabled for this branch until a separate preview database, synthetic accounts, environment variables and access controls have been verified. Do not merge or deploy this branch yet.

## Implemented draft
- `supabase/v2-draft/schema.sql`: separate private relational schema, membership-based authorization, immutable request history, transactional capacity checks, idempotent commands, status changes, in-app notifications and optional delivery outbox.
- `supabase/v2-draft/reconcile.sql`: read-only legacy inventory queries, including malformed record counts. No migration of production data has occurred.
- `supabase/v2-draft/synthetic-test.sql`: synthetic transaction assertions; not yet executed against a Supabase database.

The SQL is a development draft, not an approved migration. Provision a disposable local Supabase instance with the CLI, create synthetic accounts, apply the draft to that instance and execute the tests. Do not point tests or development deployments at production. Generate the final versioned migration with the Supabase CLI after passing regression and concurrency tests. Ensure the private schema is not exposed by the Data API. Test direct requests with anon, authenticated nonmembers and both membership roles.

Before production migration, take an encrypted backup, restore independently, capture the entire legacy row without sanitizing, reconcile every raw record by source book/coupon ID/array ordinal, validate timestamps and preserve raw records with missing IDs, unknown coupons or malformed data for manual review. Do not infer historical fulfillment status, users, or dates. Import only reviewed data and preserve the original table. Account provisioning is explicit and server-side. Do not add private content or credentials to the repository.

Remaining work includes authenticated Next.js integration, replacement of legacy endpoints and client storage behavior, secure asset delivery, administration UI, coupon administration, historical import and reconciliation, notification delivery workers and preferences, PWA, complete test suite and preview validation. A transactionally saved notification outbox is not a working email or push delivery system yet.

Release gate: restore rehearsal, verified isolated preview, data reconciliation, lint/type/build and security tests, and owner approval before any production migration or merge. No paid service required for the development draft.

## Offline reconciliation helper

The dependency-free helper in `scripts/v2/reconcile-legacy.mjs` preserves the entire raw source row, all array elements, original IDs, notes and timestamps. It flags unknown coupons, duplicate IDs, malformed records, invalid dates and historical counts exceeding current limits, without dropping records or assigning missing users or statuses. It does not import anything. Run `node --test scripts/v2/reconcile-legacy.test.mjs` to execute synthetic tests. The CLI requires raw JSON exports as inputs and a new private output path outside the repository; it prints counts only. Review the full output privately before creating the actual database migration.

The SQL draft additionally supports membership-checked coupon create/edit/archive and per-user notification preferences. Full coupon edits are replacement operations; the client must supply all definition and visibility fields intentionally. No email or push delivery is active.
