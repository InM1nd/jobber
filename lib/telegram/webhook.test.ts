import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleTelegramWebhook } from './bot';

const SECRET = 'w'.repeat(40);
const update = (headers: Record<string, string> = {}) =>
  new Request('https://jobber.example/api/telegram', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ update_id: 1, callback_query: { id: 'x', data: 'L:token', from: { id: 336, is_bot: false, first_name: 'A' }, chat_instance: '1' } }),
  });

beforeEach(() => {
  process.env.TELEGRAM_BOT_TOKEN = '123456:TEST-token-not-real';
  // A fake update must never reach the Telegram API or the bot handlers.
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
});
afterEach(() => {
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  vi.restoreAllMocks();
});

describe('Telegram webhook secret', () => {
  it('refuses every update while the secret is not configured', async () => {
    expect((await handleTelegramWebhook(update({ 'x-telegram-bot-api-secret-token': 'anything' }))).status).toBe(503);
    process.env.TELEGRAM_WEBHOOK_SECRET = 'short';
    expect((await handleTelegramWebhook(update({ 'x-telegram-bot-api-secret-token': 'short' }))).status).toBe(503);
  });

  it('rejects updates without the secret header or with a wrong one', async () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = SECRET;
    expect((await handleTelegramWebhook(update())).status).toBe(401);
    expect((await handleTelegramWebhook(update({ 'x-telegram-bot-api-secret-token': `${SECRET}x` }))).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
});
