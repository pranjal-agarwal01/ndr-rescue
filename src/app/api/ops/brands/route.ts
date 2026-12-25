import { currentUser } from "@/lib/auth";
import { errorResponse, fail, json, readJson } from "@/lib/http";
import { listBrands, saveBrand } from "@/lib/opsQueries";

const ACTIONS = ["reattempt", "address_update", "prepaid", "rto"];
const LANGS = ["en", "hinglish", "hi", "ta"];

export async function GET() {
  if (!(await currentUser())) return fail(401, "UNAUTHORIZED", "Sign in to the ops console.");
  try {
    return json({ brands: await listBrands() });
  } catch (error) {
    return errorResponse("brands_list", error);
  }
}

export async function PUT(request: Request) {
  const user = await currentUser();
  if (!user) return fail(401, "UNAUTHORIZED", "Sign in to the ops console.");
  if (user.role !== "lead") return fail(403, "FORBIDDEN", "Only a desk lead can change brand settings.");
  const b = await readJson(request);
  const brand = String(b?.brand ?? "").trim();
  const tone = b?.tone === "formal" ? "formal" : "friendly";
  // Opt-out is a legal requirement, so it can never be switched off for a brand.
  const allowed = [...(Array.isArray(b?.allowed_actions) ? b.allowed_actions.map(String).filter((a) => ACTIONS.includes(a)) : ACTIONS), "opt_out"];
  const languages = Array.isArray(b?.languages) ? b.languages.map(String).filter((l) => LANGS.includes(l)) : LANGS;
  if (!brand) return fail(400, "BAD_REQUEST", "Brand is required.");
  if (!languages.includes("en")) languages.unshift("en"); // English is the fallback language
  try {
    await saveBrand({ brand, tone, allowed_actions: allowed, languages, support_contact: String(b?.support_contact ?? "").trim().slice(0, 120) || "Dellivery support, 1800-000-0000 (9 am to 9 pm)" });
    return json({ ok: true });
  } catch (error) {
    return errorResponse("brands_save", error);
  }
}
