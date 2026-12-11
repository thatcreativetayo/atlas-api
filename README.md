# Atlas API

The separate backend for [Atlas](https://github.com/thatcreativetayo/atlas).

## Stack
- Node.js 22+
- Fastify 5
- TypeScript
- MongoDB Atlas
- Zod validation
- Helmet, CORS allowlist and rate limiting

## Local development
```bash
pnpm install
cp .env.example .env
# set MONGODB_URI and ATLAS_ADMIN_TOKEN
pnpm dev
```

## Environment
See `.env.example`. Never commit secrets. Configure `CORS_ORIGINS` with the exact deployed frontend origin(s), comma-separated.

## API
- `GET /health`
- `GET /v1/campuses`
- `GET /v1/places?q=library&campus=naraguta`
- `GET /v1/campuses/:slug/snapshot`
- `POST /v1/reports`
- `POST /v1/feedback`
- `GET /v1/admin/reports` (admin token)
- `PATCH /v1/admin/reports/:id` (admin token)
- `POST /v1/admin/places/import` (admin token)
- `POST /v1/admin/network/import` (admin token)
- `GET /v1/routes/walk?campus=naraguta&from=node-a&to=node-b`

Admin requests use the `x-admin-token` header. Keep this token in a trusted operator environment, never the browser app.

## Data integrity
All public place search and snapshot responses return verified records only. Every imported place/path must include provenance and a licence/permission record. GeoJSON coordinates use [longitude, latitude]. Network imports are rejected if an edge references a node not included in the same payload. The walking router only traverses verified, explicitly open edges.

## Current limitations
Authentication, account-backed saved places, live location sharing, uploads, AI provider integration, scheduled snapshot publication, and automated tests are not included in this first API foundation. Location-sharing endpoints will need recipient consent, expiry, token hashing and revocation before release.

## Deployment checklist

1. Provision a MongoDB Atlas database and create a least-privilege application user.
2. Deploy this repository on a Node 22 host with `pnpm build` as the build command and `pnpm start` as the start command.
3. Set `MONGODB_URI`, `MONGODB_DB`, `ATLAS_ADMIN_TOKEN`, `CORS_ORIGINS`, `PORT` and `HOST` in the host's secret/environment settings.
4. Set `CORS_ORIGINS` to the exact frontend origin, without a trailing slash.
5. Verify `/health`, then test a non-sensitive request to `/v1/campuses`.
6. Keep the admin token in a password manager or deployment secret store. Never put it in `NEXT_PUBLIC_*` variables or browser code.
7. Back up MongoDB and test restore before accepting real user reports.

The API is not deployable until the MongoDB connection and a strong admin token are configured. CI validates TypeScript, route-graph unit tests and compilation; it does not connect to a live database.
