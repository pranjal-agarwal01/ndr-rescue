// Plain-language names for codes, shared by the console screens.
export const REASONS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: "Not reachable",
  ADDRESS_ISSUE: "Address problem",
  FUTURE_DELIVERY_REQUESTED: "Asked to come later",
  CUSTOMER_REFUSED: "Refused",
  COD_NOT_READY: "Cash not ready",
};
export const STATUSES: Record<string, string> = {
  active: "Agent talking",
  needs_human: "Needs a person",
  resolved: "Resolved",
  closed: "Closed",
  opted_out: "Opted out",
};
export const LANGUAGES: Record<string, string> = { en: "English", hinglish: "Hinglish", hi: "Hindi", ta: "Tamil" };
export const OUTCOMES: Record<string, string> = {
  reattempt: "Re-attempt booked",
  address_update: "Address updated",
  prepaid: "Switched to prepaid",
  rto: "Return confirmed",
  opt_out: "Opted out",
  closed_abuse: "Closed after abuse",
  no_reply: "No reply",
  handoff: "Handed to desk",
  closed_by_ops: "Closed by desk",
};
export const HANDOFF_REASONS: Record<string, string> = {
  no_reply: "No reply after one reminder",
  not_understood: "Agent could not understand the customer",
  customer_asked_for_human: "Customer asked for a person",
  pincode_not_resolved: "Pincode could not be fixed",
  ops_takeover: "Taken over by the desk",
  no_bookable_slot: "No delivery slot available",
};
export const EVENTS: Record<string, string> = {
  ndr_received: "Delivery failed (NDR received)",
  conversation_started: "Agent sent the first message",
  understood: "Agent read the customer's message",
  confirm_requested: "Agent asked the customer to confirm",
  pincode_rejected: "Pincode rejected",
  date_adjusted: "Date not available, offered another",
  tms_write: "Write-back to TMS",
  resolved: "Resolved",
  handoff: "Handed to the ops desk",
  reminder_sent: "Reminder sent",
  voice_call_placed: "Voice call placed",
  closed_abuse: "Closed politely after abuse",
  opted_out: "Customer opted out",
  promise_declined: "Declined a refund or discount request",
  redirected: "Steered back to the delivery",
  reopened: "Customer came back, conversation reopened",
  human_takeover: "Desk took over",
  handed_back_to_agent: "Desk handed back to the agent",
  ops_message: "Desk sent a message",
  closed_by_ops: "Desk closed the conversation",
  customer_message_for_human: "Customer wrote to the desk",
};
export const outcomeLabel = (o: string | null) => (o ? o.split("+").map((p) => OUTCOMES[p] ?? p).join(" and ") : "");
