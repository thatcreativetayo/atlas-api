import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { env, authEnabled } from "./config.js";
import { getDb } from "./db.js";

type SessionPayload = { sub: string; exp: number };
type UserRecord = { id: string; email: string; createdAt: Date; lastSeenAt?: Date };

const emailSchema = z.object({ email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()) });
const verifySchema = emailSchema.extend({ code: z.string().regex(/^\d{6}$/) });
const savedSchema = z.object({
  places: z.array(z.object({ campusSlug: z.enum(["naraguta", "bauchi-road", "township", "lamingo"]), slug: z.string().min(2).max(120) })).max(300),
}).strict();

function digest(value: string) {
  return createHmac("sha256", env.SESSION_SECRET ?? env.ATLAS_ADMIN_TOKEN).update(value).digest("hex");
}
function secureEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function createSession(userId: string) {
  const payload = Buffer.from(JSON.stringify({ sub: userId, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 } satisfies SessionPayload)).toString("base64url");
  return `${payload}.${digest(payload)}`;
}
function readCookie(request: FastifyRequest, name: string) {
  const cookie = request.headers.cookie ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}
export function sessionUserId(request: FastifyRequest): string | null {
  const token = readCookie(request, "atlas_session");
  if (!token || !env.SESSION_SECRET) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature || !secureEqual(signature, digest(payload))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SessionPayload;
    return parsed.sub && parsed.exp > Date.now() ? parsed.sub : null;
  } catch { return null; }
}
export async function getSessionUser(request: FastifyRequest): Promise<UserRecord | null> {
  const id = sessionUserId(request);
  if (!id) return null;
  const db = await getDb();
  return db.collection<UserRecord>("users").findOne({ id }, { projection: { _id: 0 } });
}
export async function requireUser(request: FastifyRequest, reply: FastifyReply) {
  const user = await getSessionUser(request);
  if (!user) {
    reply.code(401).send({ error: "authentication_required", message: "Sign in to continue." });
    return null;
  }
  return user;
}
function setSessionCookie(reply: FastifyReply, userId: string) {
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  reply.header("set-cookie", `atlas_session=${encodeURIComponent(createSession(userId))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
}
function clearSessionCookie(reply: FastifyReply) {
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  reply.header("set-cookie", `atlas_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

export async function registerAuthRoutes(app: FastifyInstance) {
  app.post("/v1/auth/request-code", { config: { rateLimit: { max: 4, timeWindow: "15 minutes" } } }, async (request, reply) => {
    if (!authEnabled) return reply.code(503).send({ error: "authentication_not_configured", message: "Email sign-in is not configured on this deployment yet." });
    const parsed = emailSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_email" });
    const email = parsed.data.email;
    const code = String(randomInt(100000, 1000000));
    const codeHash = digest(`${email}:${code}`);
    const db = await getDb();
    const now = new Date();
    await db.collection("authChallenges").updateOne(
      { email },
      { $set: { email, codeHash, attempts: 0, expiresAt: new Date(now.getTime() + 10 * 60 * 1000), createdAt: now } },
      { upsert: true },
    );
    const sent = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.AUTH_FROM_EMAIL,
        to: [email],
        subject: "Your Atlas sign-in code",
        html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#21191e"><p style="font-size:12px;letter-spacing:.12em">ATLAS</p><h1 style="font-size:26px">Your sign-in code</h1><p>Use this code to sign in. It expires in 10 minutes.</p><p style="font-size:32px;font-weight:700;letter-spacing:8px">${code}</p><p style="color:#81747b;font-size:12px">If you didn't request this, you can ignore this email.</p></div>`,
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!sent.ok) {
      request.log.error({ status: sent.status }, "email delivery failed");
      return reply.code(502).send({ error: "email_delivery_failed", message: "We couldn't send the sign-in email. Try again shortly." });
    }
    return { ok: true, expiresInSeconds: 600 };
  });

  app.post("/v1/auth/verify-code", { config: { rateLimit: { max: 8, timeWindow: "15 minutes" } } }, async (request, reply) => {
    if (!authEnabled) return reply.code(503).send({ error: "authentication_not_configured" });
    const parsed = verifySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_code" });
    const { email, code } = parsed.data;
    const db = await getDb();
    const challenge = await db.collection("authChallenges").findOne({ email, expiresAt: { $gt: new Date() } });
    if (!challenge || Number(challenge.attempts ?? 0) >= 5) return reply.code(400).send({ error: "code_expired", message: "That code has expired. Request a new one." });
    const expected = String(challenge.codeHash ?? "");
    if (!secureEqual(expected, digest(`${email}:${code}`))) {
      await db.collection("authChallenges").updateOne({ _id: challenge._id }, { $inc: { attempts: 1 } });
      return reply.code(400).send({ error: "invalid_code", message: "That code doesn't match." });
    }
    await db.collection("authChallenges").deleteOne({ _id: challenge._id });
    const now = new Date();
    await db.collection("users").updateOne(
      { email },
      { $set: { lastSeenAt: now }, $setOnInsert: { id: randomUUID(), email, createdAt: now } },
      { upsert: true },
    );
    const user = await db.collection<UserRecord>("users").findOne({ email }, { projection: { _id: 0 } });
    if (!user) return reply.code(500).send({ error: "account_creation_failed" });
    setSessionCookie(reply, user.id);
    return { user: { id: user.id, email: user.email, createdAt: user.createdAt } };
  });

  app.get("/v1/me", async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: "authentication_required" });
    return { user: { id: user.id, email: user.email, createdAt: user.createdAt } };
  });

  app.post("/v1/auth/logout", async (_request, reply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get("/v1/me/saved-places", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const db = await getDb();
    const record = await db.collection("userPreferences").findOne({ userId: user.id }, { projection: { _id: 0, savedPlaces: 1 } });
    return { places: record?.savedPlaces ?? [] };
  });

  app.put("/v1/me/saved-places", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const parsed = savedSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_payload" });
    const db = await getDb();
    const unique = [...new Map(parsed.data.places.map((place) => [`${place.campusSlug}/${place.slug}`, place])).values()];
    const keys = unique.map((place) => ({ campusSlug: place.campusSlug, slug: place.slug }));
    const count = keys.length ? await db.collection("places").countDocuments({ $or: keys.map((item) => ({ ...item, verificationStatus: "verified" })) }) : 0;
    if (count !== keys.length) return reply.code(400).send({ error: "unverified_or_missing_place" });
    await db.collection("userPreferences").updateOne(
      { userId: user.id },
      { $set: { savedPlaces: unique, updatedAt: new Date() }, $setOnInsert: { userId: user.id } },
      { upsert: true },
    );
    return { places: unique };
  });
}
