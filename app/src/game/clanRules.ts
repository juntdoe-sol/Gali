/**
 * Clan name and tag rules, shared by the clan page and its test. Keep in step with gali_clan_create and
 * gali_clan_bad_word in supabase/sql/clans.sql (the database has the last word).
 */
export const CLAN_MAX = 10;
export const CLAN_LEVEL = 10;
const BAD = ['nigg', 'n1gg', 'fagg', 'f4gg', 'faggot', 'retard', 'kike', 'chink', 'tranny', 'nazi', 'hitler'];
const BAD_EXACT = ['KKK', 'FAG', 'NIG', 'NGR', 'SS'];

export const cleanClanName = (s: string) => s.trim().replace(/\s+/g, ' ');
export const cleanClanTag = (s: string) => s.trim().toUpperCase();

export function badWord(s: string) {
  const flat = s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return BAD.some((w) => flat.includes(w)) || BAD_EXACT.includes(s.toUpperCase().replace(/[^A-Z0-9]/g, ''));
}

/** Null when the name is fine, else what to fix. */
export function clanNameError(raw: string): string | null {
  const n = cleanClanName(raw);
  if (!/^[A-Za-z0-9 ]{3,16}$/.test(n)) return 'Name: 3-16 letters, numbers or spaces.';
  if (badWord(n)) return 'Pick another name.';
  return null;
}

/** Null when the tag is fine, else what to fix. */
export function clanTagError(raw: string): string | null {
  const t = cleanClanTag(raw);
  if (!/^[A-Z0-9]{2,4}$/.test(t)) return 'Tag: 2-4 letters or numbers.';
  if (badWord(t)) return 'Pick another tag.';
  return null;
}
