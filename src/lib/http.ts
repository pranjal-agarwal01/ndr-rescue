// Small helpers shared by the route handlers.
import { NextResponse } from "next/server";
import { TmsError } from "./tms/client";
import { log } from "./log";

export const json = (body: unknown, status = 200) => NextResponse.json(body, { status });
export const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Turn an unexpected error into a clean JSON response and a log line (no message bodies). */
export function errorResponse(where: string, error: unknown) {
  if (error instanceof TmsError) {
    log("route_tms_error", { where, code: error.code, status: error.status });
    if (error.status === 401) return fail(401, "TMS_UNAUTHORIZED", "The TMS rejected this API key.");
    if (error.status === 404) return fail(404, "NOT_FOUND", "The TMS has no such shipment.");
    return fail(502, "TMS_UNAVAILABLE", "The TMS did not respond. Please retry.");
  }
  log("route_error", { where, error: error instanceof Error ? `${error.name}: ${error.message}` : "unknown" });
  return fail(500, "INTERNAL", "Something went wrong.");
}
