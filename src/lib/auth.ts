// Ops console sign-in: a signed, httpOnly cookie. Users come from the OPS_USERS env
// variable; this is a pilot, so there is no user database yet.
import { cookies } from "next/headers";
import { config } from "./config";
import { safeEqual, sign, verify } from "./crypto";

export interface OpsUser { email: string; name: string; role: string }
const COOKIE = "ndr_ops";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function checkLogin(email: string, password: string): OpsUser | null {
  const user = config.opsUsers.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
  if (!user || !safeEqual(user.password, password)) return null;
  return { email: user.email, name: user.name, role: user.role };
}

export async function startSession(user: OpsUser): Promise<void> {
  (await cookies()).set(COOKIE, sign({ ...user, exp: Date.now() + WEEK_MS }), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: WEEK_MS / 1000,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

export async function currentUser(): Promise<OpsUser | null> {
  const payload = verify<OpsUser>((await cookies()).get(COOKIE)?.value);
  return payload ? { email: payload.email, name: payload.name, role: payload.role } : null;
}
