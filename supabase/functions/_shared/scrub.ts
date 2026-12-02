/** An error message that is safe to log or return: drops URLs (the RPC URL carries the Helius api-key) and any api-key. */
export const scrub = (e: unknown, max = 300) =>
  String((e as Error)?.message ?? e)
    .replace(/https?:\/\/[^\s)"']+/g, '[url]')
    .replace(/api[-_]?key=[^&\s)"']+/gi, 'api-key=***')
    .slice(0, max);
