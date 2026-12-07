import { createClient } from '@/lib/db/supabase-server';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { linkEmailToUser, userForEmailLogin } from '@/lib/data/service';
import { setSessionCookie } from '@/lib/auth/session';
import { open } from '@/lib/auth/signed';

export const instant = false;

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get('code');
  const tokenHash = requestUrl.searchParams.get('token_hash');
  const OTP_TYPES = ['email', 'magiclink', 'signup'] as const;
  const rawType = requestUrl.searchParams.get('type') || 'email';
  const otpType = (OTP_TYPES as readonly string[]).includes(rawType) ? (rawType as (typeof OTP_TYPES)[number]) : 'email';
  const fail = (reason: string) => {
    const target = new URL('/auth/signin', requestUrl.origin);
    target.searchParams.set('error', reason.slice(0, 200));
    return NextResponse.redirect(target);
  };
  const upstream = requestUrl.searchParams.get('error_description');
  if (upstream) return fail(upstream);

  if (code || tokenHash) {
    const supabase = await createClient();
    // token_hash works even when the link opens in a different browser than the one that asked
    // (e.g. requested in Telegram, opened in Gmail); the PKCE code needs the same browser.
    const { data, error } = tokenHash
      ? await supabase.auth.verifyOtp({ token_hash: tokenHash, type: otpType })
      : await supabase.auth.exchangeCodeForSession(code!);
    if (error) {
      return fail(
        /verifier|code challenge/i.test(error.message)
          ? 'Open the sign-in link in the same browser where you requested it, or request a new link here.'
          : /expired|invalid/i.test(error.message)
            ? 'This sign-in link has expired or was already used. Request a new one.'
            : error.message,
      );
    }

    if (!error && data.user) {
      // Linking an email from Settings: attach it to the signed-in account.
      // The token is signed server-side, so this works even when the magic link
      // opens in a different browser than the Telegram webview that asked for it.
      const token = requestUrl.searchParams.get('t') || '';
      const claim = requestUrl.searchParams.get('link') === 'email' && token
        ? open<{ uid?: string; email?: string; purpose?: string; exp?: number }>(token)
        : null;
      const sameEmail = Boolean(claim?.email && claim.email === data.user.email?.trim().toLowerCase());
      const sessionUserId = claim?.purpose === 'link-email' && claim.uid && sameEmail && (claim.exp || 0) > Date.now() ? claim.uid : null;
      if (claim?.purpose === 'link-email' && !sessionUserId) return fail('This link was for another email address or has expired. Link your email again from Settings.');
      if (sessionUserId && data.user.email) {
        const linked = await linkEmailToUser(sessionUserId, data.user.email, data.user.id);
        const target = new URL('/dashboard/settings', requestUrl.origin);
        // No session cookie here: a link someone else started would otherwise sign this browser into their account.
        // The browser that asked (usually the Telegram app) is still signed in; this one can sign in with the email now.
        if (linked.ok) target.searchParams.set('connected', 'Email');
        else target.searchParams.set('error', linked.error);
        return NextResponse.redirect(target);
      }

      const cookieStore = await cookies();
      // The signup page puts the invite in the link as well, for links opened in another browser than the one that asked.
      const result = await userForEmailLogin(data.user, cookieStore.get('jobber_invite')?.value || requestUrl.searchParams.get('invite') || undefined);
      if ('error' in result) {
        if (result.error === 'invite') return NextResponse.redirect(new URL('/auth/signup?error=invite', requestUrl.origin));
        return fail('Confirm your email address first, then request a new sign-in link.');
      }
      const dbUser = result.user;
      cookieStore.delete('jobber_invite');

      await setSessionCookie(dbUser.id);
      return NextResponse.redirect(`${requestUrl.origin}/dashboard/matches`);
    }
  }

  return fail('The sign-in link was incomplete. Request a new one.');
}
