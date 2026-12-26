// Contest test hook: POST /api/eval/conversations/{id}/messages {"text"}
// Delivers one customer message and returns the agent's replies once it has finished
// acting on it, including any TMS write-back.
import { config } from "@/lib/config";
import { errorResponse, fail, json, readJson } from "@/lib/http";
import { customerMessage } from "@/lib/service";
import { getConversation } from "@/lib/store";

export const maxDuration = 300; // see the note in ../../route.ts: waits out the TMS rate limit

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!config.evalHooksEnabled) return fail(404, "DISABLED", "Eval hooks are disabled on this deployment.");
  const { id } = await params;
  const body = await readJson(request);
  const text = typeof body?.text === "string" ? body.text : "";
  if (!text.trim()) return fail(400, "BAD_REQUEST", 'Body must be JSON with a non-empty "text".');
  if (!(await getConversation(id))) return fail(404, "NOT_FOUND", "No such conversation.");

  try {
    const result = await customerMessage(id, text.slice(0, 2000), "eval");
    if (!result) return fail(409, "BUSY", "This conversation is still processing an earlier message. Please retry.");
    return json({ messages: result.replies.map((t) => ({ text: t })) });
  } catch (error) {
    return errorResponse("eval_message", error);
  }
}
