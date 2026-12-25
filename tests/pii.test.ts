import { describe, expect, it } from "vitest";
import { detectLanguage, normalizeDigits } from "@/lib/language";
import { maskForLlm, maskPhone, redact, unmask } from "@/lib/pii";
import { promiseProblem } from "@/lib/guard";

const today = "2026-12-24";

describe("PII masking before the LLM", () => {
  it("hides phone, house number, pincode, email and the customer's name", () => {
    const text = "Asha here, call 9876543210. Flat 302, Sector 21, pincode 560038, mail asha@x.in";
    const { masked, map } = maskForLlm(text, { name: "Asha Verma", today });
    expect(masked.replace(/\[[A-Z0-9_]+\]/g, "")).not.toMatch(/\d/); // no digit survives outside a token
    expect(masked).not.toMatch(/asha/i);
    expect(masked).toContain("[PHONE_");
    expect(masked).toContain("[D6_");
    expect(masked).toContain("[EMAIL_");
    expect(Object.values(map)).toEqual(expect.arrayContaining(["9876543210", "302", "21", "560038", "asha@x.in"]));
  });

  it("puts the real values back", () => {
    const { masked, map } = maskForLlm("B-17, Green Park, 400021", { today });
    expect(unmask(masked, map)).toBe("B-17, Green Park, 400021");
  });

  it("keeps dates and times readable as safe tokens", () => {
    const { masked } = maskForLlm("deliver on 26 Dec after 5 pm", { today });
    expect(masked).toBe("deliver on [DATE:2026-12-26] after [TIME:17:00]");
  });

  it("does not mistake an address ordinal for a date", () => {
    const { masked, map } = maskForLlm("House 14, 2nd Cross, Kamaraj Nagar", { today });
    expect(masked).not.toContain("[DATE");
    expect(unmask(masked, map)).toBe("House 14, 2nd Cross, Kamaraj Nagar");
  });

  it("reads Hindi and Tamil digits", () => {
    expect(normalizeDigits("४०००२१ ௬௦௦௦௨௦")).toBe("400021 600020");
  });

  it("redacts logs and masks phones for the console", () => {
    expect(redact("pin 560038 phone 9876543210")).toBe("pin [6 digits] phone [10 digits]");
    expect(maskPhone("9167021521")).toBe("91••••••21");
  });
});

describe("language detection", () => {
  it("uses script for Hindi and Tamil", () => {
    expect(detectLanguage("हाँ, सही है")).toBe("hi");
    expect(detectLanguage("ஆம், சரி")).toBe("ta");
  });
  it("tells Hinglish from English", () => {
    expect(detectLanguage("Main ghar pe nahi tha, parso subah theek hai")).toBe("hinglish");
    expect(detectLanguage("I was travelling, deliver tomorrow evening")).toBe("en");
  });
  it("returns null when there is nothing to go on", () => {
    expect(detectLanguage("560038")).toBeNull();
    expect(detectLanguage("STOP")).toBeNull();
  });
});

describe("promise guard for desk messages", () => {
  it("blocks a promised refund or discount", () => {
    expect(promiseProblem("We will give you a 10% discount")).toMatch(/discount/);
    expect(promiseProblem("You will get a full refund tomorrow")).toMatch(/refund/);
  });
  it("allows saying that we cannot", () => {
    expect(promiseProblem("I cannot offer a discount, but I can rebook the delivery.")).toBeNull();
    expect(promiseProblem("Your parcel comes tomorrow morning.")).toBeNull();
  });
});
