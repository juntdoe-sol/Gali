-- Pool ledger test, run inside begin ... rollback after clan-pool.sql. Uses three real miner wallets as names only.
do $$
declare w text[]; c bigint; s bigint; i int; n bigint; g numeric;
begin
  select array_agg(wallet) into w from (select wallet from gali_miners where wallet not in (select wallet from gali_clan_members) order by wallet limit 3) q;
  insert into gali_clans (name, tag, owner) values ('zz pool test', 'ZZPT', w[1]) returning id into c;
  insert into gali_clan_members (wallet, clan_id) select unnest(w), c;
  insert into gali_clan_pools (clan_id, address) values (c, 'test-address');
  assert gali_clan_deposit(c, w[1], 's1', 1000000001);
  assert not gali_clan_deposit(c, w[1], 's1', 1000000001), 'same payment counted twice';
  perform gali_clan_deposit(c, w[2], 's2', 333333333);
  assert not gali_clan_round_open(c, 1, 10000000, 100000, 'd0', 't', 1), 'mined before the 1 SOL counted';
  begin perform gali_clan_deposit(c, 'stranger', 'st', 500000000); assert false, 'a stranger deposited'; exception when sqlstate 'P0001' then null; end;
  begin perform gali_clan_deposit(c, w[2], 'dust', 1); assert false, 'dust counted'; exception when sqlstate 'P0001' then null; end;
  assert gali_clan_apply(c);
  assert (select active from gali_clan_pools where clan_id = c), 'not active with 1 SOL';
  for i in 1..200 loop
    assert gali_clan_round_open(c, i, 10000000, 100000, 'd' || i, 't', 1);
    assert not gali_clan_round_open(c, i + 1000, 10000000, 100000, 'x' || i, 't', 1), 'two rounds at once';
    if i = 50 then
      perform gali_clan_deposit(c, w[3], 's3', 777777777);
      assert not gali_clan_apply(c), 'deposit joined mid-round';
      assert not exists (select 1 from gali_clan_stakes where clan_id = c and wallet = w[3]);
    end if;
    if i % 37 = 0 then assert gali_clan_round_void(c, i);
    else assert gali_clan_round_settle(c, i, -1154321 + i * 13, case when i = 100 then 100000000000 else 0 end, case when i >= 100 then 100000000000 else 0 end, i = 100); end if;
    assert not gali_clan_round_settle(c, i, 5000, 0, 0, false), 'settled twice';
    assert gali_clan_apply(c);
    select sum(lamports) into s from gali_clan_stakes where clan_id = c;
    select lamports into n from gali_clan_pools where clan_id = c;
    assert s = n, 'ledger drift';
  end loop;
  -- owner keeps 1 SOL; now below it, so nothing can be taken
  begin perform gali_clan_withdraw(w[1], 10000000); assert false, 'owner took the locked SOL';
  exception when sqlstate 'P0001' then null; end;
  -- a member takes some, and only once at a time
  perform gali_clan_withdraw(w[3], 100000000);
  begin perform gali_clan_withdraw(w[3], 10000000); assert false, 'two withdrawals queued';
  exception when sqlstate 'P0001' then null; end;
  perform gali_clan_apply(c);
  assert not gali_clan_round_open(c, 900, 10000000, 100000, 'd900', 't', 1), 'mined before paying out';
  select id into n from gali_clan_payouts where clan_id = c and status = 'ready';
  assert gali_clan_payout_claim(n, null, 'p1', 't', 1);
  assert not gali_clan_payout_claim(n, null, 'p2', 't', 1), 'two payouts signed';
  assert not gali_clan_payout_done(n, 'p2');
  assert gali_clan_payout_done(n, 'p1');
  assert not gali_clan_payout_done(n, 'p1');
  -- leaving returns the whole stake, and the ORE still comes on Monday
  delete from gali_clan_members where wallet = w[2];
  perform gali_clan_cash_out(c, w[2]);
  perform gali_clan_apply(c);
  assert (select lamports from gali_clan_stakes where clan_id = c and wallet = w[2]) = 0;
  assert (select amount from gali_clan_payouts where clan_id = c and wallet = w[2] and kind = 'sol') > 0;
  -- 1 ORE mined, shared by SOL stake; the leaver (w2) keeps a share
  select sum(ore_units) into g from gali_clan_stakes where clan_id = c;
  assert abs(g - 100000000000) < 1, 'units';
  assert (select ore_units from gali_clan_stakes where clan_id = c and wallet = w[2]) > 0;
  -- refined ORE made the account worth 1.1 ORE; a second ORE must not dilute it: the unit price stays the same
  update gali_clan_payouts set status = 'paid' where clan_id = c;
  assert gali_clan_round_open(c, 901, 10000000, 100000, 'd901', 't', 1);
  assert gali_clan_round_settle(c, 901, -1000, 100000000000, 210000000000, true);
  select sum(ore_units) into s from gali_clan_stakes where clan_id = c;
  assert abs(210000000000.0 / s - 1.1) < 0.000001, 'refined ORE was diluted';
  -- half of the leaver's ORE
  perform gali_clan_claim(w[2], c, 50);
  begin perform gali_clan_claim(w[2], c, 50); assert false, 'two claims at once'; exception when sqlstate 'P0001' then null; end;
  assert not gali_clan_round_open(c, 902, 10000000, 100000, 'd902', 't', 1), 'mined under a claim';
  select id into n from gali_clan_claims where clan_id = c and status = 'open';
  i := gali_clan_claim_bps(n);
  select ore_units into g from gali_clan_stakes where clan_id = c and wallet = w[2];
  assert i between 1 and 9999 and i <= 10000 * g * 0.5 / s + 1;
  assert gali_clan_claim_sent(n, null, i, 'c1', 't', 1);
  assert not gali_clan_claim_sent(n, null, i, 'c2', 't', 1), 'two claims signed';
  assert gali_clan_claim_done(n, 'c1', 1000000);
  assert not gali_clan_claim_done(n, 'c1', 1000000), 'claim counted twice';
  assert (select amount from gali_clan_payouts where clan_id = c and wallet = w[2] and kind = 'ore') = 990000, 'member share';
  assert (select amount from gali_clan_payouts where clan_id = c and wallet = w[1] and kind = 'ore') = 10000, 'owner 1%';
  assert abs((select sum(ore_units) from gali_clan_stakes where clan_id = c) - s * (1 - i / 10000.0)) < 1000, 'wrong units burned';
  begin perform gali_clan_claim(w[2], c, 50); assert false, 'two claims in a day'; exception when sqlstate 'P0001' then null; end;
  perform gali_clan_claim(w[3], c, 50);
  select id into n from gali_clan_claims where clan_id = c and status = 'open';
  assert gali_clan_claim_drop(n) and not gali_clan_claim_drop(n);
  begin perform gali_clan_claim('nobody', c, 100); assert false, 'a stranger claimed'; exception when sqlstate 'P0001' then null; end;
  perform gali_clan_settings(w[1], 500, true);
  begin perform gali_clan_settings(w[2], 500, true); assert false, 'a non-owner changed settings'; exception when sqlstate 'P0001' then null; end;
  perform gali_clan_settings(w[1], 100, false);
  assert jsonb_array_length(gali_clan_pool_view(w[2])) = 1, 'the leaver lost sight of their ORE';
  assert (select ore from gali_clan_board('all') where id = c) = 2, 'clan ORE is not the pool ORE';
  perform gali_clan_kick(w[1], w[3]);
  assert gali_clan_deposit(c, w[3], 'late', 20000000), 'a late deposit of someone who left was refused';
  begin perform gali_clan_leave(w[1]); assert false, 'the clan was closed'; exception when sqlstate 'P0001' then null; end;
  assert gali_clan_lease_take('a', 90) and not gali_clan_lease_take('b', 90);
  raise exception 'ALL POOL TESTS PASSED (rolled back)';
end $$;
