import type { ResumeSection, SummaryContent, SkillsContent } from '../../../types/resume';

/** Lightweight markdown → HTML for resume text fields (summary, descriptions, highlights).
 *  Supports: **bold**, `code`, line breaks, and "- item" lists. */
export function md(text: unknown): string {
  if (text == null) return '';
  let s = String(text);
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  if (!s.includes('\n')) return s;
  const lines = s.split('\n');
  let html = '';
  let inList = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (inList) { html += '</ul>'; inList = false; }
      continue;
    }
    const lm = line.match(/^[-–•]\s+(.*)/);
    if (lm) {
      if (!inList) { html += '<ul style="margin:2px 0;padding-left:1.5em;list-style-type:disc">'; inList = true; }
      html += `<li>${lm[1]}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      html += (html && !html.endsWith('>') ? '<br>' : '') + line;
    }
  }
  if (inList) html += '</ul>';
  return html;
}

export function repoStars(count?: number) {
  return typeof count === 'number' && Number.isFinite(count) && count >= 0 ? '★ ' + count.toLocaleString() : null;
}

/** Only work rows with an explicit current flag may supply an otherwise missing end date. */
export function dateRange(item: { startDate?: string; endDate?: string | null; current?: boolean | number }, employmentLanguage?: string) {
  const current = employmentLanguage && (item.current === true || item.current === 1);
  const end = item.endDate || (current ? (employmentLanguage === 'en' ? 'Present' : '至今') : '');
  return [item.startDate, end].filter(Boolean).join(' – ');
}

/** Use the same address for display, navigation, and the code. Never fetch it here. */
export function portfolioLink(input: unknown) {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || /^https?:\/\/[^/?#]*[@<>^|%]/i.test(value)) return null;
    return { href: value, code: url.href.length <= 512 && new TextEncoder().encode(value).length <= 512 };
  } catch {
    return null;
  }
}

/** Profile fields may contain a plain GitHub handle or a domain without a protocol. */
export function profileLink(input: unknown): string {
  const text = typeof input === 'string' ? input.trim() : '';
  const handle = text.replace(/^@/, '');
  if (handle && !handle.startsWith('/') && !/[:@\\\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(handle)) return text;
  return portfolioLink(text)?.href ?? '';
}

/** Join degree and field with separator */
export function degreeField(degree: string, field: string | undefined): string {
  if (!field) return degree;
  return `${degree} - ${field}`;
}

export function isSectionEmpty(section: ResumeSection): boolean {
  const content = section.content as any;
  // Malformed content (null / primitive) — treat as empty rather than throwing
  // on the `'items' in content` check below (issue #87).
  if (!content || typeof content !== 'object') return true;

  if (section.type === 'summary') {
    return !(content as SummaryContent).text;
  }

  if (section.type === 'qr_codes') {
    return !Array.isArray(content.items) || !content.items.some((item: any) => portfolioLink(item?.url));
  }

  if (section.type === 'skills') {
    const categories = (content as SkillsContent).categories;
    return !categories?.length || categories.every((cat) => !cat.skills?.length);
  }

  // work_experience, education, projects, certifications, languages, custom
  if ('items' in content) {
    return !content.items?.length;
  }

  return false;
}
