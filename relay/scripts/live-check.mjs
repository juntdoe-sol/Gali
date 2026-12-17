// Run: node scripts/live-check.mjs   (from the relay folder)
// Two test players join the lobby on the live relay; A moves, B should see it. B also asks for the ORE board feed.
const url = process.argv[2] || 'wss://relay.gali.lol/ws';
const open = (name) => new Promise((res, rej) => {
  const ws = new WebSocket(url);
  ws.got = [];
  ws.onmessage = (e) => ws.got.push(String(e.data));
  ws.onopen = () => res(ws);
  ws.onerror = () => rej(new Error(`${name} could not connect`));
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const a = await open('A');
  const b = await open('B');
  a.send(JSON.stringify({ j: 'gali-lobby' }));
  b.send(JSON.stringify({ j: 'gali-lobby' }));
  await wait(800);
  a.send(JSON.stringify({ t: 'gali-lobby', e: 'state', p: { id: 'live-check-a', x: 1, y: 2 } }));
  b.send(JSON.stringify({ o: 1 }));
  await wait(8000);
  const joined = a.got.includes('{"ok":"gali-lobby"}') && b.got.includes('{"ok":"gali-lobby"}');
  const moved = b.got.some((g) => g.includes('live-check-a'));
  const feeds = b.got.filter((g) => g.startsWith('{"o":{')).map((g) => JSON.parse(g).o);
  console.log(joined ? 'PASS both joined the lobby' : 'FAIL join', a.got.slice(0, 2), b.got.slice(0, 2));
  console.log(moved ? 'PASS B saw A move' : 'FAIL B did not see A move');
  if (feeds.length) {
    const f = feeds.at(-1);
    console.log(`PASS ORE feed: ${feeds.length} frames, slot ${f.s}, board ${f.b.length} chars, round ${f.r ? f.r.length + ' chars' : 'none yet'}${f.bt ? ', chain time ' + new Date(f.bt).toISOString() : ''}`);
  } else console.log('FAIL no ORE feed frames in 8 s (check the HELIUS_RPC_URL secret)');
  a.close();
  b.close();
} catch (e) {
  console.log('FAIL', e.message);
}
process.exit(0);
