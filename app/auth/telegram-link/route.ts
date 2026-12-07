import { NextResponse } from 'next/server';
import { consumeLink, peekLink } from '@/lib/auth/bot-login';
import { loginStore } from '@/lib/auth/bot-login-store';
import { setSessionCookie } from '@/lib/auth/session';
import { getPrisma } from '@/lib/db/prisma';
import { isDemoMode } from '@/lib/demo/mode';

export const instant = false;

const expired = (origin: string) => {
  const back = new URL('/auth/signin', origin);
  back.searchParams.set('error', 'This sign-in link has expired or was already used. Tap “Sign in with Telegram” again.');
  return NextResponse.redirect(back, 303);
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * One-time link from the bot. GET only asks; POST signs in. A link someone else sent you would sign you into
 * *their* account (login CSRF), so the page names the account and waits for a tap.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  const sig = url.searchParams.get('sig') || '';
  const uid = await peekLink(loginStore(), token, sig);
  if (!uid) return expired(url.origin);
  const user = isDemoMode() ? null : await getPrisma().user.findUnique({ where: { id: uid }, select: { telegramUsername: true } });
  const who = user?.telegramUsername ? `@${user.telegramUsername}` : 'your Telegram account';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to Jobber</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f7f9f8;color:#111}
@media (prefers-color-scheme:dark){body{background:#0f1211;color:#eee}.card{background:#181c1b!important}p{color:#aaa!important}}
.card{max-width:360px;margin:16px;padding:28px;border-radius:20px;background:#fff;box-shadow:0 1px 3px #0001}
h1{font-size:22px;margin:0 0 8px}p{color:#555;margin:0 0 20px}button{width:100%;height:48px;border:0;border-radius:999px;background:#111;color:#fff;font:600 15px system-ui;cursor:pointer}
@media (prefers-color-scheme:dark){button{background:#eee;color:#111}}a{display:block;text-align:center;margin-top:14px;color:inherit;font-size:14px}</style></head>
<body><main class="card"><h1>Sign in as ${esc(who)}?</h1>
<p>Continue only if you asked the Jobber bot for this link yourself. If someone sent it to you, close this page.</p>
<form method="post"><input type="hidden" name="token" value="${esc(token)}"><input type="hidden" name="sig" value="${esc(sig)}"><button type="submit">Sign in</button></form>
<a href="/">Cancel</a></main></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  // Only this page may submit it: a form auto-posted from another site would be the same login CSRF.
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  let sameOrigin = false;
  try { sameOrigin = Boolean(origin && new URL(origin).host === host); } catch {}
  if (!sameOrigin) return new Response('Cross-site request blocked', { status: 403 });
  const form = await request.formData().catch(() => null);
  const uid = await consumeLink(loginStore(), String(form?.get('token') || ''), String(form?.get('sig') || ''));
  if (!uid) return expired(url.origin);
  await setSessionCookie(uid);
  return NextResponse.redirect(new URL('/dashboard/matches', url.origin), 303);
}
