// Run: node tests/clan-rules.cjs
// Clan name and tag rules (src/game/clanRules.ts), the same ones sql/clans.sql enforces.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const src = fs.readFileSync(path.join(__dirname, '../src/game/clanRules.ts'), 'utf8');
const m = { exports: {} };
const code = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
new Function('module', 'exports', 'require', code)(m, m.exports, require);
const { clanNameError, clanTagError, cleanClanName, cleanClanTag } = m.exports;
for (const ok of ['Ore Kings', 'abc', 'Spot 25', '  Deep   Miners ', 'A234567890123456']) assert.equal(clanNameError(ok), null, ok);
for (const bad of ['ab', '', 'A2345678901234567', 'Gold!', 'émile', 'nazi crew', 'N.I.G.G.A']) assert.ok(clanNameError(bad), bad);
assert.equal(cleanClanName('  Deep   Miners '), 'Deep Miners');
for (const ok of ['ORE', 'ab', 'G4LI', ' x1 ']) assert.equal(clanTagError(ok), null, ok);
for (const bad of ['A', 'ABCDE', 'A-B', '', 'kkk', 'FAG']) assert.ok(clanTagError(bad), bad);
assert.equal(cleanClanTag(' g4li '), 'G4LI');
console.log('clan rules passed');
