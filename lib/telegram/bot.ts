import { secretMatches } from '@/lib/auth/secret-compare';
import { dropTracked, linkApplications, notTracked } from '@/lib/tracker/link';
import { Bot, webhookCallback } from 'grammy';
import { getPrisma } from '@/lib/db/prisma';
import { miniAppUrl } from '@/lib/telegram/mini-app';
import { readLinkCode } from '@/lib/auth/link-code';
import { linkTelegramToUser, signInWithTelegram, updateApplication } from '@/lib/data/service';
import { confirmLogin, loginChoices, loginInvite } from '@/lib/auth/bot-login';
import { loginStore } from '@/lib/auth/bot-login-store';
import { handleReply, type ReplyOutcome } from '@/lib/replies/handle';
import { KIND_LABEL, STATUS_LABEL, holdsStatus } from '@/lib/replies/classify';
import { googleCalendarUrl, interviewTitle } from '@/lib/replies/calendar';
import { withSkipReason } from '@/lib/tracker/skip';
import { appliedRow, itemNumber, itemRow, pressedText, reasonAt, reasonRows, replaceRows, skippedRow, type Button } from '@/lib/telegram/autopilot';

let botInstance: Bot | null = null;

function getBot(): Bot {
  if (!botInstance) {
    const token = process.env.TELEGRAM_BOT_TOKEN || '';
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set');
    botInstance = new Bot(token);
    setupBotCommands(botInstance);
  }
  return botInstance;
}

async function publishMenuButton(bot: Bot, chatId?: number) {
  const url = miniAppUrl();
  if (!url) return;
  await bot.api.setChatMenuButton({
    chat_id: chatId,
    menu_button: {
      type: 'web_app',
      text: 'Open',
      web_app: { url },
    },
  });
}

function setupBotCommands(bot: Bot) {
  bot.command('start', async (ctx) => {
    const payload = String(ctx.match || '').trim();
    if (payload.startsWith('login_')) {
      const token = payload.slice(6);
      const req = await loginInvite(loginStore(), token);
      if (!req.ok) {
        await ctx.reply('This sign-in request has expired. Go back to the Jobber website and tap “Sign in with Telegram” again.');
        return;
      }
      // Number matching: only the person looking at the web tab knows which number to tap.
      await ctx.reply(
        'Sign in to Jobber on the web as this Telegram account?\n\nTap the number your Jobber tab shows. If you didn’t just press “Sign in with Telegram” yourself, or no number is shown to you, don’t tap anything: someone may be trying to get into your account.',
        { reply_markup: { inline_keyboard: [loginChoices(req.code || '').map((n) => ({ text: n, callback_data: `L:${token}:${n}` }))] } },
      );
      return;
    }
    if (payload.startsWith('link_')) {
      const userId = readLinkCode(payload.slice(5));
      if (!userId || !ctx.from) {
        await ctx.reply('This link has expired. Open Settings on the web and tap “Link Telegram” again.');
        return;
      }
      const linked = await linkTelegramToUser(userId, String(ctx.from.id), ctx.from.username);
      await ctx.reply(
        linked.ok
          ? 'Telegram is now linked to your Jobber account. The app and the website share the same data.'
          : linked.error,
      );
      await publishMenuButton(bot, ctx.chat.id);
      return;
    }
    const invite = payload;
    const url = miniAppUrl(invite || undefined);
    await publishMenuButton(bot, ctx.chat.id);

    if (!url) {
      await ctx.reply('Jobber is not configured with a public app URL yet.');
      return;
    }

    const text = invite
      ? 'Open Jobber to accept this invite and see your matches.'
      : 'Jobber scores new roles against your profile and drafts the letter. Open the app to start.';

    await ctx.reply(text, {
      reply_markup: {
        inline_keyboard: [[{ text: 'Open Jobber', web_app: { url } }]],
      },
    });
  });

  bot.callbackQuery(/^L:([A-Za-z0-9_-]+):(\d{2})$/, async (ctx) => {
    const token = ctx.match[1];
    const pick = ctx.match[2];
    const store = loginStore();
    const req = await loginInvite(store, token);
    if (!req.ok || !ctx.from) {
      await ctx.answerCallbackQuery({ text: 'This request has expired — start again on the website.', show_alert: true });
      return;
    }
    const result = await signInWithTelegram({ telegramId: String(ctx.from.id), username: ctx.from.username, startParam: req.invite });
    if ('error' in result) {
      await ctx.answerCallbackQuery();
      await ctx.editMessageText('You don’t have a Jobber account yet. Jobber is invite-only for now — ask the person who told you about it for an invite link, open it, then sign in again.');
      return;
    }
    const link = await confirmLogin(store, token, result.user.id, pick);
    if (link && 'mismatch' in link) {
      await ctx.answerCallbackQuery();
      await ctx.editMessageText('That number didn’t match the Jobber tab, so this sign-in was cancelled. If you were signing in yourself, start again on the website.');
      return;
    }
    if (!link) {
      await ctx.answerCallbackQuery({ text: 'This request was already used or expired.', show_alert: true });
      return;
    }
    const base = process.env.NEXT_PUBLIC_APP_URL || 'https://jobber-check.vercel.app';
    const url = new URL('/auth/telegram-link', base);
    url.searchParams.set('token', link.token);
    url.searchParams.set('sig', link.sig);
    await ctx.answerCallbackQuery({ text: 'Signed in' });
    await ctx.editMessageText(
      'Done — the Jobber tab you came from will sign in by itself in a few seconds.\n\nOn another device or browser? Use this button (works once, for 5 minutes):',
      { reply_markup: { inline_keyboard: [[{ text: 'Sign in to Jobber', url: url.toString() }]] } },
    );
  });

  bot.command('help', async (ctx) => {
    await ctx.reply(
      [
        'Open Jobber from the button under the message, or from the menu button.',
        '',
        '/start — open the app',
        '/matches — recent scores',
        '/profile — profile summary',
        '/reminders — follow-ups that are due',
        '',
        'Forward me an employer’s email and I’ll update the tracker and draft an answer.',
      ].join('\n'),
    );
  });

  bot.command('matches', async (ctx) => {
    try {
      const user = await getPrisma().user.findUnique({
        where: { telegramId: String(ctx.from?.id) },
        include: {
          matches: {
            where: { score: { gte: 60 } },
            include: { job: { include: { source: true } } },
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
      });
      if (!user) {
        await ctx.reply('Open Jobber from /start first.');
        return;
      }
      if (user.matches.length === 0) {
        await ctx.reply('No recent matches. Check the app later.');
        return;
      }
      const lines = user.matches.map(
        (match) => `${match.job.title} at ${match.job.source.company} — ${match.score}/100\n${match.job.url}`,
      );
      await ctx.reply(lines.join('\n\n'));
    } catch {
      await ctx.reply('Matches are unavailable until the database is connected.');
    }
  });

  bot.command('profile', async (ctx) => {
    try {
      const user = await getPrisma().user.findUnique({
        where: { telegramId: String(ctx.from?.id) },
        include: { profile: true },
      });
      if (!user?.profile) {
        await ctx.reply('No profile yet. Open the app and fill it in.');
        return;
      }
      const profile = user.profile;
      await ctx.reply(
        [
          `Location: ${profile.location || 'not set'}`,
          `Remote only: ${profile.remoteOnly ? 'yes' : 'no'}`,
          `Skills: ${profile.skills.length}`,
          `Languages: ${profile.languages.join(', ') || 'not set'}`,
        ].join('\n'),
      );
    } catch {
      await ctx.reply('Profile is unavailable until the database is connected.');
    }
  });

  bot.command('reminders', async (ctx) => {
    try {
      const user = await getPrisma().user.findUnique({
        where: { telegramId: String(ctx.from?.id) },
        include: {
          applications: {
            where: { followUpAt: { lte: new Date() }, followUpSent: false },
            orderBy: { followUpAt: 'asc' },
          },
        },
      });
      if (!user) {
        await ctx.reply('Open Jobber from /start first.');
        return;
      }
      if (user.applications.length === 0) {
        await ctx.reply('No pending follow-ups.');
        return;
      }
      const lines = user.applications.map(
        (app) => `${app.role} at ${app.company}\nFollow up: ${app.followUpAt?.toLocaleDateString() || 'n/a'}`,
      );
      await ctx.reply(lines.join('\n\n'));
    } catch {
      await ctx.reply('Reminders are unavailable until the database is connected.');
    }
  });

  // An employer's reply forwarded or pasted to the bot: read it, update the tracker, draft an answer.
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text || '';
    if (text.startsWith('/')) return;
    const user = await getPrisma().user.findUnique({ where: { telegramId: String(ctx.from?.id) }, select: { id: true } }).catch(() => null);
    if (!user) {
      await ctx.reply('Open Jobber from /start first.');
      return;
    }
    if (text.trim().length < 80) {
      await ctx.reply('Forward me an email or message from an employer (or paste it) and I’ll update the tracker and draft an answer.');
      return;
    }
    await ctx.replyWithChatAction('typing').catch(() => {});
    try {
      const outcome = await handleReply(user.id, text.slice(0, 12_000), { apply: true });
      const msg = replyMessage(outcome);
      const rows: Array<Array<{ text: string; callback_data: string } | { text: string; url: string }>> = [];
      if (outcome.reading.interviewAt) {
        const who = outcome.application || { company: outcome.reading.company || 'the company', role: outcome.reading.role || 'Interview' };
        rows.push([{ text: 'Add to Google Calendar', url: googleCalendarUrl({ title: interviewTitle(who.company, who.role), start: new Date(outcome.reading.interviewAt), details: outcome.reading.summary }) }]);
      }
      if (outcome.application && outcome.newStatus && outcome.previousStatus) {
        rows.push([{ text: `Undo (back to ${STATUS_LABEL[outcome.previousStatus] || outcome.previousStatus})`, callback_data: `U:${outcome.application.id}:${outcome.previousStatus}` }]);
      }
      await ctx.reply(msg.slice(0, 4000), rows.length ? { reply_markup: { inline_keyboard: rows } } : {});
    } catch (error) {
      const quota = error instanceof Error && /quota|limit|budget/i.test(error.message);
      await ctx.reply(quota ? 'Today’s AI limit is used up. Try again tomorrow, or add your own Gemini key in Settings.' : 'Couldn’t read that one. Try again in a minute.');
    }
  });

  // "✅ Sent" on an apply pack, or "Подался" on the morning shortlist: the application goes to Applied (date + follow-up),
  // with Undo. Only the pressed item's buttons change, so the other shortlist items keep theirs.
  bot.callbackQuery(/^A:([\w-]{8,64})$/, async (ctx) => {
    const appId = ctx.match[1];
    const user = await getPrisma().user.findUnique({ where: { telegramId: String(ctx.from?.id) }, select: { id: true } }).catch(() => null);
    const app = user ? await getPrisma().application.findFirst({ where: { id: appId, userId: user.id }, select: { id: true, status: true } }) : null;
    if (!user || !app) {
      await ctx.answerCallbackQuery({ text: 'Couldn’t find this application.', show_alert: true });
      return;
    }
    if (app.status === 'to_apply' || app.status === 'check_listing') await updateApplication(user.id, app.id, { status: 'applied' });
    await ctx.answerCallbackQuery({ text: 'Marked as applied. Follow-up reminder set.' });
    const n = itemNumber(pressedText(keyboardOf(ctx), ctx.callbackQuery.data));
    await editRows(ctx, app.id, [appliedRow(app.id, app.status, n)]);
  });

  // "Не моё" on the morning shortlist: ask why (skip reasons teach the scorer; they are examples, never title rules).
  bot.callbackQuery(/^S:([\w-]{8,64})$/, async (ctx) => {
    const appId = ctx.match[1];
    const user = await getPrisma().user.findUnique({ where: { telegramId: String(ctx.from?.id) }, select: { id: true } }).catch(() => null);
    const app = user ? await getPrisma().application.findFirst({ where: { id: appId, userId: user.id }, select: { id: true } }) : null;
    if (!app) {
      await ctx.answerCallbackQuery({ text: 'Couldn’t find this application.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({ text: 'Why not?' });
    await editRows(ctx, app.id, reasonRows(app.id, itemNumber(pressedText(keyboardOf(ctx), ctx.callbackQuery.data)) ?? 0));
  });

  bot.callbackQuery(/^R:([\w-]{8,64}):(\d|x):(\d{1,2})$/, async (ctx) => {
    const [, appId, key, num] = ctx.match;
    const user = await getPrisma().user.findUnique({ where: { telegramId: String(ctx.from?.id) }, select: { id: true } }).catch(() => null);
    const app = user ? await getPrisma().application.findFirst({ where: { id: appId, userId: user.id }, select: { id: true, status: true, notes: true } }) : null;
    if (!app) {
      await ctx.answerCallbackQuery({ text: 'Couldn’t find this application.', show_alert: true });
      return;
    }
    const reason = reasonAt(key);
    const prev = app.status === 'skip' ? 'to_apply' : app.status;
    await getPrisma().application.update({ where: { id: app.id }, data: { status: 'skip', ...(reason ? { notes: withSkipReason(app.notes, reason) } : {}) } });
    await ctx.answerCallbackQuery({ text: reason ? `Skipped: ${reason}` : 'Skipped' });
    await editRows(ctx, app.id, [skippedRow(app.id, prev, Number(num), reason)]);
  });

  bot.callbackQuery(/^U:([\w-]{8,64}):([a-z_]{2,20})$/, async (ctx) => {
    const [, appId, status] = ctx.match;
    const user = await getPrisma().user.findUnique({ where: { telegramId: String(ctx.from?.id) }, select: { id: true } }).catch(() => null);
    const app = user ? await getPrisma().application.findFirst({ where: { id: appId, userId: user.id }, select: { id: true, status: true, notes: true } }) : null;
    if (!app || !STATUS_LABEL[status]) {
      await ctx.answerCallbackQuery({ text: 'Can’t undo this one.', show_alert: true });
      return;
    }
    // Undoing a skip also drops its "Skipped: …" line, so calibration stops reading it.
    const notes = app.status === 'skip' && status !== 'skip' ? { notes: withSkipReason(app.notes, null) || null } : {};
    await getPrisma().application.update({ where: { id: app.id }, data: { status, ...notes } });
    await ctx.answerCallbackQuery({ text: `Back to ${STATUS_LABEL[status]}` });
    // A shortlist item gets its two buttons back; anywhere else the Undo row goes away.
    const n = itemNumber(pressedText(keyboardOf(ctx), ctx.callbackQuery.data));
    await editRows(ctx, app.id, n ? [itemRow(n, app.id)] : []);
  });
}

type CallbackCtx = { callbackQuery: { message?: { reply_markup?: { inline_keyboard: unknown[][] } } }; editMessageReplyMarkup: (o: { reply_markup: { inline_keyboard: never } }) => Promise<unknown> };
const keyboardOf = (ctx: CallbackCtx) => ctx.callbackQuery.message?.reply_markup?.inline_keyboard as Button[][] | undefined;

/** Replaces one application's rows in the pressed message's keyboard; the rest stays. */
async function editRows(ctx: CallbackCtx, appId: string, rows: Button[][]) {
  const next = replaceRows(keyboardOf(ctx) ?? [], appId, rows);
  await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: next as never } }).catch(() => {});
}

/** The bot's answer to a forwarded reply. */
export function replyMessage(o: ReplyOutcome): string {
  const r = o.reading;
  const head = `${KIND_LABEL[r.kind]}${o.application ? ` — ${o.application.company} · ${o.application.role}` : r.company ? ` — ${r.company}` : ''}`;
  const lines = [head, r.summary];
  if (r.scam?.length) lines.push(`⚠️ ${o.newStatus || !holdsStatus(r.scam) ? 'Check this message' : 'Possible scam, so the tracker status stays as it is'}:\n${r.scam.map((x) => `– ${x}`).join('\n')}`);
  if (o.application) {
    lines.push(o.newStatus ? `Tracker: ${STATUS_LABEL[o.previousStatus || ''] || o.previousStatus} → ${STATUS_LABEL[o.newStatus] || o.newStatus}. Noted in the application.` : 'Noted in the application.');
  } else {
    lines.push('I couldn’t tell which application this is about, so nothing changed. Add the company name and send it again, or paste it on the application in the app.');
  }
  if (r.questions.length) lines.push(`They ask:\n${r.questions.map((q) => `– ${q}`).join('\n')}`);
  if (r.draft) {
    lines.push(`Draft answer:\n\n${r.draft}`);
    if (r.unverified.length) lines.push(`Check before sending: ${r.unverified.join(', ')} (not in your CV, facts or their message).`);
  }
  return lines.join('\n\n');
}

export function handleTelegramWebhook(req: Request) {
  // Reading a forwarded reply takes one AI call (up to ~25 s): don't let grammY time out at its 10 s default.
  // Telegram sends X-Telegram-Bot-Api-Secret-Token (set via setWebhook secret_token); without it anyone could post fake updates.
  // Checked here, before grammY touches the bot (it would call getMe first).
  const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secretToken || secretToken.length < 16) return Promise.resolve(new Response('Webhook secret not configured', { status: 503 }));
  if (!secretMatches(req.headers.get('x-telegram-bot-api-secret-token'), secretToken)) return Promise.resolve(new Response('Unauthorized', { status: 401 }));
  return webhookCallback(getBot(), 'std/http', { timeoutMilliseconds: 50_000, secretToken })(req);
}

export async function sendTelegramMessage(telegramId: string, message: string) {
  try {
    const bot = getBot();
    await bot.api.sendMessage(telegramId, message);
  } catch (error) {
    console.error('Error sending Telegram message:', error);
  }
}

type InlineButton = { text: string; url?: string; callback_data?: string; web_app?: { url: string } };

/** A message with inline buttons (links, Mini App pages, callbacks). Errors are logged, never thrown. */
export async function sendTelegramButtons(telegramId: string, message: string, rows: InlineButton[][]) {
  try {
    await getBot().api.sendMessage(telegramId, message.slice(0, 4000), {
      reply_markup: { inline_keyboard: rows.filter((r) => r.length) as never },
      link_preview_options: { is_disabled: true },
    });
  } catch (error) {
    console.error('Error sending Telegram message:', error);
  }
}

export async function sendDailyDigest(userId: string) {
  const profile = await getPrisma().profile.findUnique({ where: { userId }, select: { alertFrequency: true, alertThreshold: true } });
  if (profile?.alertFrequency === 'off' || profile?.alertFrequency === 'instant') return;
  await linkApplications(userId).catch(() => []);
  const user = await getPrisma().user.findUnique({
    where: { id: userId },
    include: {
      matches: {
        where: {
          ...notTracked(userId),
          createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          score: { gte: profile?.alertThreshold ?? 70 },
          filtered: false,
        },
        include: { job: { include: { source: true } } },
        orderBy: { score: 'desc' },
        take: 30,
      },
    },
  });

  const fresh = user ? (await dropTracked(userId, user.matches)).slice(0, 10) : [];
  if (!user?.telegramId || fresh.length === 0) return;

  const lines = fresh.map((match) => `${match.score} · ${match.job.title} — ${match.job.company || match.job.source.company}${match.trackerNote ? ` (${match.trackerNote})` : ''}`);
  const base = process.env.NEXT_PUBLIC_APP_URL || '';
  await sendTelegramButtons(
    user.telegramId,
    `${fresh.length} new ${fresh.length === 1 ? 'match' : 'matches'} to look at (~${Math.max(1, Math.round(fresh.length / 3))} min)\n\n${lines.join('\n')}\n\nTap “I’ll apply” on a match — the letter and the apply link come back here.`,
    base ? [[{ text: `Open ${fresh.length} in Jobber`, web_app: { url: `${base}/dashboard/matches` } }]] : [],
  );
}
