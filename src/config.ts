import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default("0.0.0.0"),
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().default("atlas"),
  ATLAS_ADMIN_TOKEN: z.string().min(24),
  SESSION_SECRET: z.string().min(32).optional(),
  RESEND_API_KEY: z.string().optional(),
  AUTH_FROM_EMAIL: z.string().email().default("Atlas <onboarding@resend.dev>"),
  NVIDIA_API_KEY: z.string().optional(),
  NVIDIA_MODEL: z.string().default("nvidia/nemotron-3-ultra-550b-a55b"),
  NVIDIA_BASE_URL: z.string().url().default("https://integrate.api.nvidia.com/v1"),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_WINDOW: z.string().default("1 minute"),
});

export const env = envSchema.parse(process.env);
export const allowedOrigins = env.CORS_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean);
export const authEnabled = Boolean(env.SESSION_SECRET && env.RESEND_API_KEY);
export const aiEnabled = Boolean(env.NVIDIA_API_KEY);
