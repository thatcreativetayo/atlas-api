import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "./config.js";
import { getDb } from "./db.js";

const knowledgeSchema = z.object({
  entries: z.array(z.object({
    campusSlug: z.enum(["naraguta", "bauchi-road", "township", "lamingo"]),
    slug: z.string().min(2).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    title: z.string().trim().min(3).max(160),
    content: z.string().trim().min(20).max(5000),
    tags: z.array(z.string().trim().min(2).max(60)).max(20).default([]),
    source: z.object({ name: z.string().min(2).max(120), url: z.string().url().optional(), licence: z.string().min(2).max(160), attribution: z.string().min(2).max(500), permissionStatus: z.enum(["open", "permission_granted", "public_domain", "unknown"]) }),
    status: z.enum(["candidate", "needs_review", "verified"]),
  })).min(1).max(100),
}).strict();

function adminOnly(request: { headers: Record<string, unknown> }) {
  const token = request.headers["x-admin-token"];
  if (typeof token !== "string") return false;
  const a = Buffer.from(token);
  const b = Buffer.from(env.ATLAS_ADMIN_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}
function unauthorized(reply: { code: (status: number) => { send: (payload: unknown) => unknown } }) {
  return reply.code(401).send({ error: "unauthorized", message: "Admin access is required." });
}

export async function registerAdminRoutes(app: FastifyInstance) {
  app.get("/v1/admin/overview", async (request, reply) => {
    if (!adminOnly(request)) return unauthorized(reply);
    const db = await getDb();
    const [places, verifiedPlaces, pathNodes, pathEdges, reports, feedback, knowledge] = await Promise.all([
      db.collection("places").countDocuments({}),
      db.collection("places").countDocuments({ verificationStatus: "verified" }),
      db.collection("pathNodes").countDocuments({}),
      db.collection("pathEdges").countDocuments({}),
      db.collection("reports").countDocuments({ status: "pending" }),
      db.collection("feedback").countDocuments({ status: "new" }),
      db.collection("campusKnowledge").countDocuments({ status: "verified" }),
    ]);
    return { places, verifiedPlaces, candidatePlaces: places - verifiedPlaces, pathNodes, pathEdges, pendingReports: reports, newFeedback: feedback, verifiedKnowledge: knowledge };
  });

  app.get<{ Querystring: { status?: string; campus?: string } }>("/v1/admin/places", async (request, reply) => {
    if (!adminOnly(request)) return unauthorized(reply);
    const status = ["candidate", "needs_review", "verified"].includes(request.query.status ?? "") ? request.query.status : undefined;
    const campus = ["naraguta", "bauchi-road", "township", "lamingo"].includes(request.query.campus ?? "") ? request.query.campus : undefined;
    const db = await getDb();
    const filter: Record<string, unknown> = {};
    if (status) filter.verificationStatus = status;
    if (campus) filter.campusSlug = campus;
    const places = await db.collection("places").find(filter).project({ _id: 0 }).sort({ updatedAt: -1 }).limit(100).toArray();
    return { places };
  });

  app.patch<{ Params: { campus: string; slug: string } }>("/v1/admin/places/:campus/:slug", async (request, reply) => {
    if (!adminOnly(request)) return unauthorized(reply);
    const body = z.object({ verificationStatus: z.enum(["candidate", "needs_review", "verified"]), moderationNote: z.string().max(1000).optional() }).strict().safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_payload" });
    if (body.data.verificationStatus === "verified") {
      const db = await getDb();
      const place = await db.collection("places").findOne({ campusSlug: request.params.campus, slug: request.params.slug });
      if (!place || !Array.isArray(place.sources) || place.sources.some((source) => source.permissionStatus === "unknown")) {
        return reply.code(400).send({ error: "source_permission_not_reviewed", message: "A verified place needs a reviewed licence or explicit permission record." });
      }
      if (typeof place.entranceNodeId === "string") {
        const node = await db.collection("pathNodes").findOne({ campusSlug: request.params.campus, id: place.entranceNodeId, verificationStatus: "verified" });
        if (!node) return reply.code(400).send({ error: "entrance_not_verified" });
      }
      const result = await db.collection("places").updateOne(
        { campusSlug: request.params.campus, slug: request.params.slug },
        { $set: { verificationStatus: "verified", verifiedAt: new Date().toISOString(), moderationNote: body.data.moderationNote ?? "", updatedAt: new Date() } },
      );
      if (!result.matchedCount) return reply.code(404).send({ error: "place_not_found" });
      await db.collection("auditLog").insertOne({ action: "place.verified", campusSlug: request.params.campus, slug: request.params.slug, moderationNote: body.data.moderationNote ?? "", createdAt: new Date() });
      return { campusSlug: request.params.campus, slug: request.params.slug, verificationStatus: "verified" };
    }
    const db = await getDb();
    const result = await db.collection("places").updateOne(
      { campusSlug: request.params.campus, slug: request.params.slug },
      { $set: { verificationStatus: body.data.verificationStatus, moderationNote: body.data.moderationNote ?? "", updatedAt: new Date() } },
    );
    if (!result.matchedCount) return reply.code(404).send({ error: "place_not_found" });
    await db.collection("auditLog").insertOne({ action: "place.reviewed", campusSlug: request.params.campus, slug: request.params.slug, verificationStatus: body.data.verificationStatus, createdAt: new Date() });
    return { campusSlug: request.params.campus, slug: request.params.slug, verificationStatus: body.data.verificationStatus };
  });

  app.post("/v1/admin/knowledge/import", async (request, reply) => {
    if (!adminOnly(request)) return unauthorized(reply);
    const parsed = knowledgeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_payload", details: parsed.error.flatten() });
    if (parsed.data.entries.some((entry) => entry.status === "verified" && entry.source.permissionStatus === "unknown")) {
      return reply.code(400).send({ error: "source_permission_not_reviewed" });
    }
    const db = await getDb();
    const now = new Date();
    const result = await db.collection("campusKnowledge").bulkWrite(parsed.data.entries.map((entry) => ({
      updateOne: {
        filter: { campusSlug: entry.campusSlug, slug: entry.slug },
        update: { $set: { ...entry, updatedAt: now }, $setOnInsert: { createdAt: now } },
        upsert: true,
      },
    })), { ordered: false });
    await db.collection("auditLog").insertOne({ action: "knowledge.imported", count: parsed.data.entries.length, createdAt: now });
    return { received: parsed.data.entries.length, created: result.upsertedCount, updated: result.modifiedCount };
  });

  app.get("/v1/admin/knowledge", async (request, reply) => {
    if (!adminOnly(request)) return unauthorized(reply);
    const db = await getDb();
    const entries = await db.collection("campusKnowledge").find({}).project({ _id: 0 }).sort({ updatedAt: -1 }).limit(100).toArray();
    return { entries };
  });
}
