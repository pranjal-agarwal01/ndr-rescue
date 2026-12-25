// All environment access in one place.
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  get databaseUrl() { return required("DATABASE_URL"); },
  get tmsBaseUrl() { return process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"; },
  get tmsApiKey() { return required("TMS_API_KEY"); },
  get appSecret() { return required("APP_SECRET"); },
  get cronSecret() { return required("CRON_SECRET"); },
  get evalHooksEnabled() { return process.env.EVAL_HOOKS_ENABLED === "true"; },
  get reminderAfterMinutes() { return Number(process.env.REMINDER_AFTER_MINUTES ?? 30); },
  get handoffAfterMinutes() { return Number(process.env.HANDOFF_AFTER_MINUTES ?? 60); },
  /** Bonus: place a (simulated) voice call when the reminder goes unanswered. */
  get voiceCallsEnabled() { return process.env.VOICE_CALLS_ENABLED !== "false"; },
  get usdInr() { return Number(process.env.USD_INR ?? 88); },
  /** Assumed WhatsApp fee for one business-initiated template message (opening, reminder). */
  get whatsappInrPerTemplate() { return Number(process.env.WHATSAPP_INR_PER_TEMPLATE ?? 0.12); },
  get opsUsers() {
    return (process.env.OPS_USERS ?? "").split(",").filter(Boolean).map((entry) => {
      const [email, password, name, role] = entry.split(":");
      return { email, password, name: name ?? email, role: role ?? "agent" };
    });
  },
};
