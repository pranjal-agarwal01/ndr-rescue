import { describe, expect, it } from "vitest";
import { addDays, bookableDates, dateProblem, istToday, nearestBookable, requestedDate, slotForHour, weekdayOf } from "@/lib/time";

// Thursday 24 Dec 2026, 10:00 IST
const thursday = new Date("2026-12-24T04:30:00Z");

describe("IST dates", () => {
  it("uses the Indian calendar day, not UTC", () => {
    // 19:00 UTC on the 24th is already 00:30 on the 25th in India.
    expect(istToday(new Date("2026-12-24T19:00:00Z"))).toBe("2026-12-25");
  });

  it("resolves relative days, weekdays and explicit dates", () => {
    expect(requestedDate({ offset: 1 }, thursday)).toBe("2026-12-25");
    expect(requestedDate({ weekday: 1 }, thursday)).toBe("2026-12-28"); // next Monday
    expect(requestedDate({ weekday: 4 }, thursday)).toBe("2026-12-31"); // "Thursday" said on a Thursday = next week
    expect(requestedDate({ date: "2026-12-26" }, thursday)).toBe("2026-12-26");
  });
});

describe("re-attempt rules: today to 3 days ahead, never Sunday", () => {
  it("accepts a normal day", () => {
    expect(dateProblem("2026-12-25", "evening", thursday)).toBeNull();
  });
  it("rejects Sunday, the past and anything beyond 3 days", () => {
    expect(weekdayOf("2026-12-27")).toBe(0);
    expect(dateProblem("2026-12-27", "morning", thursday)).toBe("sunday");
    expect(dateProblem("2026-12-23", "morning", thursday)).toBe("past");
    expect(dateProblem("2026-12-28", "morning", thursday)).toBe("too_far");
  });
  it("rejects a slot that has already passed today", () => {
    const evening = new Date("2026-12-24T13:30:00Z"); // 19:00 IST
    expect(dateProblem("2026-12-24", "evening", evening)).toBe("slot_passed");
    expect(dateProblem("2026-12-24", "evening", thursday)).toBeNull();
  });
  it("lists only bookable dates", () => {
    expect(bookableDates(thursday)).toEqual(["2026-12-24", "2026-12-25", "2026-12-26"]); // the 27th is a Sunday
  });
  it("offers the nearest valid day and keeps the slot", () => {
    // Asked for Sunday the 27th; Monday is outside the window, so Saturday it is.
    expect(nearestBookable("2026-12-27", "evening", thursday)).toEqual({ date: "2026-12-26", slot: "evening" });
    // From Friday, a Sunday request moves forward to Monday.
    const friday = new Date("2026-12-25T04:30:00Z");
    expect(nearestBookable("2026-12-27", "morning", friday)).toEqual({ date: "2026-12-28", slot: "morning" });
    expect(nearestBookable(addDays("2026-12-24", 9), "morning", thursday)?.date).toBe("2026-12-26");
  });
  it("maps clock hours to slots", () => {
    expect([9, 13, 18].map(slotForHour)).toEqual(["morning", "afternoon", "evening"]);
  });
});
