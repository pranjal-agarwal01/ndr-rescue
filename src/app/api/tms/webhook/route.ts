// Receives ndr.created events from the TMS. The secret travels in the URL because the
// TMS only lets us register a URL. Events are also picked up by polling, so a dropped
// or duplicated webhook is harmless: a shipment gets at most one automatic conversation.
import { config } from "@/lib/config";
import { safeEqual } from "@/lib/crypto";
import { errorResponse, fail, json, readJson } from "@/lib/http";
import { ingestWebhook } from "@/lib/service";

export const maxDuration = 60;

export async function POST(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!safeEqual(token, config.cronSecret)) return fail(401, "UNAUTHORIZED", "Bad webhook token.");
  try {
    const started = await ingestWebhook(await readJson(request));
    return json({ ok: true, started });
  } catch (error) {
    return errorResponse("tms_webhook", error);
  }
}
