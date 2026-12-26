// Reconciliation: for a random sample of shipments, compare our outbox with the TMS timeline.
// Every accepted write should appear in the TMS exactly once, and the TMS should still show
// the last one. Usage: npm run audit -- 60
import { sql } from "../src/lib/db";
import { tmsFor } from "../src/lib/service";
import { primaryTenant } from "../src/lib/store";
import { reflects } from "../src/lib/writeback";
import type { Action } from "../src/lib/types";

const EVENT: Record<string, string> = { reattempt: "REATTEMPT_SCHEDULED", address_update: "ADDRESS_UPDATED", prepaid: "PAYMENT_LINK_SENT", rto: "RTO_CONFIRMED", opt_out: "CUSTOMER_OPTED_OUT" };
(async () => {
  const tenant = await primaryTenant();
  const tms = tmsFor(tenant);
  const awbs = await sql()<{ awb: string }[]>`
    (select awb from (select distinct awb from tms_writes where tenant_id = ${tenant.id} and status = 'succeeded') d order by random() limit ${Number(process.argv[2] ?? 60)})
    union
    (select awb from tms_writes where tenant_id = ${tenant.id} and status = 'succeeded' group by awb, action having count(*) > 1)`;
  let ok = 0; const bad: string[] = [];
  for (const { awb } of awbs) {
    const writes = await sql()<{ action: string; payload: Action }[]>`select action, payload from tms_writes where tenant_id = ${tenant.id} and awb = ${awb} and status = 'succeeded' order by updated_at, id`;
    const ship = await tms.getShipment(awb);
    const problems: string[] = [];
    for (const [action, event] of Object.entries(EVENT)) {
      const ours = writes.filter((w) => w.action === action).length;
      const theirs = (ship.timeline ?? []).filter((t) => t.event === event).length;
      if (ours !== theirs) problems.push(`${event}: outbox ${ours}, TMS ${theirs}`);
    }
    for (const action of Object.keys(EVENT)) {
      const last = writes.filter((w) => w.action === action).at(-1);
      if (last && !reflects(last.payload, ship)) problems.push(`TMS does not show the last ${action}`);
    }
    if (problems.length) bad.push(`${awb}: ${problems.join("; ")}`); else ok++;
  }
  console.log(`audited ${awbs.length} shipments: ${ok} match, ${bad.length} differ`);
  for (const b of bad) console.log("  " + b);
  await sql().end();
})();
