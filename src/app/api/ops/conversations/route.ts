import { currentUser } from "@/lib/auth";
import { errorResponse, fail, json } from "@/lib/http";
import { listConversations } from "@/lib/opsQueries";

export async function GET(request: Request) {
  if (!(await currentUser())) return fail(401, "UNAUTHORIZED", "Sign in to the ops console.");
  const p = new URL(request.url).searchParams;
  try {
    return json(await listConversations({
      scope: p.get("scope") ?? "pilot", status: p.get("status") ?? "", reason: p.get("reason") ?? "",
      language: p.get("language") ?? "", brand: p.get("brand") ?? "", q: (p.get("q") ?? "").trim().slice(0, 60),
      page: Number(p.get("page") ?? 1) || 1,
    }));
  } catch (error) {
    return errorResponse("ops_list", error);
  }
}
