/** Routes authenticated by a bearer/secret header, not cookies: cross-site calls can't ride a session there. */
const TOKEN_ROUTES = ['/api/telegram', '/api/cron', '/api/agent', '/api/mcp'];
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF guard for cookie-authenticated API calls. The session cookie is SameSite=None (the Telegram webview needs it),
 * so a page on another site could otherwise post forms with the user's cookie. Pure; proxy.ts applies it.
 */
export function isCrossSiteWrite(req: { method: string; path: string; origin: string | null; host: string | null; fetchSite: string | null }) {
  if (SAFE.has(req.method.toUpperCase())) return false;
  if (!req.path.startsWith('/api/') || TOKEN_ROUTES.some((p) => req.path === p || req.path.startsWith(`${p}/`))) return false;
  if (!req.origin) return req.fetchSite === 'cross-site';
  try {
    return new URL(req.origin).host !== req.host;
  } catch {
    return true; // "null" or garbage
  }
}
