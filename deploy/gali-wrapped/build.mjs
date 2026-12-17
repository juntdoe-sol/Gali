// Copies the two ORE Wrapped video projects (HyperFrames, built by ~/Documents/claude/gali-wrapped/gen.mjs)
// into site/film/, so the page can play each player's own video live with <hyperframes-player>.
// Each film reads its numbers from the URL hash (#v=<json>), set by the page; the runtime is served from site/vendor.
// Run: node build.mjs   then   npx wrangler deploy
import { cpSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SRC = process.env.WRAPPED_SRC ?? join(homedir(), 'Documents/claude/gali-wrapped');
const OUT = new URL('./site/film/', import.meta.url).pathname;
rmSync(OUT, { recursive: true, force: true });
for (const ratio of ['landscape', 'portrait']) {
  const dir = join(OUT, ratio);
  mkdirSync(dir, { recursive: true });
  cpSync(join(SRC, ratio, 'assets'), join(dir, 'assets'), { recursive: true });
  const hook = [
    '<script>try{var m=location.hash.match(/[#&]v=([^&]*)/);if(m)window.__hfVariables=JSON.parse(decodeURIComponent(m[1]))}catch(e){}</script>',
    '<script src="../../vendor/hyperframe.runtime.iife.js"></script>',
  ].join('\n    ');
  let html = readFileSync(join(SRC, ratio, 'index.html'), 'utf8');
  if (!html.includes('<head>')) throw new Error(`${ratio}: no <head>`);
  html = html.replace('<head>', `<head>\n    ${hook}`);
  writeFileSync(join(dir, 'index.html'), html);
  console.log('film', ratio, 'ok');
}
