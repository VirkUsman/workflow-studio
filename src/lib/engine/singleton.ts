import { getDb } from "../db";
import { Engine } from "./index";

const g = globalThis as unknown as { __wsEngine?: Engine };

/** Producer-side engine for the Next.js API routes (no worker in this process). */
export function getEngine(): Engine {
  g.__wsEngine ??= new Engine(getDb(), process.env.REDIS_URL ?? "redis://localhost:6379");
  return g.__wsEngine;
}
