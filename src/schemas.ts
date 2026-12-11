import { z } from "zod";

export const campusSlugSchema = z.enum(["naraguta", "bauchi-road", "township", "lamingo"]);
const sourceSchema = z.object({
  name: z.string().trim().min(2).max(120),
  url: z.string().url().max(1000).optional(),
  licence: z.string().trim().min(2).max(160),
  attribution: z.string().trim().min(2).max(500),
  permissionStatus: z.enum(["open", "permission_granted", "public_domain", "unknown"]),
});
const pointSchema = z.object({
  type: z.literal("Point"),
  coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
});
export const placeSchema = z.object({
  campusSlug: campusSlugSchema,
  slug: z.string().trim().min(2).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().trim().min(2).max(160),
  aliases: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  category: z.string().trim().min(2).max(80),
  department: z.string().trim().max(120).optional(),
  entranceNodeId: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(1200).optional(),
  location: pointSchema,
  verificationStatus: z.enum(["candidate", "needs_review", "verified"]),
  verifiedAt: z.string().datetime().optional(),
  sources: z.array(sourceSchema).min(1).max(10),
}).strict().superRefine((place, context) => {
  if (place.verificationStatus === "verified" && place.sources.some((source) => source.permissionStatus === "unknown")) {
    context.addIssue({
      code: "custom",
      path: ["sources"],
      message: "Verified public places require a reviewed open licence or explicit permission record.",
    });
  }
});
export const placesImportSchema = z.object({ places: z.array(placeSchema).min(1).max(500) }).strict();
export const feedbackSchema = z.object({
  type: z.enum(["general", "bug", "feature", "usability"]),
  message: z.string().trim().min(5).max(2000),
  campusSlug: campusSlugSchema.optional(),
}).strict();
export const reportSchema = z.object({
  targetType: z.enum(["place", "path", "campus", "other"]),
  targetId: z.string().trim().max(160).optional(),
  campusSlug: campusSlugSchema,
  issueType: z.enum(["wrong_name", "wrong_location", "missing_place", "wrong_entrance", "blocked_path", "restricted_path", "duplicate", "other"]),
  note: z.string().trim().max(2000).optional(),
}).strict();
export const networkImportSchema = z.object({
  campusSlug: campusSlugSchema,
  nodes: z.array(z.object({
    id: z.string().min(2).max(120),
    location: pointSchema,
    nodeType: z.enum(["junction", "entrance", "gate", "landmark"]),
    verificationStatus: z.enum(["candidate", "needs_review", "verified"]),
    sources: z.array(sourceSchema).min(1).max(10),
  })).max(5000),
  edges: z.array(z.object({
    id: z.string().min(2).max(160),
    fromNodeId: z.string().min(2).max(120),
    toNodeId: z.string().min(2).max(120),
    geometry: z.object({ type: z.literal("LineString"), coordinates: z.array(z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])).min(2) }),
    lengthMeters: z.number().positive().max(10000),
    accessStatus: z.enum(["open", "closed", "restricted", "unknown"]),
    verificationStatus: z.enum(["candidate", "needs_review", "verified"]),
    sources: z.array(sourceSchema).min(1).max(10),
  })).max(10000),
}).strict().superRefine((network, context) => {
  for (const [index, node] of network.nodes.entries()) {
    if (node.verificationStatus === "verified" && node.sources.some((source) => source.permissionStatus === "unknown")) {
      context.addIssue({ code: "custom", path: ["nodes", index, "sources"], message: "Verified path nodes require reviewed source rights." });
    }
  }
  for (const [index, edge] of network.edges.entries()) {
    if (edge.verificationStatus === "verified" && edge.sources.some((source) => source.permissionStatus === "unknown")) {
      context.addIssue({ code: "custom", path: ["edges", index, "sources"], message: "Verified path edges require reviewed source rights." });
    }
  }
});
export const moderationSchema = z.object({
  status: z.enum(["approved", "rejected", "needs_information", "duplicate"]),
  moderationNote: z.string().trim().max(1000).optional(),
}).strict();