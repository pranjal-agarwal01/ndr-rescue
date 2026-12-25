// One conversation for the ops console: read it (GET) or act on it (POST).
import { currentUser } from "@/lib/auth";
import { errorResponse, fail, json, readJson } from "@/lib/http";
import { conversationDetail } from "@/lib/opsQueries";
import { opsAction, opsClose, opsMessage, placeCall, release, takeover, tmsFor } from "@/lib/service";
import { getConversation, getTenant } from "@/lib/store";
import { dateProblem } from "@/lib/time";
import type { Action, Slot } from "@/lib/types";

export const maxDuration = 60;
type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  if (!(await currentUser())) return fail(401, "UNAUTHORIZED", "Sign in to the ops console.");
  const { id } = await params;
  try {
    const conv = await getConversation(id);
    if (!conv) return fail(404, "NOT_FOUND", "No such conversation.");
    // ?tms=1 also fetches the shipment live from the TMS, to compare with our timeline.
    if (new URL(request.url).searchParams.get("tms")) {
      const tenant = await getTenant(conv.tenant_id);
      return json({ tms: tenant ? await tmsFor(tenant).getShipment(conv.awb) : null });
    }
    return json(await conversationDetail(id));
  } catch (error) {
    return errorResponse("ops_detail", error);
  }
}

function parseAction(body: Record<string, unknown>): Action | string {
  const a = (body.action ?? {}) as Record<string, unknown>;
  switch (a.type) {
    case "reattempt": {
      const date = String(a.date ?? "");
      const slot = String(a.slot ?? "") as Slot;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !["morning", "afternoon", "evening"].includes(slot)) return "Pick a date and a slot.";
      const problem = dateProblem(date, slot, new Date());
      if (problem) return `That date cannot be booked (${problem.replace("_", " ")}). Re-attempts are today to 3 days ahead, not Sunday.`;
      return { type: "reattempt", date, slot };
    }
    case "address_update": {
      const line1 = String(a.line1 ?? "").trim();
      const pincode = String(a.pincode ?? "").trim();
      if (!line1 || !/^\d{6}$/.test(pincode)) return "Address needs a first line and a 6-digit pincode.";
      return { type: "address_update", line1, pincode, landmark: String(a.landmark ?? "").trim() || null, city: String(a.city ?? "").trim() || null };
    }
    case "prepaid": return { type: "prepaid" };
    case "rto": return { type: "rto", reason: String(a.reason ?? "").trim() || "Confirmed by ops desk" };
    case "opt_out": return { type: "opt_out" };
    default: return "Unknown action.";
  }
}

export async function POST(request: Request, { params }: Params) {
  const user = await currentUser();
  if (!user) return fail(401, "UNAUTHORIZED", "Sign in to the ops console.");
  const { id } = await params;
  const body = await readJson(request);
  if (!body) return fail(400, "BAD_REQUEST", "Body must be JSON.");
  if (!(await getConversation(id))) return fail(404, "NOT_FOUND", "No such conversation.");

  try {
    switch (body.op) {
      case "takeover": return (await takeover(id, user.name)) ? json({ ok: true }) : fail(409, "BUSY", "Conversation is busy, try again.");
      case "release": return (await release(id, user.name)) ? json({ ok: true }) : fail(409, "BUSY", "Conversation is busy, try again.");
      case "call": return (await placeCall(id, user.name)) ? json({ ok: true }) : fail(409, "NOT_CALLED", "This customer cannot be called right now.");
      case "close": return (await opsClose(id, user.name, String(body.note ?? "").slice(0, 300))) ? json({ ok: true }) : fail(409, "BUSY", "Conversation is busy, try again.");
      case "message": {
        const text = String(body.text ?? "").trim();
        if (!text) return fail(400, "BAD_REQUEST", "Message is empty.");
        const result = await opsMessage(id, user.name, text.slice(0, 2000));
        return result.ok ? json({ ok: true }) : fail(422, "NOT_SENT", result.error);
      }
      case "action": {
        const action = parseAction(body);
        if (typeof action === "string") return fail(422, "BAD_ACTION", action);
        const result = await opsAction(id, user.name, action);
        return result.ok ? json({ ok: true }) : fail(422, "TMS_REFUSED", result.error ?? "The TMS refused this change.");
      }
      default: return fail(400, "BAD_REQUEST", "Unknown operation.");
    }
  } catch (error) {
    return errorResponse("ops_action", error);
  }
}
