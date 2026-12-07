import type { Profile } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { getPrisma } from '@/lib/db/prisma';
import { factLines, MAX_FACTS_CHARS } from '@/lib/profile/facts';
import { LEVELS } from '@/lib/profile/draft';
import { markForRescore, scoringChanged } from '@/lib/search/rescore';
import { rebuildSources } from '@/lib/search/watch';

/** CV and profile writes for agents (MCP). Everything is scoped to one user id. */

export const MAX_CVS = 6;
export const MAX_CV_CHARS = 20_000;
type Fail = { error: string };

/** The profile as get_profile shows it; CVs passed in as they should appear. */
export function profileView<C>(p: Profile, cvs: C[]) {
  return {
    name: p.fullName, location: p.location, country: p.country, targetRoles: p.targetRoles, seniority: p.seniority,
    skills: p.skills, languages: p.languages, factsAboutMe: factLines(p.facts), writingRules: p.writingRules, doNotClaim: p.skillGaps,
    cvs,
  };
}

/** Letters and older paths read profile.cvText when a match has no CV: keep it equal to the oldest CV. */
async function syncLegacyCv(userId: string) {
  const prisma = getPrisma();
  const first = await prisma.cv.findFirst({ where: { userId }, orderBy: { createdAt: 'asc' } });
  await prisma.profile.updateMany({ where: { userId }, data: { cvText: first?.text ?? null, cvFileName: first?.fileName ?? null } });
}

export const CvInput = {
  id: z.string().min(1).optional(),
  label: z.string().trim().min(1).max(40),
  text: z.string().trim().min(1).max(MAX_CV_CHARS),
};

export async function upsertCv(userId: string, input: { id?: string; label: string; text: string }) {
  const prisma = getPrisma();
  const { id, label, text } = input;
  // ponytail: app-level check, no DB unique index; two agents writing the same label at once can both pass.
  const clash = await prisma.cv.findFirst({ where: { userId, label: { equals: label, mode: 'insensitive' }, ...(id ? { NOT: { id } } : {}) }, select: { id: true, label: true } });
  if (clash) return { error: `A CV named "${clash.label}" already exists (id ${clash.id}). Use another label, or pass that id to update it.` } satisfies Fail;

  let cv;
  let changed = true;
  if (id) {
    const current = await prisma.cv.findFirst({ where: { id, userId } });
    if (!current) return { error: 'CV not found' } satisfies Fail;
    changed = current.text !== text;
    // `parsed` was read from the old text; drop it so onboarding doesn't prefill from stale data.
    cv = await prisma.cv.update({ where: { id: current.id }, data: { label, text, ...(changed ? { parsed: Prisma.DbNull } : {}) } });
  } else {
    if ((await prisma.cv.count({ where: { userId } })) >= MAX_CVS) return { error: `Up to ${MAX_CVS} CVs. Delete one first.` } satisfies Fail;
    cv = await prisma.cv.create({ data: { userId, label, text } });
  }
  if (changed) {
    await syncLegacyCv(userId);
    await markForRescore(userId);
  }
  return { created: !id, cv: { id: cv.id, label: cv.label, characters: cv.text.length, updatedAt: cv.updatedAt.toISOString() } };
}

export async function deleteCv(userId: string, id: string) {
  const prisma = getPrisma();
  const cv = await prisma.cv.findFirst({ where: { id, userId }, select: { id: true } });
  if (!cv) return { error: 'CV not found' } satisfies Fail;
  if ((await prisma.cv.count({ where: { userId } })) <= 1) return { error: 'This is the only CV. Add another before deleting it.' } satisfies Fail;
  await prisma.cv.deleteMany({ where: { id, userId } });
  await prisma.jobMatch.updateMany({ where: { userId, cvId: id }, data: { cvId: null } });
  await syncLegacyCv(userId);
  await markForRescore(userId);
  return { deleted: true as const, id };
}

const line = (max: number) => z.string().trim().min(1).max(max).refine((s) => !s.includes('\n'), 'one line per item');
const text = (max: number) => z.string().trim().max(max);

/** update_profile input. Strict: an unknown key is an error, not dropped. */
export const ProfilePatch = z.object({
  name: text(120).optional(),
  location: text(120).optional(),
  country: text(80).optional(),
  seniority: z.enum(LEVELS).optional(),
  targetRoles: z.array(line(100)).max(20).optional(),
  skills: z.array(line(80)).max(100).optional(),
  languages: z.array(line(60)).max(8).optional(),
  factsAboutMe: z.array(line(500)).max(80).refine((a) => a.join('\n').length <= MAX_FACTS_CHARS, `facts total at most ${MAX_FACTS_CHARS} characters`).optional(),
  writingRules: text(20_000).optional(),
  doNotClaim: z.array(line(120)).max(50).optional(),
}).strict();

export async function patchProfile(userId: string, input: z.infer<typeof ProfilePatch>) {
  const prisma = getPrisma();
  const before = await prisma.profile.findUnique({ where: { userId } });
  if (!before) return { error: 'No profile' } satisfies Fail;
  const v = input;
  const orNull = (s: string | undefined) => (s === undefined ? undefined : s || null);
  const patch = Object.fromEntries(Object.entries({
    fullName: orNull(v.name), location: orNull(v.location), country: orNull(v.country), seniority: v.seniority,
    targetRoles: v.targetRoles, skills: v.skills, languages: v.languages, facts: v.factsAboutMe && (v.factsAboutMe.join('\n') || null),
    writingRules: orNull(v.writingRules), skillGaps: v.doNotClaim,
  }).filter(([, x]) => x !== undefined));
  if (!Object.keys(patch).length) return { error: 'Nothing to update: pass at least one field.' } satisfies Fail;

  // Same side effects as the profile form (app/api/profile/route.ts).
  const p = await prisma.profile.update({ where: { userId }, data: patch });
  if (before.onboardedAt) {
    if (('location' in patch && patch.location !== before.location) || ('country' in patch && patch.country !== before.country)) await rebuildSources(userId);
    if (scoringChanged(before as unknown as Record<string, unknown>, patch)) await markForRescore(userId);
  }
  const cvs = await prisma.cv.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, label: true, text: true } });
  return { profile: profileView(p, cvs.map((c) => ({ id: c.id, label: c.label, characters: c.text.length }))) };
}
