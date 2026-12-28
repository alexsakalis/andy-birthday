# Andy Birthday V2.9

Main is the production source of truth. The current release uses the existing hosted authentication, database, media and Web Push services. No new paid service or database is needed.

## Deploy
Configure ANDY_ADMIN_EMAIL and ANDY_RECIPIENT_EMAIL in the existing Vercel project's Production environment using the two existing account identifiers. Never commit these values. The build checks configuration, runs tests, and generates a Vercel Build Output API bundle. Push reviewed changes to main. Automatic deployments from other branches are disabled. Confirm the production deployment and test both account roles and notification delivery after a release.

## Development
Node.js 22. Run npm test for isolated application tests; npm start serves locally with the appropriate environment variables. Do not run synthetic redemptions on production. Database migrations are reviewed and applied separately; do not replay them automatically on existing databases. Private personalization is available only through the authenticated snapshot. The previous app remains in Git history; the previous public history may still contain private information. Keep credentials, private content and personal identifiers out of commits.

Coupon resets refill the configured maximum without adding hearts. All request history is retained; only redemptions in the current usage cycle affect remaining uses. A cancellation from a previous cycle does not change the current cycle balance.
