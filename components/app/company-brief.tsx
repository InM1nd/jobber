'use client';

import { useState } from 'react';
import { Search } from 'lucide-react';
import { Note } from '@/components/ui/kit';
import type { CompanyBrief as Brief } from '@/lib/ai/meta';

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u.slice(0, 40);
  }
};

/** Company research on a match: product, recent news, stack, who hires (owner on Claude; a few web searches). */
export function CompanyBrief({ matchId, initial, canResearch }: { matchId: string; initial?: Brief | null; canResearch: boolean }) {
  const [brief, setBrief] = useState<Brief | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!brief && !canResearch) return null;

  async function research() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/matches/${matchId}/brief`, { method: 'POST' }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    setBusy(false);
    if (res?.ok && data?.brief) setBrief(data.brief);
    else setError(data?.error || 'Research failed — try again.');
  }

  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[14px] font-medium">Company research</p>
        {canResearch && (
          <button type="button" onClick={research} disabled={busy} className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-surface-2 px-4 text-[14px] font-semibold transition-colors hover:bg-line disabled:opacity-60">
            <Search className="size-4 text-accent" /> {busy ? 'Researching…' : brief ? 'Research again' : 'Research'}
          </button>
        )}
      </div>
      {!brief && !busy && <p className="mt-1 text-[14px] text-muted">What they make, recent news, their stack and who hires. The letter uses it for &ldquo;why this company&rdquo;.</p>}
      {brief && (
        <div className="mt-2 space-y-2 text-[14px] leading-relaxed">
          <p>{brief.product}</p>
          {brief.news.length > 0 && (
            <ul className="space-y-1 text-muted">
              {brief.news.map((n) => <li key={n}>· {n}</li>)}
            </ul>
          )}
          {brief.stack.length > 0 && <p className="text-muted">Stack: {brief.stack.join(', ')}</p>}
          {brief.hiring && !/^unknown$/i.test(brief.hiring) && <p className="text-muted">Hiring: {brief.hiring}</p>}
          {brief.unverified.length > 0 && <Note tone="warning" className="text-[13px]">From the web, not in the ad — check before you use it: {brief.unverified.slice(0, 6).join(', ')}</Note>}
          {brief.sources.length > 0 && (
            <p className="truncate text-[13px] text-muted">
              Sources: {brief.sources.map((u, i) => (
                <a key={u} href={u} target="_blank" rel="noreferrer" className="underline decoration-line underline-offset-2 hover:text-fg">{i ? ', ' : ''}{hostOf(u)}</a>
              ))}
            </p>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-[13px] text-fit-weak">{error}</p>}
    </section>
  );
}
