import { gemini, type GeminiOptions } from './gemini';
import { takeShared } from './budget';
import { addUsage, assertQuota } from './quota';
import type { AiKind } from './limiter';
import { getGeminiKey } from '@/lib/data/keys';
import { claude, claudeFor, ClaudeUnavailableError } from './claude';

export type RunAiOptions = Omit<GeminiOptions, 'apiKey' | 'onRequest'> & {
  onboarding?: boolean;
  /** JSON schema for Claude's structured output (owner only); Gemini still gets `json`. */
  schema?: Record<string, unknown>;
  /** Claude web search (owner only), up to this many searches; Gemini answers without it. */
  webSearch?: number;
  /** Claude or nothing: throws ClaudeUnavailableError instead of falling back (work that needs web search). */
  requireClaude?: boolean;
};

/**
 * The one entry point for AI work done for a user.
 * - The owner with ANTHROPIC_API_KEY: Claude (lib/ai/claude.ts) — scoring and parsing on the score model,
 *   writing on the write model. Any Claude failure falls back to the Gemini path below.
 * - Uses the user's own Gemini key when they added one (their quota, bigger limits).
 * - Otherwise the shared key: per-user daily limits + the project-wide daily budget.
 */
export async function runAi(userId: string, kind: AiKind, prompt: string, opts: RunAiOptions) {
  const { onboarding, schema, webSearch, requireClaude, ...rest } = opts;
  const onClaude = await claudeFor(userId);
  if (requireClaude && !onClaude) throw new ClaudeUnavailableError('Claude is not available for this user');
  if (onClaude) {
    try {
      const text = await claude(prompt, {
        purpose: kind === 'write' ? 'write' : 'score',
        system: rest.system,
        maxTokens: rest.maxTokens,
        schema,
        webSearch,
        moreEffort: rest.tier === 'verify',
        label: kind,
      });
      await addUsage(userId, kind, 1);
      return text;
    } catch (error) {
      if (!(error instanceof ClaudeUnavailableError) || requireClaude) throw error;
      console.warn(`runAi: ${error.message}; using Gemini`);
    }
  }
  const own = await getGeminiKey(userId);
  await assertQuota(userId, kind, Boolean(own));
  const text = await gemini(prompt, {
    ...rest,
    apiKey: own || undefined,
    onRequest: own ? undefined : (model, keyIndex) => takeShared(model, Boolean(onboarding), keyIndex),
  });
  await addUsage(userId, kind, 1);
  return text;
}
