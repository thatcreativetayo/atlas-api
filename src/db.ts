import { MongoClient, type Db } from "mongodb";
import { env } from "./config.js";

let client: MongoClient | undefined;
let database: Db | undefined;
let indexes: Promise<void> | undefined;

export async function getDb(): Promise<Db> {
  if (database) return database;
  client ??= new MongoClient(env.MONGODB_URI, {
    maxPoolSize: 20,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 7000,
    connectTimeoutMS: 7000,
  });
  await client.connect();
  database = client.db(env.MONGODB_DB);
  indexes ??= Promise.all([
    database.collection("places").createIndex({ campusSlug: 1, slug: 1 }, { unique: true }),
    database.collection("places").createIndex({ location: "2dsphere" }),
    database.collection("places").createIndex({ campusSlug: 1, verificationStatus: 1, category: 1 }),
    database.collection("places").createIndex({ name: "text", aliases: "text", department: "text", category: "text" }),
    database.collection("pathNodes").createIndex({ campusSlug: 1, location: "2dsphere" }),
    database.collection("pathEdges").createIndex({ campusSlug: 1, fromNodeId: 1, toNodeId: 1 }),
    database.collection("reports").createIndex({ status: 1, createdAt: -1 }),
    database.collection("feedback").createIndex({ createdAt: -1 }),
    database.collection("auditLog").createIndex({ createdAt: -1 }),
    database.collection("campusSnapshots").createIndex({ campusSlug: 1, version: -1 }),
    database.collection("authChallenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    database.collection("authChallenges").createIndex({ email: 1, createdAt: -1 }),
    database.collection("users").createIndex({ email: 1 }, { unique: true }),
    database.collection("users").createIndex({ id: 1 }, { unique: true }),
    database.collection("userPreferences").createIndex({ userId: 1 }, { unique: true }),
    database.collection("shareSessions").createIndex({ tokenHash: 1 }, { unique: true }),
    database.collection("shareSessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    database.collection("shareSessions").createIndex({ ownerId: 1, createdAt: -1 }),
    database.collection("campusKnowledge").createIndex({ campusSlug: 1, status: 1, title: "text", content: "text", tags: "text" }),
    database.collection("campusKnowledge").createIndex({ campusSlug: 1, slug: 1 }, { unique: true }),
  ]).then(() => undefined);
  await indexes;
  return database;
}

export async function closeDb() {
  await client?.close();
  client = undefined;
  database = undefined;
  indexes = undefined;
}
