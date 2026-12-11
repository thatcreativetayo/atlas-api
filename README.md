# Atlas API

The separate backend for [Atlas](https://github.com/thatcreativetayo/atlas).

## Stack
- Node.js 22+
- Fastify 5 + TypeScript
- MongoDB Atlas
- NVIDIA NIM (OpenAI-compatible Nemotron 3 Ultra endpoint)
- Email one-time codes through Resend
- Zod validation, Helmet, CORS allowlist and rate limiting

## Local development
```bash
pnpm install
cp .env.example .env
# configure MongoDB and provider secrets
pnpm dev
```

## Environment
See `.env.example`. Never commit secrets. Configure `CORS_ORIGINS` with exact frontend origins, comma-separated.

- `MONGODB_URI`, `MONGODB_DB`: database connection.
- `ATLAS_ADMIN_TOKEN`: private moderation/import API token.
- `SESSION_SECRET`: at least 32 random characters, used for signed sessions and one-time code hashes.
- `RESEND_API_KEY`, `AUTH_FROM_EMAIL`: enable email OTP sign-in.
- `NVIDIA_API_KEY`: enable Atlas Assistant using NVIDIA NIM.
- `NVIDIA_MODEL`: defaults to `nvidia/nemotron-3-ultra-550b-a55b`.
- `NVIDIA_BASE_URL`: defaults to `https://integrate.api.nvidia.com/v1`.

## API
- `GET /health`, `GET /v1/status`
- `GET /v1/campuses`, `GET /v1/places`, `GET /v1/campuses/:slug/snapshot`
- `GET /v1/routes/walk`
- `POST /v1/auth/request-code`, `POST /v1/auth/verify-code`, `GET /v1/me`, `POST /v1/auth/logout`
- `GET/PUT /v1/me/saved-places`
- `POST /v1/shares`, `POST /v1/shares/:token/accept`, `GET /v1/shares/:token`, `POST /v1/shares/:id/location`, `POST /v1/shares/:id/revoke`, `GET /v1/me/shares`
- `GET /v1/ai/status`, `POST /v1/ai/chat`
- `POST /v1/reports`, `POST /v1/feedback`
- `GET /v1/admin/overview`, `GET /v1/admin/reports`, `GET /v1/admin/feedback`, `GET /v1/admin/places`, `PATCH /v1/admin/places/:campus/:slug`
- `POST /v1/admin/places/import`, `POST /v1/admin/network/import`, `POST /v1/admin/knowledge/import`, `GET /v1/admin/knowledge`

Admin requests use `x-admin-token`. Keep this token in a trusted operator environment, never in browser code.

## Atlas Assistant
The AI route uses NVIDIA's OpenAI-compatible endpoint. Its tools are read-only and grounded in verified MongoDB records:
- place search and details
- category counts and campus data coverage
- walking routes between verified entrance nodes
- nearby verified places, only when the user explicitly shares location
- reviewed campus knowledge and FAQs
- the signed-in user's saved places and own share-session status

The model cannot invent map records or routes, and it cannot create, publish, or revoke location shares. Location-sharing actions remain explicit UI operations. The API sends only the last eight client-provided conversation messages to NVIDIA; chat history is not stored server-side. Location coordinates are request-scoped and are not persisted by the AI endpoint.

NVIDIA's free endpoint is intended for development and testing and is subject to NVIDIA's trial terms and capacity/rate limits. Do not assume unlimited production availability. A production deployment should have a fallback or budgeted inference provider.

## Authentication and location sharing
Sign-in uses email one-time codes. Configure Resend and a strong session secret. Sessions are signed, HttpOnly, SameSite=Lax cookies. Share links use random bearer tokens stored only as SHA-256 hashes. A recipient must explicitly accept before the owner can publish a location. Only the latest location is stored; it is overwritten on updates, and share sessions expire or can be revoked. Browser/PWA location updates work only while the owner has the app active; continuous background tracking is not promised.

## Data integrity and map provider
All public place search and snapshots return verified records only. Imports require provenance and a reviewed licence/permission record for verified data. GeoJSON coordinates use [longitude, latitude]. Routing only traverses verified, explicitly open pedestrian edges and requires verified entrance-node connections.

The frontend defaults to OpenFreeMap's public MapLibre style `https://tiles.openfreemap.org/styles/liberty`. OpenFreeMap permits commercial use and provides attribution through MapLibre; its offline download limits apply. Map data is OpenStreetMap-derived and ODbL attribution/share-alike obligations apply to derived datasets. See [OpenFreeMap](https://openfreemap.org/), [quick start](https://openfreemap.org/quick_start/) and [OSM copyright](https://www.openstreetmap.org/copyright).

## Deployment checklist
1. Provision MongoDB Atlas and a least-privilege database user.
2. Deploy on Node.js 22+ with `pnpm build` and `pnpm start`.
3. Configure every environment variable in the hosting provider's secret manager.
4. Set exact frontend origins in `CORS_ORIGINS`.
5. Test `/health`, `/v1/status`, auth email delivery, AI status and admin authorization.
6. Back up MongoDB and test restore.
7. Import only campus records with documented source rights; review them before publishing.

The API can compile without provider secrets, but authentication and AI remain disabled until their respective environment variables are configured. No real campus places or walking paths are fabricated or seeded.
