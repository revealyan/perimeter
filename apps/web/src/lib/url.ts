// Адрес страницы: ?view=session&id=redesign · new · tasks · search · kb · settings&section=envs. По адресу
// открывается состояние (стенд, закладки), при переходах адрес обновляется без перезагрузки.
import type { Nav } from '../data/types';
import { SECTIONS, type SectionId } from '../data/mock';

export type View =
  | { kind: 'session'; id: string }
  | { kind: 'new' }
  | { kind: 'tasks' }
  | { kind: 'search' }
  | { kind: 'kb' }
  | { kind: 'settings'; section: SectionId };

const SECTIONS_IDS: string[] = SECTIONS.map((s) => s.id);

export function parseView(params: URLSearchParams, fallbackId: string): View {
  switch (params.get('view')) {
    case 'session': return { kind: 'session', id: params.get('id') ?? fallbackId };
    case 'new': return { kind: 'new' };
    case 'tasks': return { kind: 'tasks' };
    case 'search': return { kind: 'search' };
    case 'kb': return { kind: 'kb' };
    case 'settings': {
      const s = params.get('section') ?? '';
      return { kind: 'settings', section: (SECTIONS_IDS.includes(s) ? s : 'general') as SectionId };
    }
    default: return { kind: 'session', id: fallbackId };
  }
}

export function viewParams(v: View): Record<string, string> {
  switch (v.kind) {
    case 'session': return v.id ? { view: 'session', id: v.id } : { view: 'session' };
    case 'settings': return { view: 'settings', section: v.section };
    default: return { view: v.kind };
  }
}

/** Какой раздел сайдбара подсвечен; у сессии и настроек — никакой (в настройках подсвечен раздел). */
export function navOf(v: View): Nav | null {
  return v.kind === 'session' || v.kind === 'settings' ? null : v.kind;
}
