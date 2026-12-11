import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getDb } from "./db.js";
import { requireUser } from "./auth.js";

const createSchema = z.object({ expiresInHours: z.union([z.literal(1), z.literal(8), z.literal(24)]) }).strict();
const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(10000).optional(),
}).strict();
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function registerShareRoutes(app: FastifyInstance) {
  app.post("/v1/shares", async (request, reply) => {
    const owner = await requireUser(request, reply);
    if (!owner) return;
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_expiry" });
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + parsed.data.expiresInHours * 60 * 60 * 1000);
    const db = await getDb();
    const result = await db.collection("shareSessions").insertOne({
      id: randomBytes(16).toString("hex"),
      ownerId: owner.id,
      tokenHash: hashToken(token),
      createdAt: now,
      expiresAt,
      acceptedAt: null,
      revokedAt: null,
      lastLocation: null,
      lastUpdatedAt: null,
    });
    return reply.code(201).send({ id: result.insertedId ? undefined : undefined, shareId: (await db.collection("shareSessions").findOne({ tokenHash: hashToken(token) }))?.id, token, expiresAt, recipientConsentRequired: true });
  });

  app.post<{ Params: { token: string } }>("/v1/shares/:token/accept", async (request, reply) => {
    const db = await getDb();
    const result = await db.collection("shareSessions").updateOne(
      { tokenHash: hashToken(request.params.token), expiresAt: { $gt: new Date() }, revokedAt: null, acceptedAt: null },
      { $set: { acceptedAt: new Date() } },
    );
    if (!result.matchedCount) return reply.code(404).send({ error: "share_unavailable", message: "This location link is expired, revoked or already accepted." });
    return { accepted: true };
  });

  app.get<{ Params: { token: string } }>("/v1/shares/:token", async (request, reply) => {
    const db = await getDb();
    const share = await db.collection("shareSessions").findOne({
      tokenHash: hashToken(request.params.token),
      expiresAt: { $gt: new Date() },
      revokedAt: null,
      acceptedAt: { $ne: null },
    }, { projection: { _id: 0, lastLocation: 1, lastUpdatedAt: 1, expiresAt: 1 } });
    if (!share) return reply.code(404).send({ error: "share_unavailable", message: "This link is not active. The owner may need to share it again." });
    return { location: share.lastLocation ?? null, lastUpdatedAt: share.lastUpdatedAt ?? null, expiresAt: share.expiresAt };
  });

  app.post<{ Params: { id: string } }>("/v1/shares/:id/location", async (request, reply) => {
    const owner = await requireUser(request, reply);
    if (!owner) return;
    const parsed = locationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_location" });
    const db = await getDb();
    const now = new Date();
    const result = await db.collection("shareSessions").updateOne(
      { id: request.params.id, ownerId: owner.id, acceptedAt: { $ne: null }, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { lastLocation: { latitude: parsed.data.latitude, longitude: parsed.data.longitude, accuracyMeters: parsed.data.accuracyMeters ?? null }, lastUpdatedAt: now } },
    );
    if (!result.matchedCount) return reply.code(404).send({ error: "share_not_active_or_not_accepted" });
    return { updatedAt: now };
  });

  app.post<{ Params: { id: string } }>("/v1/shares/:id/revoke", async (request, reply) => {
    const owner = await requireUser(request, reply);
    if (!owner) return;
    const db = await getDb();
    const result = await db.collection("shareSessions").updateOne(
      { id: request.params.id, ownerId: owner.id, revokedAt: null },
      { $set: { revokedAt: new Date(), lastLocation: null } },
    );
    if (!result.matchedCount) return reply.code(404).send({ error: "share_not_found" });
    return { revoked: true };
  });

  app.get("/v1/me/shares", async (request, reply) => {
    const owner = await requireUser(request, reply);
    if (!owner) return;
    const db = await getDb();
    const sessions = await db.collection("shareSessions").find(
      { ownerId: owner.id },
      { projection: { _id: 0, id: 1, createdAt: 1, expiresAt: 1, acceptedAt: 1, revokedAt: 1, lastUpdatedAt: 1 } },
    ).sort({ createdAt: -1 }).limit(20).toArray();
    return { shares: sessions };
  });
}
