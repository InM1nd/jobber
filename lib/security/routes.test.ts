import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/**
 * Guardrail: every API handler must authenticate before it touches data. A new route fails this test until its
 * handlers call one of the guards below, or it is added to PUBLIC with a reason.
 */
const ROOT = path.resolve(__dirname, '../../app/api');
const GUARDS = [/\brequireUser\(/, /\bcheckAgentAuth\(/, /\bcronAuthorized\(/, /\bhandleMcp\(/, /\bhandleTelegramWebhook\(/];
/** Handlers that are public on purpose. Key: "<route dir> <METHOD>". */
const PUBLIC: Record<string, string> = {
  'auth/telegram POST': 'signs in with Telegram initData (HMAC-verified)',
  'auth/telegram-bot POST': 'starts a bot login: returns a random one-time token',
  'auth/telegram-bot GET': 'finishes a bot login: needs the token confirmed in Telegram',
  'invites/check POST': 'checks an invite code before sign-up',
  'telegram GET': 'static liveness text',
};

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routes(full);
    return name === 'route.ts' ? [full] : [];
  });
}

/** Each exported handler's source, from its `export` to the next top-level export. */
function handlers(source: string) {
  const re = /^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|^export const (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gm;
  const marks = [...source.matchAll(re)];
  const own = marks.map((m, i) => ({ method: m[1] || m[2], body: source.slice(m.index, marks[i + 1]?.index ?? source.length) }));
  // `export { h as GET, h as POST }`: the whole file is the handler.
  const reexported = [...source.matchAll(/export\s*\{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/\bas\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map((x) => ({ method: x[1], body: source })));
  return [...own, ...reexported];
}

const files = routes(ROOT);
const key = (file: string, method: string) => `${path.relative(ROOT, path.dirname(file))} ${method}`;

describe('API route auth guardrail', () => {
  it('finds the routes', () => {
    expect(files.length).toBeGreaterThan(40);
  });

  for (const file of files) {
    for (const h of handlers(readFileSync(file, 'utf8'))) {
      it(`${key(file, h.method)} is authenticated or explicitly public`, () => {
        if (PUBLIC[key(file, h.method)]) return;
        const guarded = GUARDS.some((g) => g.test(h.body));
        expect(guarded, `${key(file, h.method)}: call requireUser/checkAgentAuth/cronAuthorized first, or list it in PUBLIC with a reason`).toBe(true);
      });
    }
  }

  it('cron routes never compare CRON_SECRET by hand (that fails open when it is unset)', () => {
    for (const file of files.filter((f) => f.includes(`${path.sep}cron${path.sep}`))) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/process\.env\.CRON_SECRET/);
    }
  });

  it('every PUBLIC entry still exists', () => {
    const all = new Set(files.flatMap((f) => handlers(readFileSync(f, 'utf8')).map((h) => key(f, h.method))));
    for (const k of Object.keys(PUBLIC)) expect(all.has(k), k).toBe(true);
  });
});
