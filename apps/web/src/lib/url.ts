// Адрес страницы: ?view=session&id=redesign · new · tasks · search · kb · settings&section=envs. По адресу
// открывается состояние (стенд, закладки), при переходах адрес обновляется без перезагрузки.
// Перенос сессий (этап 2, Э2-7): приложение передаёт странице цели — `env` (метка этой среды — подпись «переехала
// из …» на цели) и `targets` (json [{id, name, wsUrl}] — остальные среды v2, до которых окно дотягивается туннелями).
// Проброс портов (этап 3, Э3-4): `bridge` — мост к окну приложения для карточки «Приложение».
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

/** Куда пульт может перенести сессию: среда v2, переданная приложением (параметр targets в адресе страницы). */
export interface TransferTarget { id: string; name: string; wsUrl: string }

/**
 * Цели переноса из адреса страницы: `targets` — json-массив [{id, name, wsUrl}] (ws:// или wss://), битое или
 * чужое — игнорируется; `env` — метка этой среды (для подписи на цели). Без параметров — целей нет (телефон по
 * ключу, стенд без приложения): пункт переноса не показывается.
 */
export function parseTargets(params: URLSearchParams): { env: string | null; targets: TransferTarget[] } {
  const env = params.get('env')?.trim() || null;
  const raw = params.get('targets');
  if (!raw) return { env, targets: [] };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return { env, targets: [] }; }
  if (!Array.isArray(parsed)) return { env, targets: [] };
  const targets: TransferTarget[] = [];
  for (const t of parsed) {
    if (!t || typeof t !== 'object') continue;
    const { id, name, wsUrl } = t as Record<string, unknown>;
    if (typeof id !== 'string' || id === '' || typeof name !== 'string' || name === '' || typeof wsUrl !== 'string' || !/^wss?:\/\/\S+$/.test(wsUrl)) continue;
    if (targets.some((x) => x.id === id)) continue;
    targets.push({ id, name: name.slice(0, 120), wsUrl });
  }
  return { env, targets };
}

/** Мост к окну приложения (Э3-4): 'app' — проброс портов делает окно, среда conn; 'local' — «этот компьютер», адреса открываются напрямую. */
export type BridgeInfo = { kind: 'app'; conn: string } | { kind: 'local' };
/**
 * Мост из адреса страницы: `bridge=1&conn=<id>` (сервер v2 — окно передаёт id открытой среды; без conn — мост есть,
 * среда неизвестна), `bridge=local` («этот компьютер»); иначе — моста нет (телефон по ключу, стенд без приложения).
 */
export function parseBridge(params: URLSearchParams): BridgeInfo | null {
  const b = params.get('bridge');
  if (b === 'local') return { kind: 'local' };
  if (b !== '1') return null;
  const conn = params.get('conn')?.trim() ?? '';
  return { kind: 'app', conn: conn.slice(0, 120) };
}
