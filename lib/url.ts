// Shared URL protocol guard imported by both the API (with .js suffix) and
// the SPA (extensionless). Blocks javascript:, data:, file:, and other
// non-HTTP(S) schemes from stored links and redirects.

/** True only when url parses cleanly and uses http: or https:. */
export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
