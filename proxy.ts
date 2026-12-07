import { NextResponse, type NextRequest } from 'next/server';
import { isCrossSiteWrite } from '@/lib/auth/csrf';

export function proxy(request: NextRequest) {
  const blocked = isCrossSiteWrite({
    method: request.method,
    path: request.nextUrl.pathname,
    origin: request.headers.get('origin'),
    host: request.headers.get('x-forwarded-host') || request.headers.get('host'),
    fetchSite: request.headers.get('sec-fetch-site'),
  });
  if (blocked) return NextResponse.json({ error: 'Cross-site request blocked' }, { status: 403 });
  return NextResponse.next();
}

export const config = { matcher: '/api/:path*' };
