// Runs once a minute (Supabase pg_cron calls it). Two jobs:
//   1. poll the TMS NDR feed and start conversations for new failures
//   2. send the single reminder / hand silent conversations to the ops desk
import { config } from "@/lib/config";
import { safeEqual } from "@/lib/crypto";
import { errorResponse, fail, json } from "@/lib/http";
import { pollNdrFeed, processNudges } from "@/lib/service";

export const maxDuration = 60;

async function run(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  if (!safeEqual(auth, `Bearer ${config.cronSecret}`)) return fail(401, "UNAUTHORIZED", "Bad cron secret.");
  try {
    const nudged = await processNudges();
    const polled = await pollNdrFeed().catch((error) => ({ error: error instanceof Error ? error.message : "poll failed" }));
    return json({ ok: true, nudged, polled });
  } catch (error) {
    return errorResponse("cron_tick", error);
  }
}

export const GET = run;
export const POST = run;
