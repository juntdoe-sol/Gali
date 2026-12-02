/** Pick a picture on web, cut to a 256 px square PNG, as base64. Null when cancelled. */
export function pickImage(): Promise<string | null> {
  return new Promise((ok, no) => {
    const f = document.createElement('input');
    f.type = 'file';
    f.accept = 'image/png,image/jpeg,image/webp';
    f.oncancel = () => ok(null);
    f.onchange = async () => {
      const file = f.files?.[0];
      if (!file) return ok(null);
      try {
        const bmp = await createImageBitmap(file);
        const c = document.createElement('canvas');
        c.width = c.height = 256;
        const side = Math.min(bmp.width, bmp.height);
        const x = c.getContext('2d')!;
        x.imageSmoothingEnabled = side > 256; // keep small pixel art sharp
        x.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
        ok(c.toDataURL('image/png').split(',')[1]);
      } catch {
        no(new Error('That picture could not be read.'));
      }
    };
    f.click();
  });
}
