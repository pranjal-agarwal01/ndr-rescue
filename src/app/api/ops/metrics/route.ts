import { currentUser } from "@/lib/auth";
import { errorResponse, fail, json } from "@/lib/http";
import { metrics } from "@/lib/opsQueries";

export async function GET(request: Request) {
  if (!(await currentUser())) return fail(401, "UNAUTHORIZED", "Sign in to the ops console.");
  try {
    return json(await metrics(new URL(request.url).searchParams.get("scope") ?? "pilot"));
  } catch (error) {
    return errorResponse("ops_metrics", error);
  }
}
