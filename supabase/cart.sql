-- Multi-case orders: every case is its own order row, grouped by cart_id.
-- Run once in Supabase → SQL Editor (safe to run again).
alter table orders add column if not exists cart_id uuid;
alter table orders add column if not exists cart_position int;
alter table orders add column if not exists cart_size int;
create index if not exists orders_cart_id_idx on orders(cart_id);
