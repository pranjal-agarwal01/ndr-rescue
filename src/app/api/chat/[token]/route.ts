// The customer channel: a WhatsApp-style web chat. The token in the URL is the
// customer's private link to one conversation.
import { errorResponse, fail, json, readJson } from "@/lib/http";
import { firstName } from "@/lib/pii";
import { customerMessage } from "@/lib/service";
import { getConversationByToken, getShipment, listMessages } from "@/lib/store";

export const maxDuration = 120;

function view(messages: Awaited<ReturnType<typeof listMessages>>) {
  return messages.map((m) => ({ id: String(m.id), from: m.sender === "customer" ? "me" : m.sender === "ops" ? "team" : m.sender === "system" ? "system" : "agent", text: m.text, at: m.created_at }));
}

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const conv = await getConversationByToken(token);
  if (!conv) return fail(404, "NOT_FOUND", "This chat link is not valid.");
  const after = new URL(request.url).searchParams.get("after") ?? "0";
  const [messages, shipment] = await Promise.all([listMessages(conv.id, /^\d+$/.test(after) ? after : "0"), getShipment(conv.shipment_id)]);
  return json({
    brand: shipment?.brand ?? "",
    name: firstName(shipment?.customer_name),
    language: conv.language,
    closed: conv.status === "opted_out",
    human: conv.mode === "human",
    ringing: conv.state.call === "ringing",
    messages: view(messages),
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const conv = await getConversationByToken(token);
  if (!conv) return fail(404, "NOT_FOUND", "This chat link is not valid.");
  const body = await readJson(request);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return fail(400, "BAD_REQUEST", "Message is empty.");
  const channel = body?.channel === "voice" ? "voice" : "chat";
  try {
    const result = await customerMessage(conv.id, text.slice(0, 2000), channel);
    if (!result) return fail(409, "BUSY", "Still working on your last message. Please try again.");
    return json({ ok: true, replies: result.replies });
  } catch (error) {
    return errorResponse("chat_message", error);
  }
}
