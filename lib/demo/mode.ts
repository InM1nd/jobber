export function isDemoMode(): boolean {
  if (process.env.DEMO_MODE === 'true') return true;
  if (process.env.DEMO_MODE === 'false') return false;
  // A production deploy with a missing env var must not silently turn every visitor into the demo user.
  if (process.env.VERCEL_ENV === 'production') return false;
  return !process.env.NEXT_PUBLIC_SUPABASE_URL;
}
