import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { env, allowedOrigins } from "./config.js";
import { getDb, closeDb } from "./db.js";
import { campuses } from "./campuses.js";
import { feedbackSchema, moderationSchema, networkImportSchema, placesImportSchema, reportSchema, campusSlugSchema } from "./schemas.js";
import { findVerifiedWalkingRoute } from "./routing.js";
import { registerAuthRoutes } from "./auth.js";
import { registerShareRoutes } from "./shares.js";
import { registerAiRoutes } from "./ai.js";
import { registerAdminRoutes } from "./admin.js";

const app = Fastify({
  logger: { level: env.NODE_ENV === "production" ? "info" : "debug", redact: ["req.headers.authorization", "req.headers.x-admin-token"] },
  bodyLimit: 1024 * 1024,
  trustProxy: true,
});

await app.register(helmet, { contentSecurityPolicy: false });
await app.register(cors, {
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed"), false);
  },
  methods: ["GET", "POST", "PUT", "PATCH", "OPTIONS"],
  credentials: true,
});
await app.register(rateLimit, { max: env.RATE_LIMIT_MAX, timeWindow: env.RATE_LIMIT_WINDOW });

app.addHook("onRequest", async (request, reply) => {
  reply.header("x-content-type-options", "nosniff");
  reply.header("referrer-policy", "strict-origin-when-cross-origin");
});

function adminOnly(request: { headers: Record<string, unknown> }) {
  const token = request.headers["x-admin-token"];
  if (typeof token !== "string") return false;
  const supplied = Buffer.from(token);
  const expected = Buffer.from(env.ATLAS_ADMIN_TOKEN);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function unauthorized(reply: { code: (status: number) => { send: (payload: unknown) => unknown } }) {
  return reply.code(401).send({ error: "unauthorized", message: "Admin access is required." });
}
function normalize(value: string) { return value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function publicPlace(place: Record<string, unknown>) {
  const { _id, ...safe } = place;
  return safe;
}

app.get("/health", async () => ({ ok: true, service: "atlas-api", status: "ready", timestamp: new Date().toISOString() }));
app.get("/v1/status", async () => {
  const { authEnabled, aiEnabled } = await import("./config.js");
  return { service: "atlas-api", authEnabled, aiEnabled, campuses: campuses.map((campus) => campus.slug) };
});
app.get("/v1/campuses", async () => ({
  campuses: await Promise.all(campuses.map(async (campus) => {
    const db = await getDb();
    const [placeCount, verifiedCount, latest] = await Promise.all([
      db.collection("places").countDocuments({ campusSlug: campus.slug }),
      db.collection("places").countDocuments({ campusSlug: campus.slug, verificationStatus: "verified" }),
      db.collection("campusSnapshots").findOne({ campusSlug: campus.slug }, { sort: { version: -1 }, projection: { version: 1, generatedAt: 1 } }),
    ]);
    return { ...campus, placeCount, verifiedCount, coverageStatus: verifiedCount ? "partial" : "data-pending", latestSnapshot: latest ?? null };
  })),
}));

app.get<{ Querystring: { q?: string; campus?: string; category?: string; limit?: string } }>("/v1/places", async (request, reply) => {
  const q = (request.query.q ?? "").trim().slice(0, 120);
  const campus = request.query.campus;
  const category = request.query.category?.trim().slice(0, 80);
  const limit = Math.min(40, Math.max(1, Number(request.query.limit) || 20));
  if (campus && !campusSlugSchema.safeParse(campus).success) return reply.code(400).send({ error: "invalid_campus" });
  if (q.length < 2) return { places: [], total: 0, query: q };
  const db = await getDb();
  const filter: Record<string, unknown> = { verificationStatus: "verified" };
  if (campus) filter.campusSlug = campus;
  if (category) filter.category = category;
  const normalized = normalize(q);
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(escaped.split(" ").filter(Boolean).join(".*"), "i");
  const places = await db.collection("places").find({
    ...filter,
    $or: [{ name: regex }, { aliases: regex }, { department: regex }, { category: regex }],
  }).sort({ name: 1 }).limit(limit).toArray();
  return { places: places.map((place) => publicPlace(place as Record<string, unknown>)), total: places.length, query: q };
});

app.get<{ Params: { slug: string } }>("/v1/campuses/:slug/categories", async (request, reply) => {
  const parsed = campusSlugSchema.safeParse(request.params.slug);
  if (!parsed.success) return reply.code(404).send({ error: "campus_not_found" });
  const db = await getDb();
  const categories = await db.collection("places").aggregate([
    { $match: { campusSlug: parsed.data, verificationStatus: "verified" } },
    { $group: { _id: "$category", count: { $sum: 1 } } },
    { $sort: { _id: 1 } },
  ]).toArray();
  return { campusSlug: parsed.data, categories: categories.map((item) => ({ name: item._id, count: item.count })) };
});

app.get<{ Params: { campusSlug: string; slug: string } }>("/v1/campuses/:campusSlug/places/:slug", async (request, reply) => {
  const campus = campusSlugSchema.safeParse(request.params.campusSlug);
  if (!campus.success) return reply.code(404).send({ error: "campus_not_found" });
  const db = await getDb();
  const place = await db.collection("places").findOne({
    campusSlug: campus.data,
    slug: request.params.slug,
    verificationStatus: "verified",
  }, { projection: { _id: 0 } });
  if (!place) return reply.code(404).send({ error: "place_not_found" });
  return { place };
});

app.get<{ Params: { slug: string } }>("/v1/campuses/:slug/snapshot", async (request, reply) => {
  const parsed = campusSlugSchema.safeParse(request.params.slug);
  if (!parsed.success) return reply.code(404).send({ error: "campus_not_found" });
  const db = await getDb();
  const places = await db.collection("places").find({ campusSlug: parsed.data, verificationStatus: "verified" }).project({ _id: 0 }).sort({ name: 1 }).toArray();
  const nodes = await db.collection("pathNodes").find({ campusSlug: parsed.data, verificationStatus: "verified" }).project({ _id: 0 }).toArray();
  const edges = await db.collection("pathEdges").find({ campusSlug: parsed.data, verificationStatus: "verified", accessStatus: "open" }).project({ _id: 0 }).toArray();
  const snapshot = {
    schemaVersion: 1,
    campusSlug: parsed.data,
    version: 1,
    generatedAt: new Date().toISOString(),
    counts: { places: places.length, nodes: nodes.length, edges: edges.length },
    places, nodes, edges,
  };
  const etag = `"${Buffer.from(JSON.stringify(snapshot)).toString("base64url").slice(0, 32)}"`;
  reply.header("cache-control", "public, max-age=60, stale-while-revalidate=300").header("etag", etag);
  if (request.headers["if-none-match"] === etag) return reply.code(304).send();
  return snapshot;
});

app.post("/v1/feedback", async (request, reply) => {
  const parsed = feedbackSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: "invalid_payload", details: parsed.error.flatten() });
  const db = await getDb();
  const id = randomUUID();
  await db.collection("feedback").insertOne({ ...parsed.data, id, status: "new", createdAt: new Date() });
  return reply.code(201).send({ id, status: "received" });
});

app.post("/v1/reports", async (request, reply) => {
  const parsed = reportSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: "invalid_payload", details: parsed.error.flatten() });
  const db = await getDb();
  const id = randomUUID();
  await db.collection("reports").insertOne({ ...parsed.data, id, status: "pending", createdAt: new Date() });
  return reply.code(201).send({ id, status: "pending_review" });
});

app.get("/v1/admin/reports", async (request, reply) => {
  if (!adminOnly(request)) return unauthorized(reply);
  const db = await getDb();
  const reports = await db.collection("reports").find({}).sort({ createdAt: -1 }).limit(100).project({ _id: 0 }).toArray();
  return { reports };
});

app.get("/v1/admin/feedback", async (request, reply) => {
  if (!adminOnly(request)) return unauthorized(reply);
  const db = await getDb();
  const feedback = await db.collection("feedback").find({}).sort({ createdAt: -1 }).limit(100).project({ _id: 0 }).toArray();
  return { feedback };
});

app.patch<{ Params: { id: string } }>("/v1/admin/reports/:id", async (request, reply) => {
  if (!adminOnly(request)) return unauthorized(reply);
  const parsed = moderationSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: "invalid_payload", details: parsed.error.flatten() });
  const db = await getDb();
  const result = await db.collection("reports").updateOne(
    { id: request.params.id, status: "pending" },
    { $set: { ...parsed.data, status: parsed.data.status, moderatedAt: new Date() } },
  );
  if (!result.matchedCount) return reply.code(404).send({ error: "report_not_found_or_already_reviewed" });
  await db.collection("auditLog").insertOne({ action: "report.moderated", targetId: request.params.id, ...parsed.data, createdAt: new Date() });
  return { id: request.params.id, status: parsed.data.status };
});

app.post("/v1/admin/places/import", async (request, reply) => {
  if (!adminOnly(request)) return unauthorized(reply);
  const parsed = placesImportSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: "invalid_payload", details: parsed.error.flatten() });
  const db = await getDb();
  const now = new Date();
  const operations = parsed.data.places.map((place) => ({
    updateOne: {
      filter: { campusSlug: place.campusSlug, slug: place.slug },
      update: { $set: { ...place, normalizedName: normalize(place.name), updatedAt: now }, $setOnInsert: { createdAt: now } },
      upsert: true,
    },
  }));
  const result = await db.collection("places").bulkWrite(operations, { ordered: false });
  await db.collection("auditLog").insertOne({ action: "places.imported", count: parsed.data.places.length, created: result.upsertedCount, modified: result.modifiedCount, createdAt: now });
  return { received: parsed.data.places.length, created: result.upsertedCount, updated: result.modifiedCount };
});

app.post("/v1/admin/network/import", async (request, reply) => {
  if (!adminOnly(request)) return unauthorized(reply);
  const parsed = networkImportSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: "invalid_payload", details: parsed.error.flatten() });
  const db = await getDb();
  const { campusSlug, nodes, edges } = parsed.data;
  const existingNodes = await db.collection("pathNodes").find({ campusSlug, id: { $in: [...new Set(edges.flatMap((edge) => [edge.fromNodeId, edge.toNodeId]))] } }).project({ id: 1 }).toArray();
  const nodeIds = new Set([...nodes.map((node) => node.id), ...existingNodes.map((node) => String(node.id))]);
  if (edges.some((edge) => !nodeIds.has(edge.fromNodeId) || !nodeIds.has(edge.toNodeId))) {
    return reply.code(400).send({ error: "invalid_graph", message: "Every edge must reference a node already stored or included in this import." });
  }
  const now = new Date();
  if (nodes.length) await db.collection("pathNodes").bulkWrite(nodes.map((node) => ({
    updateOne: { filter: { campusSlug, id: node.id }, update: { $set: { ...node, campusSlug, updatedAt: now } }, upsert: true },
  })), { ordered: false });
  if (edges.length) await db.collection("pathEdges").bulkWrite(edges.map((edge) => ({
    updateOne: { filter: { campusSlug, id: edge.id }, update: { $set: { ...edge, campusSlug, updatedAt: now } }, upsert: true },
  })), { ordered: false });
  await db.collection("auditLog").insertOne({ action: "network.imported", campusSlug, nodeCount: nodes.length, edgeCount: edges.length, createdAt: now });
  return { campusSlug, nodes: nodes.length, edges: edges.length };
});

app.get<{ Querystring: { campus?: string; from?: string; to?: string; fromPlace?: string; toPlace?: string } }>("/v1/routes/walk", async (request, reply) => {
  const { campus, from, to, fromPlace, toPlace } = request.query;
  if (!campusSlugSchema.safeParse(campus).success || ((!from || !to) && (!fromPlace || !toPlace))) return reply.code(400).send({ error: "invalid_route_request" });
  const db = await getDb();
  let origin = from;
  let destination = to;
  if (fromPlace && toPlace) {
    const [originPlace, destinationPlace] = await Promise.all([
      db.collection("places").findOne({ campusSlug: campus, slug: fromPlace, verificationStatus: "verified" }),
      db.collection("places").findOne({ campusSlug: campus, slug: toPlace, verificationStatus: "verified" }),
    ]);
    if (!originPlace || !destinationPlace || typeof originPlace.entranceNodeId !== "string" || typeof destinationPlace.entranceNodeId !== "string") {
      return reply.code(404).send({ error: "verified_entrance_unavailable", message: "One or both places do not have a verified entrance connected to the pedestrian network." });
    }
    origin = originPlace.entranceNodeId;
    destination = destinationPlace.entranceNodeId;
  }
  const [nodes, edges] = await Promise.all([
    db.collection("pathNodes").find({ campusSlug: campus, verificationStatus: "verified" }).project({ _id: 0 }).toArray(),
    db.collection("pathEdges").find({ campusSlug: campus, verificationStatus: "verified", accessStatus: "open" }).project({ _id: 0 }).toArray(),
  ]);
  const route = findVerifiedWalkingRoute(nodes as never[], edges as never[], origin!, destination!);
  if (!route) return reply.code(404).send({ error: "verified_route_unavailable", message: "There is no connected verified walking route between those points." });
  return { campusSlug: campus, ...route };
});

await registerAuthRoutes(app);
await registerShareRoutes(app);
await registerAiRoutes(app);
await registerAdminRoutes(app);

app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: "not_found", path: request.url }));
app.setErrorHandler((error: unknown, request, reply) => {
  request.log.error({ err: error }, "request failed");
  const message = error instanceof Error ? error.message : "Unexpected request error";
  const candidateStatus = typeof error === "object" && error !== null && "statusCode" in error
    ? (error as { statusCode?: unknown }).statusCode
    : undefined;
  const status = typeof candidateStatus === "number" && candidateStatus >= 400 && candidateStatus <= 599
    ? candidateStatus
    : 500;
  reply.code(status).send({
    error: status >= 500 ? "internal_error" : "request_error",
    message: status >= 500 ? "Something went wrong." : message,
  });
});

app.addHook("onClose", async () => closeDb());
const shutdown = async () => { await app.close(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (error) {
  app.log.error(error);
  await closeDb();
  process.exit(1);
}