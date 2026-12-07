-- Adds the "refunded" order status (run once in Supabase → SQL Editor).
alter type order_status add value if not exists 'refunded';
