// Clan logos: only real, small PNG and JPEG pictures, with their metadata removed.
import assert from 'node:assert/strict';
import { cleanLogo } from '../../supabase/functions/_shared/imageType.ts';
const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); return b; };
const png = (w, h) => { const i = Buffer.alloc(13); i.writeUInt32BE(w, 0); i.writeUInt32BE(h, 4); return new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', i), chunk('eXIf', Buffer.from('GPS-HERE')), chunk('IDAT', Buffer.from('pixels')), chunk('IEND', Buffer.alloc(0))])); };
const ok = cleanLogo(png(256, 256));
assert.equal(ok.type, 'png'); assert.ok(!Buffer.from(ok.data).includes('GPS-HERE')); assert.ok(Buffer.from(ok.data).includes('pixels'));
assert.equal(cleanLogo(png(30000, 30000)), null);
assert.equal(cleanLogo(png(256, 256).slice(0, 60)), null);
const seg = (t, d) => Buffer.concat([Buffer.from([0xff, t, (d.length + 2) >> 8, (d.length + 2) & 255]), d]);
const jpg = (w, h) => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, Buffer.from('Exif GPS-HERE')), seg(0xc0, Buffer.from([8, h >> 8, h & 255, w >> 8, w & 255, 1, 0, 0, 0])), seg(0xda, Buffer.from('scan-data'))]));
const j = cleanLogo(jpg(200, 100));
assert.equal(j.type, 'jpeg'); assert.ok(!Buffer.from(j.data).includes('GPS-HERE'));
assert.equal(cleanLogo(jpg(5000, 100)), null);
for (const bad of ['<svg onload=alert(1)>' + ' '.repeat(80), 'GIF89a' + 'x'.repeat(80), '']) assert.equal(cleanLogo(new Uint8Array(Buffer.from(bad))), null);
console.log('clan logo: type, size and metadata passed');
