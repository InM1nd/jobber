export function splitList(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function formatMoney(amount?: number | null, currency = 'EUR'): string | null {
  if (amount == null) return null;
  return new Intl.NumberFormat('en-IE', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatSalaryRange(
  min?: number | null,
  max?: number | null,
  currency = 'EUR',
): string | null {
  const left = formatMoney(min, currency);
  const right = formatMoney(max, currency);
  if (left && right) return `${left}–${right}`;
  if (left) return `from ${left}`;
  if (right) return `up to ${right}`;
  return null;
}

/** "today", "yesterday", "3d ago", "3w ago", "2mo ago". */
export function ago(iso: string | null | undefined, now = Date.now()): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  const d = Math.max(0, Math.floor((now - t) / 864e5));
  if (d === 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d}d ago`;
  if (d < 60) return `${Math.floor(d / 7)}w ago`;
  return `${Math.floor(d / 30)}mo ago`;
}

/** "seen today · posted 12d ago": last seen on a board (Job.updatedAt), posted (postedAt, else first stored). */
export function seenPosted(job: { seenAt?: string | null; postedAt?: string | null; firstSeenAt?: string | null }, now = Date.now()): string | null {
  const seen = ago(job.seenAt, now);
  const posted = ago(job.postedAt || job.firstSeenAt, now);
  return [seen && `seen ${seen}`, posted && `posted ${posted}`].filter(Boolean).join(' · ') || null;
}
