export interface CaseNotesRecord {
  seedKey: string;
  notes: string;
  hiddenUrls: string[];
  pinnedUrls: string[];
  tags: string[];
  updatedAt: string;
}

const STORAGE_KEY = 'person_trace_case_notes_v1';

export function normalizeSourceUrlKey(urlStr?: string | null): string {
  if (!urlStr || typeof urlStr !== 'string') return '';
  return urlStr.trim().toLowerCase().replace(/\/+$/, '');
}

export function normalizeCaseTag(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/[^a-z0-9 _-]+/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 24);
}

export function loadAllCaseNotes(): Record<string, CaseNotesRecord> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, CaseNotesRecord> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Partial<CaseNotesRecord>;
      clean[k] = {
        seedKey: typeof rec.seedKey === 'string' ? rec.seedKey : k,
        notes: typeof rec.notes === 'string' ? rec.notes : '',
        hiddenUrls: Array.isArray(rec.hiddenUrls)
          ? rec.hiddenUrls.filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
          : [],
        pinnedUrls: Array.isArray(rec.pinnedUrls)
          ? rec.pinnedUrls.filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
          : [],
        tags: Array.isArray(rec.tags)
          ? Array.from(new Set(rec.tags.map(normalizeCaseTag).filter(Boolean))).slice(0, 8)
          : [],
        updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
      };
    }
    return clean;
  } catch {
    return {};
  }
}

export function getCaseNotes(seedKey: string): CaseNotesRecord {
  if (!seedKey) {
    return {
      seedKey: '',
      notes: '',
      hiddenUrls: [],
      pinnedUrls: [],
      tags: [],
      updatedAt: new Date().toISOString(),
    };
  }
  const all = loadAllCaseNotes();
  return (
    all[seedKey] || {
      seedKey,
      notes: '',
      hiddenUrls: [],
      pinnedUrls: [],
      tags: [],
      updatedAt: new Date().toISOString(),
    }
  );
}

export function saveCaseNotes(record: CaseNotesRecord): CaseNotesRecord {
  const next: CaseNotesRecord = {
    seedKey: record.seedKey,
    notes: record.notes.slice(0, 8000),
    hiddenUrls: Array.from(new Set(record.hiddenUrls.map(normalizeSourceUrlKey).filter(Boolean))),
    pinnedUrls: Array.from(new Set(record.pinnedUrls.map(normalizeSourceUrlKey).filter(Boolean))),
    tags: Array.from(new Set((record.tags || []).map(normalizeCaseTag).filter(Boolean))).slice(0, 8),
    updatedAt: new Date().toISOString(),
  };
  if (typeof window !== 'undefined' && window.localStorage && next.seedKey) {
    try {
      const all = loadAllCaseNotes();
      all[next.seedKey] = next;
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
      // ignore quota errors
    }
  }
  return next;
}

export function toggleUrlInList(list: string[], url: string): string[] {
  const key = normalizeSourceUrlKey(url);
  if (!key) return list;
  const set = new Set(list.map(normalizeSourceUrlKey).filter(Boolean));
  if (set.has(key)) {
    set.delete(key);
  } else {
    set.add(key);
  }
  return Array.from(set);
}
