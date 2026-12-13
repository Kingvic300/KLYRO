-- A deposit from a Klyro wallet with no memo (tx ebe03ab5…, 5 XLM) was closed by hand meaning to send it
-- back, but closing sends nothing. Reopened, so the worker sends it back to the wallet it came from.
update stellar_deposits set status = 'unmatched', updated_at = now()
 where op_id = '283311247029014529:0' and status = 'resolved' and forward_tx is null and from_address like 'C%';
