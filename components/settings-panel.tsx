'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Compass, Copy, Gauge, LogOut, Mail, MonitorX, PenLine, Search, Send, Ticket, Wallet } from 'lucide-react';
import { EmailLinkForm } from '@/components/email-link-form';
import { InstallApp } from '@/components/pwa';
import { ThemeSegmented } from '@/components/theme-toggle';
import { SectionNav } from '@/components/ui/section-nav';
import { Button } from '@/components/ui/button';
import { Group, Notice, Row, sectionHeadingClass } from '@/components/ui/kit';
import { GeminiKeyCard } from '@/components/gemini-key';
import { AnthropicKeyCard } from '@/components/anthropic-key';
import { JSearchKeyCard, type JSearchState } from '@/components/jsearch-key';
import { insideTelegram } from '@/components/telegram-ui';
import type { LinkedAccounts } from '@/lib/data/service';
import type { SpendSummary } from '@/lib/ai/cost';

const usd = (n: number) => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);

const SETTINGS_SECTIONS = [{ id: 'ai', label: 'AI & keys' }, { id: 'appearance', label: 'Appearance' }, { id: 'account', label: 'Account' }, { id: 'invites', label: 'Invites' }];
const MEMBER_SECTIONS = SETTINGS_SECTIONS.slice(0, 3);

export function SettingsPanel({
  usage,
  geminiKey,
  anthropicKey = null,
  shared,
  accounts,
  botUsername,
  isOwner,
  demo,
  jsearch,
  spend = null,
}: {
  usage: { limits: { score: number; write: number; parse: number }; used: { score: number; write: number; parse: number } };
  geminiKey: { addedAt: string } | null;
  anthropicKey?: { addedAt: string } | null;
  shared: { left: number };
  accounts: LinkedAccounts;
  botUsername: string;
  isOwner: boolean;
  demo?: boolean;
  jsearch?: JSearchState;
  /** Estimated Claude spend; null when the user isn't on Claude and spent nothing this month. */
  spend?: SpendSummary | null;
}) {
  const router = useRouter();
  const [invite, setInvite] = useState('');
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [showTelegramOptions, setShowTelegramOptions] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [previewEmailSent, setPreviewEmailSent] = useState(false);
  async function openEmailForm() {
    setShowEmailForm((v) => !v);
  }

  /** The link token names the email it may attach, so a token can't be paired with someone else's address. */
  async function linkRedirect(email: string) {
    const response = await fetch('/api/link/email-token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.token) throw new Error(body.error || 'Email linking is not available here.');
    return `/auth/callback?link=email&t=${encodeURIComponent(body.token)}`;
  }

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('connected')) setMessage(`${q.get('connected')} connected.`);
    if (q.get('error')) setError(q.get('error') || '');
    if (demo && q.get('preview') === 'email-sent') {
      setPreviewEmailSent(true);
      setShowEmailForm(true);
    }
  }, [demo]);

  function reset() {
    setError('');
    setMessage('');
  }

  async function linkTelegramViaBot() {
    reset();
    const response = await fetch('/api/link/telegram', { method: 'POST' });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.url) {
      setError(body.error || 'Could not create a link');
      return;
    }
    window.open(body.url, '_blank', 'noopener');
    setMessage('Press Start in the bot, then come back and refresh this page.');
  }

  async function unlink(kind: 'telegram' | 'email') {
    reset();
    const response = await fetch('/api/link/unlink', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(body.error || 'Could not unlink');
      return;
    }
    setMessage(kind === 'email' ? 'Email unlinked.' : 'Telegram unlinked.');
    router.refresh();
  }

  async function signOut(everywhere: boolean) {
    reset();
    if (everywhere && !window.confirm('Sign out on every device and browser? The Telegram app signs you back in when you open it.')) return;
    const response = await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ everywhere }) });
    if (!response.ok) {
      setError('Could not sign out');
      return;
    }
    window.location.href = insideTelegram() ? '/' : '/auth/signin';
  }

  async function makeInvite() {
    reset();
    const response = await fetch('/api/invites', { method: 'POST' });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(body.error || 'Could not create an invite');
      return;
    }
    setInvite(body.code);
  }

  const canUnlinkTelegram = Boolean(accounts.telegram && accounts.email);
  const canUnlinkEmail = Boolean(accounts.email && accounts.telegram);

  return (
    <div className="lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-10">
      <SectionNav sections={isOwner ? SETTINGS_SECTIONS : MEMBER_SECTIONS} label="Settings sections" />
      <div className="min-w-0 space-y-6">
      {message && <Notice tone="success">{message}</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}

      <SettingsSection id="ai" title="AI & keys">
      <GeminiKeyCard initial={geminiKey} />
      <AnthropicKeyCard initial={anthropicKey} />
      {jsearch && <JSearchKeyCard initial={jsearch} />}

      <Group
        title="AI today"
        footer={geminiKey
          ? 'Running on your own Gemini key.'
          : `Jobber shares one free Gemini quota between everyone (${shared.left} requests left today across all users). Limits reset at 09:00 Vienna time.`}
      >
        <Row icon={Gauge} label="Scoring" detail={`Each request scores up to 12 pre-filtered jobs`} trailing={<span className="text-[13px] tabular-nums text-muted">{usage.used.score} / {usage.limits.score < 0 ? '∞' : usage.limits.score}</span>} />
        <Row icon={PenLine} label="Letters & CV advice" trailing={<span className="text-[13px] tabular-nums text-muted">{usage.used.write} / {usage.limits.write < 0 ? '∞' : usage.limits.write}</span>} />
      </Group>

      {spend && (
        <Group title="Claude spend (estimate)" footer="Estimated from list prices per call (UTC days). The Anthropic Console has the real bill; set a monthly limit there.">
          <Row icon={Wallet} label="Today / this month" trailing={<span className="text-[13px] font-medium tabular-nums">{usd(spend.today.total)} / {usd(spend.month.total)}</span>} />
          <Row icon={Gauge} label="Scoring" trailing={<span className="text-[13px] tabular-nums text-muted">{usd(spend.today.byFeature.scoring)} / {usd(spend.month.byFeature.scoring)}</span>} />
          <Row icon={PenLine} label="Writing" detail="Letters, form drafts, follow-ups, replies" trailing={<span className="text-[13px] tabular-nums text-muted">{usd(spend.today.byFeature.writing)} / {usd(spend.month.byFeature.writing)}</span>} />
          <Row icon={Search} label="Research" detail="Company briefs, interview prep" trailing={<span className="text-[13px] tabular-nums text-muted">{usd(spend.today.byFeature.research)} / {usd(spend.month.byFeature.research)}</span>} />
          {isOwner && <Row icon={Compass} label="Discovery" detail="New companies for the watch list" trailing={<span className="text-[13px] tabular-nums text-muted">{usd(spend.today.byFeature.discovery)} / {usd(spend.month.byFeature.discovery)}</span>} />}
        </Group>
      )}

      </SettingsSection>

      <SettingsSection id="appearance" title="Appearance">
      <Group footer="System follows your device on the web and your Telegram theme in the app.">
        <div className="p-3"><ThemeSegmented /></div>
      </Group>

      <InstallGroup />
      </SettingsSection>

      <SettingsSection id="account" title="Account">

      <Group title="Linked accounts" footer="Both sign-ins open the same account, so the Telegram app and the website share matches, tracker and settings.">
        <Row
          icon={Send}
          iconTone="telegram"
          label="Telegram"
          detail={accounts.telegram ? (accounts.telegram.username ? `@${accounts.telegram.username}` : `ID ${accounts.telegram.id}`) : 'Not linked'}
          trailing={
            accounts.telegram ? (
              canUnlinkTelegram ? (
                <Button size="sm" variant="ghost" onClick={() => unlink('telegram')}>Unlink</Button>
              ) : (
                <span className="text-[13px] text-muted">Linked</span>
              )
            ) : (
              <Button size="sm" variant="soft" onClick={() => setShowTelegramOptions((v) => !v)}>Link</Button>
            )
          }
        />
        {!accounts.telegram && showTelegramOptions && (
          <div className="animate-in space-y-3 p-4">
            <Button variant="outline" className="w-full" onClick={linkTelegramViaBot}>
              <Send /> Open @{botUsername}
            </Button>
          </div>
        )}
        <Row
          icon={Mail}
          label="Email"
          detail={accounts.email || 'Not linked · sign in on the web with email'}
          trailing={
            accounts.email ? (
              canUnlinkEmail ? (
                <Button size="sm" variant="ghost" onClick={() => unlink('email')}>Unlink</Button>
              ) : (
                <span className="text-[13px] text-muted">Linked</span>
              )
            ) : (
              <Button size="sm" variant="soft" onClick={openEmailForm}>Link</Button>
            )
          }
        />
        {!accounts.email && showEmailForm && (
          <div className="animate-in p-4">
            <EmailLinkForm
              redirectTo={linkRedirect}
              submitLabel="Send link"
              initialState={previewEmailSent ? { kind: 'sent', email: 'you@example.com', at: Date.now() - 20000 } : undefined}
            />
          </div>
        )}
      </Group>

      <Group footer="Lost a device or used a shared computer? “Sign out everywhere” ends every session at once.">
        <Row icon={LogOut} label="Sign out" trailing={<Button size="sm" variant="ghost" onClick={() => signOut(false)}>Sign out</Button>} />
        <Row icon={MonitorX} label="Sign out everywhere" trailing={<Button size="sm" variant="ghost" onClick={() => signOut(true)}>Sign out all</Button>} />
      </Group>

      </SettingsSection>

      {isOwner && (
        <SettingsSection id="invites" title="Invites">
        <Group footer="Share a code with a friend. Each code works once and expires in 90 days.">
          <Row
            icon={Ticket}
            iconTone="warning"
            label={invite ? <code className="font-mono text-[14px]">{invite}</code> : 'Invite a friend'}
            detail={invite ? `t.me/${botUsername}?start=${invite}` : undefined}
            trailing={
              invite ? (
                <Button size="sm" variant="ghost" onClick={() => navigator.clipboard.writeText(`https://t.me/${botUsername}?start=${invite}`)}>
                  <Copy /> Copy
                </Button>
              ) : (
                <Button size="sm" variant="soft" onClick={makeInvite}>Create</Button>
              )
            }
          />
        </Group>
        </SettingsSection>
      )}

      </div>
    </div>
  );
}

/** Only on the web: inside Telegram the app is already "installed". */
function InstallGroup() {
  const [web, setWeb] = useState(false);
  const [force, setForce] = useState<'ios' | 'prompt' | undefined>();
  useEffect(() => {
    setWeb(!insideTelegram());
    const p = new URLSearchParams(window.location.search).get('install');
    if (p === 'ios' || p === 'prompt') setForce(p);
  }, []);
  if (!web) return null;
  return (
    <Group title="App">
      <InstallApp force={force} />
    </Group>
  );
}

function SettingsSection({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 md:p-6 lg:scroll-mt-8">
      <h2 className={sectionHeadingClass}>{title}</h2>
      {children}
    </section>
  );
}
