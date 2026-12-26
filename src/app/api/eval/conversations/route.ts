// Contest test hook: POST /api/eval/conversations {"awb", "tms_api_key"}
// Starts the conversation for that shipment's NDR, reading it from the TMS sandbox
// with the given key. Returns {"conversation_id", "messages": [{"text"}]}.
import { config } from "@/lib/config";
import { errorResponse, fail, json, readJson } from "@/lib/http";
import { startConversation, tmsFor } from "@/lib/service";
import { forgetUnusedTenant, upsertTenant, type Tenant } from "@/lib/store";
import { TmsError } from "@/lib/tms/client";

// Under a burst, calls queue behind the TMS rate limit (30 a minute per key). Waiting is
// better than failing, so the hook may run for as long as the platform allows.
export const maxDuration = 300;

export async function POST(request: Request) {
  if (!config.evalHooksEnabled) return fail(404, "DISABLED", "Eval hooks are disabled on this deployment.");
  const body = await readJson(request);
  const awb = typeof body?.awb === "string" ? body.awb.trim() : "";
  const key = typeof body?.tms_api_key === "string" ? body.tms_api_key.trim() : "";
  if (!awb || !key) return fail(400, "BAD_REQUEST", 'Body must be JSON with "awb" and "tms_api_key".');

  let tenant: Tenant | null = null;
  try {
    tenant = await upsertTenant(key, "Eval tenant", "eval");
    const ndr = await tmsFor(tenant).getNdr(awb);
    if (!ndr) return fail(404, "NOT_FOUND", `No NDR found for AWB ${awb}.`);
    const started = await startConversation(tenant, ndr, "eval");
    if (!started) return fail(500, "INTERNAL", "Could not start the conversation.");
    return json({ conversation_id: started.conversation.id, messages: started.messages.map((text) => ({ text })) });
  } catch (error) {
    // A key the TMS does not know must not pile up as a tenant row.
    if (tenant && error instanceof TmsError && error.status === 401) await forgetUnusedTenant(tenant.id).catch(() => {});
    return errorResponse("eval_start", error);
  }
}
