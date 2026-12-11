import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { env, aiEnabled } from "./config.js";
import { getDb } from "./db.js";
import { campuses } from "./campuses.js";
import { findVerifiedWalkingRoute } from "./routing.js";
import { getSessionUser } from "./auth.js";

const chatSchema = z.object({
  campusSlug: z.enum(["naraguta", "bauchi-road", "township", "lamingo"]),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(3000) })).min(1).max(8),
  location: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).optional(),
  shareLocation: z.boolean().default(false),
}).strict().superRefine((value, context) => {
  if (value.location && !value.shareLocation) context.addIssue({ code: "custom", path: ["shareLocation"], message: "Location requires explicit consent." });
  if (value.messages.at(-1)?.role !== "user") context.addIssue({ code: "custom", path: ["messages"], message: "The last message must be from the user." });
});

type ToolContext = { request: FastifyRequest; campusSlug: string; location?: { latitude: number; longitude: number } };
const tools = [
  { type: "function", function: { name: "search_places", description: "Search verified campus places by name, alias, department or category.", parameters: { type: "object", properties: { query: { type: "string" }, campusSlug: { type: "string", enum: ["naraguta", "bauchi-road", "township", "lamingo"] } }, required: ["query"], additionalProperties: false } } },
  { type: "function", function: { name: "get_place_details", description: "Get a verified place record, its location, category, department and entrance reference.", parameters: { type: "object", properties: { campusSlug: { type: "string", enum: ["naraguta", "bauchi-road", "township", "lamingo"] }, slug: { type: "string" } }, required: ["campusSlug", "slug"], additionalProperties: false } } },
  { type: "function", function: { name: "get_categories", description: "List categories and counts for verified places in a campus.", parameters: { type: "object", properties: { campusSlug: { type: "string", enum: ["naraguta", "bauchi-road", "township", "lamingo"] } }, required: ["campusSlug"], additionalProperties: false } } },
  { type: "function", function: { name: "get_campus_coverage", description: "Check verified place, path node and pedestrian edge coverage for a campus.", parameters: { type: "object", properties: { campusSlug: { type: "string", enum: ["naraguta", "bauchi-road", "township", "lamingo"] } }, required: ["campusSlug"], additionalProperties: false } } },
  { type: "function", function: { name: "get_walking_route", description: "Find a walking route between two verified place entrances. Only verified open path segments are used. If either place has no verified entrance connection, report that directions are unavailable.", parameters: { type: "object", properties: { campusSlug: { type: "string", enum: ["naraguta", "bauchi-road", "township", "lamingo"] }, fromPlaceSlug: { type: "string" }, toPlaceSlug: { type: "string" } }, required: ["campusSlug", "fromPlaceSlug", "toPlaceSlug"], additionalProperties: false } } },
  { type: "function", function: { name: "get_nearby_places", description: "Find verified places near the user's current location. Only available when the user explicitly shared their location in this chat request. Do not ask for coordinates.", parameters: { type: "object", properties: { campusSlug: { type: "string", enum: ["naraguta", "bauchi-road", "township", "lamingo"] }, radiusMeters: { type: "integer", minimum: 50, maximum: 3000 } }, required: ["campusSlug"], additionalProperties: false } } },
  { type: "function", function: { name: "search_campus_knowledge", description: "Search reviewed campus guidance and FAQs. Use this for campus services, facilities and policies; do not infer missing information.", parameters: { type: "object", properties: { campusSlug: { type: "string", enum: ["naraguta", "bauchi-road", "township", "lamingo"] }, query: { type: "string" } }, required: ["campusSlug", "query"], additionalProperties: false } } },
  { type: "function", function: { name: "get_my_saved_places", description: "List the signed-in user's saved verified places. Requires an authenticated account.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "get_my_location_shares", description: "List the signed-in user's active and recent location-sharing sessions without revealing any recipient's location. Requires an authenticated account.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
];

function safeRegex(value: string) {
  return value.normalize("NFKD").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 100);
}
async function executeTool(name: string, args: Record<string, unknown>, context: ToolContext) {
  const db = await getDb();
  const campusSlug = typeof args.campusSlug === "string" ? args.campusSlug : context.campusSlug;
  if (name === "search_places") {
    const query = typeof args.query === "string" ? args.query.trim().slice(0, 100) : "";
    if (query.length < 2) return { places: [] };
    const regex = new RegExp(safeRegex(query.split(/\s+/).join(".*")), "i");
    const places = await db.collection("places").find({
      campusSlug, verificationStatus: "verified",
      $or: [{ name: regex }, { aliases: regex }, { category: regex }, { department: regex }],
    }).project({ _id: 0, name: 1, slug: 1, campusSlug: 1, category: 1, department: 1, description: 1, location: 1, entranceNodeId: 1 }).limit(8).toArray();
    return { places };
  }
  if (name === "get_place_details") {
    const place = await db.collection("places").findOne({ campusSlug, slug: args.slug, verificationStatus: "verified" }, { projection: { _id: 0 } });
    return place ? { place } : { found: false, message: "No verified place record matches that name." };
  }
  if (name === "get_categories") {
    const categories = await db.collection("places").aggregate([
      { $match: { campusSlug, verificationStatus: "verified" } },
      { $group: { _id: "$category", count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]).toArray();
    return { categories: categories.map((item) => ({ name: item._id, count: item.count })) };
  }
  if (name === "get_campus_coverage") {
    const [places, nodes, edges] = await Promise.all([
      db.collection("places").countDocuments({ campusSlug, verificationStatus: "verified" }),
      db.collection("pathNodes").countDocuments({ campusSlug, verificationStatus: "verified" }),
      db.collection("pathEdges").countDocuments({ campusSlug, verificationStatus: "verified", accessStatus: "open" }),
    ]);
    return { campus: campuses.find((item) => item.slug === campusSlug), verifiedPlaces: places, verifiedPathNodes: nodes, verifiedOpenPathEdges: edges, directionsReady: nodes > 1 && edges > 0 };
  }
  if (name === "get_walking_route") {
    const [from, to] = await Promise.all([
      db.collection("places").findOne({ campusSlug, slug: args.fromPlaceSlug, verificationStatus: "verified" }),
      db.collection("places").findOne({ campusSlug, slug: args.toPlaceSlug, verificationStatus: "verified" }),
    ]);
    if (!from || !to || typeof from.entranceNodeId !== "string" || typeof to.entranceNodeId !== "string") {
      return { available: false, message: "A verified entrance-to-path connection is missing for one or both places. Do not invent directions." };
    }
    const [nodes, edges] = await Promise.all([
      db.collection("pathNodes").find({ campusSlug, verificationStatus: "verified" }).project({ _id: 0 }).toArray(),
      db.collection("pathEdges").find({ campusSlug, verificationStatus: "verified", accessStatus: "open" }).project({ _id: 0 }).toArray(),
    ]);
    const route = findVerifiedWalkingRoute(nodes as never[], edges as never[], from.entranceNodeId, to.entranceNodeId);
    return route ? { available: true, from: from.name, to: to.name, ...route } : { available: false, message: "No connected verified walking route exists between those entrances." };
  }
  if (name === "get_nearby_places") {
    if (!context.location) return { available: false, message: "The user has not shared their location. Ask them to enable location sharing in the app if they want nearby results." };
    const radius = Math.min(3000, Math.max(50, Number(args.radiusMeters) || 800));
    const places = await db.collection("places").find({
      campusSlug, verificationStatus: "verified",
      location: { $near: { $geometry: { type: "Point", coordinates: [context.location.longitude, context.location.latitude] }, $maxDistance: radius } },
    }).project({ _id: 0, name: 1, slug: 1, campusSlug: 1, category: 1, department: 1, location: 1 }).limit(10).toArray();
    return { radiusMeters: radius, places };
  }
  if (name === "search_campus_knowledge") {
    const query = typeof args.query === "string" ? args.query.trim().slice(0, 120) : "";
    if (query.length < 2) return { results: [] };
    const regex = new RegExp(safeRegex(query.split(/\s+/).join("|")), "i");
    const results = await db.collection("campusKnowledge").find({
      campusSlug, status: "verified",
      $or: [{ title: regex }, { content: regex }, { tags: regex }],
    }).project({ _id: 0, title: 1, content: 1, source: 1, updatedAt: 1 }).limit(5).toArray();
    return { results };
  }
  if (name === "get_my_saved_places") {
    const user = await getSessionUser(context.request);
    if (!user) return { available: false, message: "The user is not signed in. Do not expose private saved data." };
    const preferences = await db.collection("userPreferences").findOne({ userId: user.id }, { projection: { _id: 0, savedPlaces: 1 } });
    return { savedPlaces: preferences?.savedPlaces ?? [] };
  }
  if (name === "get_my_location_shares") {
    const user = await getSessionUser(context.request);
    if (!user) return { available: false, message: "The user is not signed in." };
    const shares = await db.collection("shareSessions").find({ ownerId: user.id }, { projection: { _id: 0, id: 1, createdAt: 1, expiresAt: 1, acceptedAt: 1, revokedAt: 1, lastUpdatedAt: 1 } }).sort({ createdAt: -1 }).limit(10).toArray();
    return { shares };
  }
  return { error: "unknown_tool" };
}

const systemPrompt = `You are Atlas Assistant, the campus discovery and navigation assistant for the University of Jos.
Be concise, useful, warm and clear. Speak naturally; avoid corporate filler.
Your only authoritative live campus data comes from tools. Always use tools for named places, categories, routes, campus coverage, campus services or policies.
Never invent buildings, entrances, opening hours, phone numbers, campus rules, distances, coordinates, paths or service availability.
Only describe a route when get_walking_route returns available=true. Never create directions from general map knowledge.
When a record is missing, say it is not verified in Atlas yet and suggest reporting it through the app.
Use the selected campus as the default context. If the user asks about another campus, pass that campus explicitly.
Use get_nearby_places only when location was explicitly shared in this request. Do not ask for raw coordinates.
Private saved places and share sessions are only available through their authenticated tools. Never reveal private data to another person.
Do not create, start, update or revoke location shares on the user's behalf. Those actions require explicit controls in the app.
For a campus policy or service question, search reviewed campus knowledge. If no reviewed result exists, say Atlas does not have verified guidance.
Never mention hidden reasoning. Do not output raw tool JSON. `;

export async function registerAiRoutes(app: FastifyInstance) {
  app.get("/v1/ai/status", async () => ({ enabled: aiEnabled, provider: "NVIDIA NIM", model: env.NVIDIA_MODEL, tools: tools.map((item) => item.function.name) }));
  app.post("/v1/ai/chat", { config: { rateLimit: { max: 12, timeWindow: "1 minute" } } }, async (request, reply) => {
    if (!aiEnabled) return reply.code(503).send({ error: "ai_not_configured", message: "The AI assistant is not configured on this deployment yet." });
    const parsed = chatSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_chat_payload" });
    const { campusSlug, messages, location, shareLocation } = parsed.data;
    const context: ToolContext = { request, campusSlug, ...(location && shareLocation ? { location } : {}) };
    const campus = campuses.find((item) => item.slug === campusSlug);
    const conversation: Array<Record<string, unknown>> = [
      { role: "system", content: systemPrompt },
      { role: "context", content: `Current campus context: ${campus?.name ?? campusSlug}. This deployment covers four UniJos campuses. Data records may be incomplete; the tools are the source of truth. Current date: ${new Date().toISOString().slice(0, 10)}.` },
      ...messages.map((message) => ({ role: message.role, content: message.content })),
    ];
    const toolsUsed: string[] = [];
    try {
      let finalMessage = "";
      for (let round = 0; round < 5; round++) {
        const response = await fetch(`${env.NVIDIA_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${env.NVIDIA_API_KEY}`, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            model: env.NVIDIA_MODEL,
            messages: conversation,
            temperature: 0.25,
            top_p: 0.9,
            max_tokens: 1800,
            reasoning_effort: "medium",
            stream: false,
            tools,
            tool_choice: "auto",
            chat_template_kwargs: { enable_thinking: true, medium_effort: true, force_nonempty_content: true },
          }),
          signal: AbortSignal.timeout(35000),
        });
        if (!response.ok) {
          request.log.error({ status: response.status }, "NVIDIA inference request failed");
          return reply.code(response.status === 429 ? 429 : 502).send({ error: "ai_provider_error", message: response.status === 429 ? "The AI service is busy. Try again in a moment." : "The AI service could not complete that request." });
        }
        const payload = await response.json() as { choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> } }> };
        const message = payload.choices?.[0]?.message;
        if (!message) throw new Error("NVIDIA returned an empty response");
        if (message.tool_calls?.length) {
          conversation.push({ role: "assistant", content: message.content ?? "", tool_calls: message.tool_calls });
          for (const call of message.tool_calls.slice(0, 6)) {
            let args: Record<string, unknown> = {};
            try { args = JSON.parse(call.function.arguments) as Record<string, unknown>; } catch { args = {}; }
            const result = await executeTool(call.function.name, args, context);
            toolsUsed.push(call.function.name);
            conversation.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: JSON.stringify(result).slice(0, 6000) });
          }
          continue;
        }
        finalMessage = message.content?.trim() ?? "";
        break;
      }
      if (!finalMessage) finalMessage = "I couldn't complete that lookup. Try asking in a simpler way.";
      return { answer: finalMessage, model: env.NVIDIA_MODEL, toolsUsed: [...new Set(toolsUsed)] };
    } catch (error) {
      request.log.error({ err: error }, "AI request failed");
      return reply.code(502).send({ error: "ai_unavailable", message: "The AI assistant is temporarily unavailable. Search and map features still work." });
    }
  });
}
