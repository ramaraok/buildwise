import { timingSafeEqual } from "crypto";
import { NextRequest } from "next/server";

/** Bearer BUILDWISE_API_TOKEN, compared in constant time. False when no token is configured. */
export function ciTokenAuthorized(req: NextRequest): boolean {
  const expected = process.env.BUILDWISE_API_TOKEN;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  if (!expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
