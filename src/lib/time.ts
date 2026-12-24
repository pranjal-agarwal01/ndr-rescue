// Date rules for re-attempts. Everything is computed in IST because that is how the
// TMS validates dates ("today to 3 days ahead (IST), not Sunday").
import type { Slot } from "./types";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const MAX_DAYS_AHEAD = 3;
export const SLOTS: Slot[] = ["morning", "afternoon", "evening"];

// Assumption to confirm with ops: a slot can still be booked for today until this IST hour.
const LAST_BOOKING_HOUR: Record<Slot, number> = { morning: 10, afternoon: 14, evening: 18 };

/** Shift a real instant so that its UTC fields read as IST wall-clock fields. */
function istClock(now: Date): Date {
  return new Date(now.getTime() + IST_OFFSET_MS);
}

export function istToday(now: Date): string {
  return istClock(now).toISOString().slice(0, 10);
}

export function istHour(now: Date): number {
  return istClock(now).getUTCHours();
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** What the customer asked for, before we know whether it is allowed. */
export interface DayRequest {
  offset?: number | null; // 0 = today, 1 = tomorrow, 2 = day after
  weekday?: number | null; // 0..6
  date?: string | null; // explicit YYYY-MM-DD
}

export function requestedDate(req: DayRequest, now: Date): string | null {
  const today = istToday(now);
  if (req.date && /^\d{4}-\d{2}-\d{2}$/.test(req.date)) return req.date;
  if (typeof req.offset === "number") return addDays(today, req.offset);
  if (typeof req.weekday === "number") {
    // "Monday" means the next Monday that is not today.
    const ahead = (req.weekday - weekdayOf(today) + 7) % 7 || 7;
    return addDays(today, ahead);
  }
  return null;
}

export type DateProblem = "sunday" | "too_far" | "past" | "slot_passed";

export function slotOpenOn(date: string, slot: Slot, now: Date): boolean {
  if (date !== istToday(now)) return true;
  return istHour(now) < LAST_BOOKING_HOUR[slot];
}

/** Why a date/slot cannot be booked, or null when it can. */
export function dateProblem(date: string, slot: Slot | null, now: Date): DateProblem | null {
  const ahead = daysBetween(istToday(now), date);
  if (ahead < 0) return "past";
  if (ahead > MAX_DAYS_AHEAD) return "too_far";
  if (weekdayOf(date) === 0) return "sunday";
  if (slot && !slotOpenOn(date, slot, now)) return "slot_passed";
  return null;
}

/** All dates the TMS would accept right now (ignoring slots). */
export function bookableDates(now: Date): string[] {
  const today = istToday(now);
  const out: string[] = [];
  for (let i = 0; i <= MAX_DAYS_AHEAD; i++) {
    const d = addDays(today, i);
    if (weekdayOf(d) !== 0) out.push(d);
  }
  return out;
}

/**
 * The closest bookable date to what the customer wanted, keeping their slot when possible.
 * Used to offer an alternative instead of a flat "no".
 */
export function nearestBookable(wanted: string, slot: Slot | null, now: Date): { date: string; slot: Slot } | null {
  const options: { date: string; slot: Slot }[] = [];
  for (const date of bookableDates(now)) {
    const slots = slot ? [slot, ...SLOTS.filter((s) => s !== slot)] : SLOTS;
    const open = slots.find((s) => slotOpenOn(date, s, now));
    if (open) options.push({ date, slot: open });
  }
  if (options.length === 0) return null;
  // Prefer the nearest date; on a tie prefer the later one (a Sunday request moves to Monday).
  options.sort((a, b) => {
    const da = Math.abs(daysBetween(wanted, a.date));
    const db = Math.abs(daysBetween(wanted, b.date));
    return da - db || daysBetween(a.date, b.date);
  });
  return options[0];
}

/** Map a clock hour (0..23) to a delivery slot. */
export function slotForHour(hour: number): Slot {
  if (hour < 12) return "morning";
  if (hour < 16) return "afternoon";
  return "evening";
}
