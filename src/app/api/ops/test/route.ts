// Creates a fresh NDR in the TMS sandbox and starts its conversation, so anyone
// reviewing the pilot can play the customer in the web chat.
import { currentUser } from "@/lib/auth";
import { errorResponse, fail, json, readJson } from "@/lib/http";
import { startConversation, tmsFor } from "@/lib/service";
import { getPilotConversation, primaryTenant } from "@/lib/store";

export const maxDuration = 60;
const REASONS = ["CUSTOMER_NOT_REACHABLE", "ADDRESS_ISSUE", "FUTURE_DELIVERY_REQUESTED", "CUSTOMER_REFUSED", "COD_NOT_READY"];

export async function POST(request: Request) {
  if (!(await currentUser())) return fail(401, "UNAUTHORIZED", "Sign in to the ops console.");
  const body = await readJson(request);
  const reason = REASONS.includes(String(body?.reason_code)) ? String(body?.reason_code) : REASONS[0];
  const language = ["en", "hi", "ta"].includes(String(body?.language)) ? String(body?.language) : "en";
  const name = String(body?.customer_name ?? "").trim().slice(0, 40) || "Asha Verma";
  try {
    const tenant = await primaryTenant();
    const ndr = await tmsFor(tenant).createSandboxNdr({ reason_code: reason, language, customer_name: name });
    const started = await startConversation(tenant, ndr, "demo");
    // The TMS also announces the new NDR by webhook. If that got there first, the conversation
    // already exists (a shipment has only one), so hand back that one.
    const conversation = started?.conversation ?? (await getPilotConversation(tenant.id, ndr.awb));
    if (!conversation) return fail(500, "INTERNAL", "Could not start the conversation.");
    return json({ conversation_id: conversation.id, chat_token: conversation.chat_token, awb: ndr.awb });
  } catch (error) {
    return errorResponse("ops_test", error);
  }
}
