-- Widen the rule from 002: test conversations started from the console ("demo") count
-- too, so the poller never opens a second conversation for the same parcel. Eval runs
-- stay exempt: each call to the eval hook is a fresh test.
create unique index if not exists conversations_one_pilot_idx
  on ndr.conversations (shipment_id)
  where source <> 'eval';
