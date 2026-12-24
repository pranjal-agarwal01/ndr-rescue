// Shared domain types. Kept in one small file so every module speaks the same vocabulary.

export type Lang = "en" | "hinglish" | "hi" | "ta";
export type Slot = "morning" | "afternoon" | "evening";

export type ReasonCode =
  | "CUSTOMER_NOT_REACHABLE"
  | "ADDRESS_ISSUE"
  | "FUTURE_DELIVERY_REQUESTED"
  | "CUSTOMER_REFUSED"
  | "COD_NOT_READY"
  | (string & {}); // the TMS may add codes; unknown ones get the generic opening

/** The NDR event exactly as the TMS returns it. */
export interface NdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: ReasonCode;
  courier_remark?: string;
  attempt_no?: number;
  attempted_at?: string;
  payment_mode?: string;
  cod_amount?: number;
  customer: { name: string; phone: string; preferred_language: string | null };
  address: { line1: string; landmark?: string; city?: string; pincode: string };
  items?: { sku: string; name: string; qty: number }[];
  status?: string;
}

/** What the engine needs to know about a shipment. No phone number in here on purpose. */
export interface ShipmentContext {
  awb: string;
  brand: string;
  reasonCode: ReasonCode;
  courierRemark: string;
  customerName: string;
  itemName: string;
  codAmount: number;
  paymentMode: string;
  address: { line1: string; landmark?: string; city?: string; pincode: string };
}

export type ActionType = "reattempt" | "address_update" | "prepaid" | "rto" | "opt_out";

/** A write-back the customer has asked for. Every action maps to exactly one TMS endpoint. */
export type Action =
  | { type: "reattempt"; date: string; slot: Slot }
  | { type: "address_update"; line1: string; landmark: string | null; city: string | null; pincode: string }
  | { type: "prepaid" }
  | { type: "rto"; reason: string }
  | { type: "opt_out" };

export interface BrandConfig {
  brand: string;
  tone: "friendly" | "formal";
  allowedActions: ActionType[];
  languages: Lang[];
  supportContact: string;
}

export const DEFAULT_BRAND_CONFIG: Omit<BrandConfig, "brand"> = {
  tone: "friendly",
  allowedActions: ["reattempt", "address_update", "prepaid", "rto", "opt_out"],
  languages: ["en", "hinglish", "hi", "ta"],
  supportContact: "Dellivery support, 1800-000-0000 (9 am to 9 pm)",
};
