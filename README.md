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
