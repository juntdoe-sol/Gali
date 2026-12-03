/** Pick a picture on Android, as base64. Null when cancelled. */
import { File } from 'expo-file-system';

export async function pickImage(): Promise<string | null> {
  const r = await File.pickFileAsync({ mimeTypes: ['image/png', 'image/jpeg'] });
  if (r.canceled) return null;
  if (r.result.size > 300 * 1024) throw new Error('Use a picture under 300 KB.');
  return r.result.base64();
}
