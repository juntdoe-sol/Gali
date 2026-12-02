// Clan logos: what a picture really is from its bytes, how big it decodes, and a copy without its metadata (a phone photo
// carries the place it was taken). PNG and JPEG only; everything else, SVG included, is refused.
export const LOGO_MAX_PX = 1024;

export function cleanLogo(b: Uint8Array): { type: 'png' | 'jpeg'; data: Uint8Array } | null {
  const u16 = (i: number) => (b[i] << 8) | b[i + 1];
  const u32 = (i: number) => u16(i) * 65536 + u16(i + 2);
  const fits = (w: number, h: number) => w > 0 && h > 0 && w <= LOGO_MAX_PX && h <= LOGO_MAX_PX;
  const join = (parts: Uint8Array[]) => { const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { o.set(p, at); at += p.length; } return o; };
  if (b.length > 57 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) {
    const keep = [b.slice(0, 8)];
    let i = 8, first = true;
    while (i + 12 <= b.length) {
      const n = u32(i), t = String.fromCharCode(...b.slice(i + 4, i + 8));
      if (i + 12 + n > b.length) return null;
      if (first && (t !== 'IHDR' || n !== 13 || !fits(u32(i + 8), u32(i + 12)))) return null;
      first = false;
      if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(t)) keep.push(b.slice(i, i + 12 + n));
      i += 12 + n;
      if (t === 'IEND') return { type: 'png', data: join(keep) };
    }
    return null;
  }
  if (b.length > 32 && b[0] === 0xff && b[1] === 0xd8) {
    const keep = [b.slice(0, 2)];
    let i = 2, sized = false;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      const t = b[i + 1], n = u16(i + 2);
      if (n < 2 || i + 2 + n > b.length) return null;
      if (t >= 0xc0 && t <= 0xcf && t !== 0xc4 && t !== 0xc8 && t !== 0xcc) { if (!fits(u16(i + 7), u16(i + 5))) return null; sized = true; }
      if (t === 0xda) { keep.push(b.slice(i)); return sized ? { type: 'jpeg', data: join(keep) } : null; }
      if (!((t >= 0xe1 && t <= 0xef && t !== 0xee) || t === 0xfe)) keep.push(b.slice(i, i + 2 + n)); // drops EXIF, XMP and comments
      i += 2 + n;
    }
  }
  return null;
}
