'use client';

import { useState } from 'react';
import { Check, ChevronDown, ExternalLink, KeyRound, Loader2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Notice, fieldClass } from '@/components/ui/kit';
import { haptic, openExternal } from '@/components/telegram-ui';
import { cn } from '@/lib/utils';

const CONSOLE_KEYS = 'https://console.anthropic.com/settings/keys';
const CONSOLE_LIMITS = 'https://console.anthropic.com/settings/limits';

/** Own Anthropic (Claude) key: scoring, letters and company research run on Claude with it. */
export function AnthropicKeyCard({ initial }: { initial: { addedAt: string } | null }) {
  const [info, setInfo] = useState(initial);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const res = await fetch('/api/keys/anthropic', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(data.error || 'Could not save the key.');
      haptic('error');
      return;
    }
    haptic('success');
    setKey('');
    setInfo(data.key);
    setOpen(false);
  }

  async function remove() {
    await fetch('/api/keys/anthropic', { method: 'DELETE' });
    setInfo(null);
  }

  return (
    <section className="space-y-2">
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-line">
        <div className="flex items-center gap-3.5 px-5 py-4">
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', info ? 'bg-accent text-accent-fg' : 'bg-accent-soft text-accent')}>
            {info ? <Check className="size-5" /> : <KeyRound className="size-[18px]" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[15.5px] font-semibold tracking-[-0.01em]">{info ? 'Your own Claude key is on' : 'Use your own Claude key'}</p>
            <p className="text-[13.5px] leading-snug text-muted">
              {info ? `Added ${new Date(info.addedAt).toLocaleDateString()}. Stored encrypted. Scoring, letters and company research run on Claude.` : 'Optional, paid by you. Sharper scoring and letters, plus company research with web search.'}
            </p>
          </div>
          {info && (
            <button type="button" onClick={remove} aria-label="Remove key" className="flex size-9 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-danger">
              <Trash2 className="size-4" />
            </button>
          )}
        </div>
        {!info && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between border-t border-line px-5 py-3 text-[14px] font-medium text-accent">
            How to get a Claude key
            <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} />
          </button>
        )}
        {open && !info && (
          <div className="animate-in space-y-4 border-t border-line px-5 py-5">
            <ol className="list-decimal space-y-2 pl-5 text-[13.5px] leading-relaxed text-muted">
              <li>Sign in to the Claude Console and add a payment method (Billing).</li>
              <li><span className="font-medium text-fg">Set a monthly spend limit first</span> (Settings → Limits), so the key can never cost more than you chose. Jobber falls back to Gemini when the limit is reached.</li>
              <li>Under API keys, create a key and copy it (it starts with “sk-ant-”).</li>
            </ol>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button variant="outline" className="w-full" onClick={() => void openExternal(CONSOLE_KEYS)}>
                Open API keys <ExternalLink />
              </Button>
              <Button variant="outline" className="w-full" onClick={() => void openExternal(CONSOLE_LIMITS)}>
                Set a spend limit <ExternalLink />
              </Button>
            </div>
            <form onSubmit={save} className="space-y-2">
              <input className={cn(fieldClass, 'font-mono')} placeholder="Paste your key (sk-ant-…)" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} />
              {error && <Notice tone="danger">{error}</Notice>}
              <Button type="submit" className="w-full" disabled={busy || key.trim().length < 30}>
                {busy ? <Loader2 className="animate-spin" /> : null} Check & save key
              </Button>
            </form>
            <p className="text-[13px] leading-relaxed text-muted">Checked with a free call, stored encrypted, only used for your own searches and drafts. Remove it any time.</p>
          </div>
        )}
      </div>
    </section>
  );
}
