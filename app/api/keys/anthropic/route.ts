import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/data/service';
import { anthropicKeyInfo, deleteAnthropicKey, saveAnthropicKey } from '@/lib/data/keys';
import { checkAnthropicKey } from '@/lib/ai/claude';
import { isDemoMode } from '@/lib/demo/mode';

export const instant = false;

export async function GET() {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  return NextResponse.json({ key: await anthropicKeyInfo(user.id) });
}

/** {key} → check it with Anthropic (models.list, free) and store it encrypted. The key never goes back to the browser. */
export async function POST(request: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  if (isDemoMode()) return NextResponse.json({ error: 'Needs the database' }, { status: 503 });
  const { key } = (await request.json().catch(() => ({}))) as { key?: string };
  const clean = String(key || '').trim();
  if (!/^sk-ant-[\w-]{20,200}$/.test(clean)) {
    return NextResponse.json({ error: 'That doesn’t look like an Anthropic key. It starts with “sk-ant-”.' }, { status: 400 });
  }
  if (!(await checkAnthropicKey(clean))) {
    return NextResponse.json({ error: 'Anthropic didn’t accept this key. Copy it again from the Claude Console (no spaces).' }, { status: 400 });
  }
  await saveAnthropicKey(user.id, clean);
  return NextResponse.json({ key: await anthropicKeyInfo(user.id) });
}

export async function DELETE() {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  if (!isDemoMode()) await deleteAnthropicKey(user.id);
  return NextResponse.json({ key: null });
}
