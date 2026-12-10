import { stripInvisible } from '@/lib/jobs/posting-guard';

/** Elements styled so a reader can't see them: their text is hidden from people, so it must not reach a model either. */
const HIDDEN_ELEMENT = /<(\w+)\b[^>]*\bstyle\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d]*[1-9])|opacity\s*:\s*0(?![.\d]*[1-9]))[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/gi;

export function stripHtml(html: string): string {
  return stripInvisible(html)
    .replace(HIDDEN_ELEMENT, ' ')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&') // last: "&amp;lt;" must stay "&lt;"
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function looksRemote(value?: string | null): boolean {
  if (!value) return false;
  return /remote|anywhere|distributed|work from home/i.test(value);
}
