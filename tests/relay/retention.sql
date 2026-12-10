-- Operator inspection only. There are no age-based purge candidates.
begin read only;
select state,count(*) as retained,0 as eligible_for_cleanup from private.relay_outbox group by state;
select count(*) as retained_receipts from private.relay_receipts;
select id,ticket_id,state,job_id,created_at from private.relay_outbox order by created_at,id limit 100;
rollback;
