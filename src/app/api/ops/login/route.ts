import { checkLogin, startSession } from "@/lib/auth";
import { fail, json, readJson } from "@/lib/http";

export async function POST(request: Request) {
  const body = await readJson(request);
  const user = checkLogin(String(body?.email ?? ""), String(body?.password ?? ""));
  if (!user) return fail(401, "BAD_LOGIN", "That email and password do not match.");
  await startSession(user);
  return json({ ok: true, user });
}
