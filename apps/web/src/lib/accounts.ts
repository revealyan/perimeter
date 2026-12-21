// Аккаунты пульта (этап 3.5, ЭП-4) — чистые функции: разбор ответов хоста (profileInfo, лимиты, ход входа, проверка
// ключа), подписи и состояния аккаунтов, варианты лимитов и окна, шаблоны ключей, ошибки словами по кодам беты
// (packages/engine-host/src/profileService.ts). Пользуются источник (data/live.ts) и раздел «Аккаунты и модели»
// (views/settings/Accounts.tsx); тесты — без браузера. Секретов здесь нет: ключ приходит параметром и уходит в кадр.
import { profileInfo, usageInfoSchema, type KeyTemplate, type UsageInfo, type UsageWindow } from '@perimeter/protocol';
import { ClientError, type ModelInfo, type ProfileInfo } from './client';

export type { UsageInfo, UsageWindow, KeyTemplate };
/** Возможность хоста в ack на hello (ЭП-4): cmd:profile.* исполняет хост — по ней пульт показывает раздел «Аккаунты и модели». */
export const ACCOUNTS_FEATURE = 'accounts';

/** Правка профиля (cmd:profile.update формы беты): переданные поля; null — «убрать значение» (по умолчанию Claude Code). */
export interface ProfilePatch {
  displayName?: string | null; model?: string | null;
  tasks?: boolean; delegate?: boolean; nativeAgents?: boolean; ultracode?: boolean;
  /** лимит ответа обычно / на xhigh и выше (токены); null — по умолчанию */
  maxOutput?: number | null; maxOutputHigh?: number | null;
  /** окно автокомпакта остальным моделям аккаунта; null — как у Claude Code */
  compactWindow?: number | null;
  /** новый ключ API аккаунта — только запись (env профиля на сервере), обратно не отдаётся */
  apiKey?: string;
}

/** Ответ cmd:profile.check: мини-запрос к API; ошибка API — ok:false со статусом и текстом сервиса. */
export interface KeyCheck { ok: boolean; ms: number; status?: number; message?: string }

export type LoginState = 'starting' | 'waiting' | 'verifying' | 'done' | 'failed' | 'cancelled';
/** Ход входа (event:profile.login, seq 0): rbId — вкладка браузера на сервере; rbError — браузера на сервере нет (сразу запасной путь с кодом). */
export interface LoginEvent { loginId: string; state: LoginState; rbId?: string; url?: string; rbError?: string; profile?: string; email?: string; plan?: string; error?: string }

/** Черновик аккаунта на ключе: шаблон, ключ, адрес (для «Свой адрес»). */
export interface KeyDraft { template: KeyTemplate; apiKey: string; baseUrl?: string; model?: string }
/** Новый аккаунт (cmd:profile.add): имя — слаг, подпись, шаблон, ключ, адрес; model — после добавления правкой (если задан). */
export interface AddDraft { name: string; displayName?: string; template: KeyTemplate; apiKey: string; baseUrl?: string; model?: string }

/** Флаг запуска аккаунта → поле правки профиля (cmd:profile.update): tasks / delegate / nativeAgents / ultracode. */
export function flagPatch(flag: 'tasks' | 'delegate' | 'nativeAgents' | 'ultracode', v: boolean): ProfilePatch {
  return { [flag]: v };
}

// ─── разбор ответов ───

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Сведения аккаунта — одно profileInfo (схема протокола); запись не той формы, но с именем — только имя и строки (список не ронять). */
export function parseProfileInfo(raw: unknown): ProfileInfo | null {
  const p = profileInfo.safeParse(raw);
  if (p.success) return p.data.name !== '' ? (clean(p.data) as ProfileInfo) : null;
  if (!isObj(raw) || typeof raw['name'] !== 'string' || raw['name'] === '') return null;
  const s = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
  const b = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
  return clean({
    name: raw['name'], displayName: s(raw['displayName']), description: s(raw['description']), model: s(raw['model']),
    tasks: b(raw['tasks']), delegate: b(raw['delegate']), nativeAgents: b(raw['nativeAgents']), ultracode: b(raw['ultracode']),
    effortFallback: b(raw['effortFallback']), autoModeServer: b(raw['autoModeServer']),
  });
}

/** Список аккаунтов (event:profiles, cmd:profile.list): битые записи — пропуск. */
export function parseProfileList(raw: unknown): ProfileInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: ProfileInfo[] = [];
  for (const p of raw) { const x = parseProfileInfo(p); if (x) out.push(x); }
  return out;
}

/** Ответ cmd:profile.models: { profile }. */
export function parseProfileOf(d: unknown): ProfileInfo | null { return isObj(d) ? parseProfileInfo(d['profile']) : null; }

/** Лимиты аккаунта (event:usage, cmd:profile.usage → { usage }): по схеме протокола; null — источник не ответил (note рядом). */
export function parseUsage(d: unknown): UsageInfo | null { const r = usageInfoSchema.safeParse(d); return r.success ? clean(r.data) : null; }
export function parseUsageData(d: unknown): { usage: UsageInfo | null; note?: string } {
  if (!isObj(d)) return { usage: null };
  return { usage: parseUsage(d['usage']), ...(typeof d['note'] === 'string' && d['note'] !== '' ? { note: d['note'] } : {}) };
}

const STATES: ReadonlySet<string> = new Set<LoginState>(['starting', 'waiting', 'verifying', 'done', 'failed', 'cancelled']);
/** Ход входа (event:profile.login): loginId и state обязательны; остальное — когда есть. */
export function parseLoginEvent(f: Record<string, unknown>): LoginEvent | null {
  const id = f['loginId']; const st = f['state'];
  if (typeof id !== 'string' || id === '' || typeof st !== 'string' || !STATES.has(st)) return null;
  const s = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
  return clean({ loginId: id, state: st as LoginState, rbId: s(f['rbId']), url: s(f['url']), rbError: s(f['rbError']), profile: s(f['profile']), email: s(f['email']), plan: s(f['plan']), error: s(f['error']) });
}

/** Ответ cmd:profile.check: { ok, ms, status?, message? }. */
export function parseKeyCheck(d: unknown): KeyCheck {
  if (!isObj(d)) return { ok: false, ms: 0, message: 'хост ответил не о том' };
  return { ok: d['ok'] === true, ms: typeof d['ms'] === 'number' ? d['ms'] : 0, ...(typeof d['status'] === 'number' ? { status: d['status'] } : {}), ...(typeof d['message'] === 'string' && d['message'] !== '' ? { message: d['message'] } : {}) };
}

// ─── подписи и состояния ───

/** Подпись профиля: displayName — name (когда отличаются), иначе name. */
export function profileLabel(p: { name: string; displayName?: string }): string {
  return p.displayName !== undefined && p.displayName !== p.name ? `${p.displayName} — ${p.name}` : p.name;
}

/** Какой это аккаунт: подписка Claude (вход в папке), ключ API, шлюз (z.ai и свой адрес) — или только запись реестра без сведений хоста. */
export function accountKind(p: ProfileInfo): 'subscription' | 'key' | 'gateway' | 'unknown' {
  if (p.keyEditable === true) return p.gatewayHost !== undefined ? 'gateway' : 'key';
  if (p.usageSource === 'claude' || p.auth !== undefined) return 'subscription';
  return 'unknown';
}

/** Провайдер второй строкой: z.ai (по адресу или описанию), иной шлюз — адресом, иначе «ключ API». */
export function providerText(p: ProfileInfo): string {
  if (/z\.ai|bigmodel/i.test(`${p.gatewayHost ?? ''}${p.description ?? ''}`)) return 'z.ai';
  if (p.gatewayHost !== undefined) return p.gatewayHost;
  return 'ключ API';
}

/** Вторая строка карточки: провайдер · ключ / вход. */
export function cardSub(p: ProfileInfo): string {
  const kind = accountKind(p);
  if (kind === 'subscription') return ['подписка', p.auth?.loggedIn === false ? 'не вошёл' : p.auth?.email ?? p.auth?.plan ?? null].filter(Boolean).join(' · ');
  if (kind === 'unknown') return p.description ?? 'аккаунт';
  return [providerText(p), p.keyHint ? `ключ ${p.keyHint}` : p.description ?? null].filter(Boolean).join(' · ') || 'аккаунт';
}

export type AccountState = { text: string; tone: 'ok' | 'warn' | 'dim' };
/** Состояние входа / ключа словами: «вошёл · почта», «не вошёл», «ключ …ABCD», «без ключа», «не известно». */
export function accountState(p: ProfileInfo): AccountState {
  const kind = accountKind(p);
  if (kind === 'subscription') {
    if (p.auth?.loggedIn === true) return { text: p.auth.email ?? p.auth.plan ?? 'вошёл', tone: 'ok' };
    if (p.auth?.loggedIn === false) return { text: 'не вошёл', tone: 'warn' };
    return { text: 'вход не проверен', tone: 'dim' };
  }
  if (kind === 'unknown') return { text: 'сведения — от хоста', tone: 'dim' };
  return p.keyHint ? { text: `ключ ${p.keyHint}`, tone: 'ok' } : { text: 'без ключа', tone: 'warn' };
}

/** «1 модель», «2 модели», «5 моделей». */
export function modelsCount(n: number): string {
  const d = n % 10; const dd = n % 100;
  return `${n} ${d === 1 && dd !== 11 ? 'модель' : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'модели' : 'моделей'}`;
}

/** Откуда список моделей аккаунта: вручную (пустой у записи установщика — ещё не получали: «модели не получены») / Claude Code / провайдер; undefined — хост сведений не отдаёт. */
export function sourceText(p: ProfileInfo): string {
  if (p.modelsSource === 'manual') return (p.models ?? []).length === 0 ? 'модели не получены' : 'модели вручную';
  if (p.modelsSource === 'auto') return p.modelsFrom === 'claude-code' ? 'модели из Claude Code' : 'модели от провайдера';
  return 'хост не отдаёт сведения о моделях';
}

/** Подпись модели: label, иначе id (с описанием, когда оно есть и не дублирует). */
export function modelText(m: ModelInfo): string { return m.label ?? m.description ?? m.id; }

/** Тон по заполненности окна: ≥90 — красный, ≥75 — жёлтый. */
export const usageTone = (pct: number): 'err' | 'warn' | 'ok' => (pct >= 90 ? 'err' : pct >= 75 ? 'warn' : 'ok');

/** Короткая подпись окна: «5ч», «нед», «нед·Opus». */
export function shortLabel(w: UsageWindow): string {
  const l = w.label;
  if (/^5 час/.test(l)) return '5ч';
  if (/^неделя$/.test(l)) return 'нед';
  const m = /^неделя · (.+)$/.exec(l);
  if (m) return `нед·${m[1]}`;
  return l;
}

/** «через 2 ч 10 мин» / «через 3 дн. 11 ч» / «скоро» / «» (когда сброс не известен). */
export function resetIn(at: number | undefined, now = Date.now()): string {
  if (at === undefined) return '';
  const ms = at - now;
  if (ms <= 60_000) return 'скоро';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `через ${min} мин`;
  const h = Math.floor(min / 60);
  if (h < 24) return `через ${h} ч${min % 60 ? ` ${min % 60} мин` : ''}`;
  const d = Math.floor(h / 24);
  return `через ${d} дн.${h % 24 && d < 7 ? ` ${h % 24} ч` : ''}`;
}

/** Привычный порядок окон: 5 часов, затем недельные, остальное — как пришло. */
export function orderWindows(ws: UsageWindow[]): UsageWindow[] {
  const rank = (w: UsageWindow) => (/^5 час/i.test(w.label) || w.id === 'five_hour' ? 0 : /^недел/i.test(w.label) || /^seven_day/.test(w.id) ? 1 : 2);
  return ws.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map((x) => x.w);
}

/** Лимиты одной строкой: «5 часов 32% · неделя 71%»; окон нет — заметку источника или «». */
export function usageLine(u: UsageInfo | null | undefined): string {
  if (!u) return '';
  if (u.windows.length === 0) return u.note ?? '';
  return orderWindows(u.windows).map((w) => `${w.label} ${Math.round(w.pct)}%`).join(' · ');
}

export const tokensLabel = (n: number): string => (n % 1000 === 0 ? `${n / 1000}K` : String(n));

export interface LimitOption { value: number | null; label: string }
const OUTPUT_STEPS = [32_000, 64_000, 96_000, 128_000] as const;
const withCurrent = (steps: readonly number[], current: number | undefined): number[] => { const list = [...steps]; if (current !== undefined && !list.includes(current)) list.push(current); return list.sort((a, b) => a - b); };
/** Варианты «лимит ответа обычно»: по умолчанию Claude Code + шаги; нестандартное текущее — тоже в списке. */
export function normalOptions(current: number | undefined): LimitOption[] {
  return [{ value: null, label: 'по умолчанию · 32K' }, ...withCurrent(OUTPUT_STEPS.filter((x) => x > 32_000), current).map((n): LimitOption => ({ value: n, label: tokensLabel(n) }))];
}
/** Варианты «лимит ответа на xhigh и max»: как обычно + шаги. */
export function highOptions(current: number | undefined): LimitOption[] {
  return [{ value: null, label: 'как обычно' }, ...withCurrent(OUTPUT_STEPS.filter((x) => x > 32_000), current).map((n): LimitOption => ({ value: n, label: tokensLabel(n) }))];
}
const COMPACT_STEPS = [200_000, 300_000, 400_000, 500_000, 600_000, 800_000] as const;
/** Варианты окна автокомпакта: «как у Claude Code» + шаги; нестандартное текущее — тоже в списке. */
export function compactOptions(current: number | undefined): LimitOption[] {
  return [{ value: null, label: 'как у Claude Code' }, ...withCurrent(COMPACT_STEPS, current).map((n): LimitOption => ({ value: n, label: tokensLabel(n) }))];
}

// ─── шаблоны ключей и диалог «Добавить аккаунт» ───

/** Шаблон аккаунта на ключе (как KEY_TEMPLATES хоста): вкладка диалога, подпись, имя по умолчанию, адрес, подсказка. */
export interface KeyTemplateDef { id: KeyTemplate; group: 'key' | 'gateway'; label: string; name: string; url?: string; hint: string }
export const KEY_TEMPLATES: ReadonlyArray<KeyTemplateDef> = [
  { id: 'claude-token', group: 'key', label: 'Токен подписки Claude', name: 'claude', hint: 'выпустите командой «claude setup-token» или кнопкой «Получить токен»; живёт около года' },
  { id: 'anthropic', group: 'key', label: 'Anthropic', name: 'api', url: 'api.anthropic.com (по умолчанию)', hint: 'ключ с console.anthropic.com; модели — из Claude Code' },
  { id: 'zai', group: 'gateway', label: 'z.ai GLM', name: 'zai', url: 'https://api.z.ai/api/anthropic', hint: 'ключ со вкладки «Personal Coding Plan»: ключи со «Standard» кодинг-план не берут (429 · 1113)' },
  { id: 'custom', group: 'gateway', label: 'Свой адрес', name: 'gw', hint: 'сервис, совместимый с Anthropic API; модели — у провайдера (/v1/models), не ответит — список Claude Code' },
];
export const templateOf = (id: KeyTemplate): KeyTemplateDef => KEY_TEMPLATES.find((t) => t.id === id) ?? KEY_TEMPLATES[1]!;

/** Имя аккаунта — слаг (латиница, цифры, - _), как в cmd:profile.add. */
export const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** Что не так с именем: словами, null — имя годится (taken — имена занятых аккаунтов или записи с именем). */
export function nameProblem(name: string, taken: Iterable<string | { name: string }>): string | null {
  if (name === '') return 'введите имя аккаунта';
  if (!NAME_RE.test(name)) return 'латиница, цифры, «-» и «_», до 32 знаков, с буквы или цифры';
  const names = new Set([...taken].map((x) => (typeof x === 'string' ? x : x.name)));
  return names.has(name) ? 'такой аккаунт уже есть' : null;
}
/** Ключ годится: 8…500 знаков, без пробелов (как в cmd:profile.add). */
export const keyOk = (k: string): boolean => { const s = k.trim(); return s.length >= 8 && s.length <= 500 && !/\s/.test(s); };
/** Адрес для «Свой адрес»: http(s) до 500 знаков. */
export const urlOk = (u: string): boolean => /^https?:\/\/\S+$/.test(u.trim()) && u.trim().length <= 500;

/** Ход входа — словами для строки статуса диалога (fallback — запасной путь с кодом). */
export function loginText(ev: LoginEvent | null | undefined, fallback: boolean): string {
  if (!ev || ev.state === 'starting') return 'Запускаем вход в Claude Code на сервере…';
  switch (ev.state) {
    case 'waiting': return fallback ? 'Ждём код со страницы Anthropic' : 'Ждём входа — на сервере страница открыта сама; завершится и по коду';
    case 'verifying': return 'Проверяем код…';
    case 'done': return 'Вход выполнен';
    case 'failed': return ev.error || 'вход не удался';
    case 'cancelled': return 'Вход прерван';
  }
}
export const loginBusy = (ev: LoginEvent | null | undefined): boolean => ev === null || ev === undefined || ev.state === 'starting' || ev.state === 'waiting' || ev.state === 'verifying';
export const loginOver = (ev: LoginEvent | null | undefined): boolean => ev !== null && ev !== undefined && (ev.state === 'done' || ev.state === 'failed' || ev.state === 'cancelled');

/** Ключ на проверке не сработал — что случилось и что делать (по статусу и тексту сервиса; как в бете). */
export function checkFail(r: KeyCheck, template: KeyTemplate): { title: string; hint?: string } | null {
  if (r.ok) return null;
  const text = r.message ?? '';
  if (template === 'claude-token') {
    if (r.status === 401 || /OAuth access token is invalid|invalid.*token|401/i.test(text)) return { title: 'Anthropic не принял токен (401)', hint: 'скопируйте токен целиком — sk-ant-oat01-… одной строкой (терминал мог перенести его на две) или выпустите заново: claude setup-token' };
    if (r.status === 403) return { title: 'токен не даёт доступа (403)', hint: 'у подписки нет доступа к Claude Code или токен отозван — выпустите заново' };
    if (r.status === 429) return { title: 'лимит подписки на сейчас исчерпан (429)', hint: 'сам токен рабочий — можно добавлять' };
    return { title: 'Claude Code не смог проверить токен' };
  }
  if (/\b1211\b|unknown model/i.test(text)) return { title: 'z.ai: такой модели нет', hint: 'у аккаунта GLM работают модели GLM (glm-5.3[1m], glm-5.3-flash[1m]); модели Claude шлюз не знает' };
  if (/\b1113\b|insufficient balance|no resource package/i.test(text)) return { title: 'z.ai: у ключа нет пакета', hint: 'ключ не от кодинг-плана или пакет закончился — ключ с вкладки «Personal Coding Plan»' };
  if (r.status === 401 || r.status === 403 || /invalid api key|authentication_error|\bunauthorized\b/i.test(text)) return { title: 'ключ не принят', hint: 'проверьте ключ аккаунта — целиком, без пробелов' };
  if (r.status === 429 || /rate.?limit/i.test(text)) return { title: 'лимит запросов', hint: template !== 'anthropic' ? 'у z.ai так отвечает ключ не от кодинг-плана (код 1113) — проверьте ключ. Или подождите' : 'подождите и повторите' };
  if (r.status === 529 || /overloaded/i.test(text)) return { title: 'серверы модели перегружены', hint: 'Claude Code повторит запрос сам' };
  if (r.status !== undefined && r.status >= 500) return { title: 'ошибка на стороне сервера модели', hint: 'обычно проходит само — повторите чуть позже' };
  return { title: 'ключ не работает' };
}

/** Что стало с процессами аккаунта после смены ключа: env читается при подъёме процесса — спокойные перезапущены, занятые — в конце хода. */
export function restartNote(r: { restarted: number; busy: number }, tail = 'с новым ключом'): string {
  const parts: string[] = [];
  if (r.restarted > 0) parts.push(`перезапущено сессий: ${r.restarted} — следующее сообщение пойдёт уже ${tail}`);
  if (r.busy > 0) parts.push(`заняты ходом или карточкой ещё ${r.busy} — перезапустятся сами в конце хода`);
  return parts.length > 0 ? parts.join(' · ') : `живых сессий нет — следующая запустится уже ${tail}`;
}

// ─── ошибки словами ───

const cap = (s: string): string => (s === '' ? s : s[0]!.toUpperCase() + s.slice(1));
const rightLabel = (right: string): string => (right === 'read' ? 'чтение' : right === 'write' ? 'запись' : right === 'perm' ? 'разрешение' : right === 'admin' ? 'администрирование' : right);

/** Отказ хоста / хаба словами для раздела аккаунтов: по коду — что случилось и что делать; слова сервера — когда они добавляют. */
export function accountError(e: unknown): string {
  if (!(e instanceof ClientError)) return String((e as Error)?.message ?? e);
  const msg = e.message.replace(/^[A-Z_]+: /, '').trim();
  const tail = msg && !msg.endsWith('.') ? `${msg}.` : msg;
  switch (e.code) {
    case 'PROFILE_EXISTS': return /^аккаунт .* уже есть/.test(msg) ? `${cap(msg)}.` : `Такой аккаунт уже есть — выберите другое имя. ${cap(tail)}`.trim();
    // хост сам говорит, сколько сессий держат аккаунт; без его слов — общая фраза
    case 'PROFILE_IN_USE': return msg ? `${cap(msg)}.` : 'У аккаунта есть сессии (архив в том числе) — сначала удалите их или перенесите на другой аккаунт в шапке сессии.';
    case 'PROFILE_ADD_FAILED': case 'PROFILE_UPDATE_FAILED': case 'PROFILE_REMOVE_FAILED': return cap(tail) || 'Не получилось — попробуйте ещё раз.';
    case 'LOGIN_NOT_NEEDED': return 'Этот аккаунт работает по ключу API — входить не нужно.';
    case 'NO_TOKEN': return 'Токен ещё не выпущен — выпуск не завершён или токен уже забрали.';
    // хост уже говорит «список моделей не получен: …» — своими словами, с большой буквы; иное — поясняем
    case 'MODELS_FAILED': return /^список моделей не получен/.test(msg) ? `${cap(msg)}.` : `Список моделей не получен: ${msg || 'провайдер не ответил'}`;
    case 'LOGIN_FAILED': return cap(tail) || 'Вход не удался — начните заново.';
    case 'NO_KEY': return cap(tail) || 'Вставьте ключ API.';
    case 'NO_URL': return 'Для «Свой адрес» нужен адрес API.';
    case 'UNKNOWN_PROFILE': return `Этого аккаунта больше нет — обновите список. ${cap(tail)}`.trim();
    case 'UNSUPPORTED': return 'Хост не управляет аккаунтами: на этом сервере команды аккаунтов выключены или хост старой версии.';
    case 'UNAUTHORIZED': { const r = (e.data as { right?: unknown } | undefined)?.right; return typeof r === 'string' && r ? `Недоступно по правам: устройству не положено право «${rightLabel(r)}» — аккаунты меняет только администратор.` : 'Недоступно по правам: аккаунты меняет только соединение с правом администратора.'; }
    case 'HOST_UNAVAILABLE': return 'Хост движков не подключён — попробуйте позже.';
    case 'HOST_TIMEOUT': return 'Хост не ответил вовремя.';
    case 'TIMEOUT': return 'Сервер не ответил вовремя — связь медленная. Попробуйте ещё раз.';
    case 'CLOSED': return 'Соединение с сервером оборвалось — попробуйте ещё раз.';
    default: return msg || `Ошибка сервера: ${e.code}`;
  }
}
