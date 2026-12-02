import { after, NextResponse } from 'next/server';
import { requireUser, updateApplication } from '@/lib/data/service';
import { linkApplications } from '@/lib/tracker/link';
import { prepareInterview } from '@/lib/tracker/interview-prep';

export const instant = false;
/** Room for the interview prep pack written after the response (owner on Claude). */
export const maxDuration = 120;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const data = body as Record<string, unknown>;
  const updated = await updateApplication(user.id, id, {
    status: data.status ? String(data.status) : undefined,
    notes: data.notes === undefined ? undefined : String(data.notes),
    followUpSent: data.followUpSent === undefined ? undefined : Boolean(data.followUpSent),
    appliedAt: data.appliedAt === undefined ? undefined : data.appliedAt ? String(data.appliedAt) : null,
    followUpAt: data.followUpAt === undefined ? undefined : data.followUpAt ? String(data.followUpAt) : null,
    interviewAt: data.interviewAt === undefined ? undefined : data.interviewAt ? String(data.interviewAt) : null,
    nextAction: data.nextAction === undefined ? undefined : String(data.nextAction).slice(0, 4000),
    priority: data.priority === undefined ? undefined : ['high', 'medium', 'low'].includes(String(data.priority)) ? String(data.priority) : null,
  });

  if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await linkApplications(user.id, { applicationIds: [id] }).catch(() => []);
  // Moved to interview: write the prep pack into the notes once, after answering (lib/tracker/interview-prep.ts).
  if (data.status === 'interview') {
    after(() => prepareInterview(user.id, id).catch((e) => console.warn('interview prep', e instanceof Error ? e.message : e)));
  }
  return NextResponse.json({ application: updated });
}
