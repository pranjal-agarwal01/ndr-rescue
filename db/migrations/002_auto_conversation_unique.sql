-- A shipment gets at most one automatically started conversation, even if the poller
-- and the webhook see the same NDR at the same moment. Eval and demo runs may start more.
create unique index conversations_one_auto_idx
  on ndr.conversations (shipment_id)
  where source in ('poll', 'webhook');
