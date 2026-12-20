// Уведомления пульта (Э3-7c): кадры хаба → сигналы; правила (тексты как в бете, «не перед глазами», настройки,
// остановленный человеком — молча); дедуп по requestId и seq; каналы — окно по мосту в приложении, Notification API
// вне приложения, тост всегда; разрешение браузера словами.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserNotify, browserPermission, createNotifier, decide, firstWords, permissionText, SEEN_MAX, signalOf, type Decision, type NotifyCtx, type NotifyPrefs, type Signal } from './notify';

const ON: NotifyPrefs = { notifyTurn: true, notifyPermission: true, notifyOnlyAway: true };
const away = (open: string | null = 'other'): NotifyCtx => ({ hidden: false, focused: true, openSessionId: open, nameOf: (id) => (id === 's1' ? 'редизайн клиента' : 'сессия'), resultText: (id) => (id === 's1' ? 'Проверил карточки, всё сошлось.\n\nВторой абзац' : undefined) });

describe('кадр хаба → сигнал', () => {
  it('turn.result: успех по подтипу success/completed, иначе ошибка с текстом результата; interrupted — остановлен человеком', () => {
    expect(signalOf({ type: 'event:turn.result', sessionId: 's1', seq: 12, subtype: 'success', numTurns: 2 })).toEqual({ kind: 'turn', sessionId: 's1', seq: 12, ok: true, interrupted: false });
    expect(signalOf({ type: 'event:turn.result', sessionId: 's1', seq: 13, subtype: 'completed' })).toMatchObject({ ok: true });
    expect(signalOf({ type: 'event:turn.result', sessionId: 's1', seq: 14, subtype: 'error_max_turns', isError: true, result: 'ход упёрся в лимит шагов' })).toEqual({ kind: 'turn', sessionId: 's1', seq: 14, ok: false, interrupted: false, error: 'ход упёрся в лимит шагов' });
    expect(signalOf({ type: 'event:turn.result', sessionId: 's1', seq: 15, subtype: 'success', isError: true })).toMatchObject({ ok: false });
    expect(signalOf({ type: 'event:turn.result', sessionId: 's1', seq: 16, subtype: 'error_during_execution', interrupted: true, is_error: true, result: 'interrupted by user' })).toMatchObject({ ok: false, interrupted: true, error: 'interrupted by user' });
    expect(signalOf({ type: 'event:turn.result', sessionId: 's1', seq: 17, subtype: 'success', result: 'текст ответа' })).toEqual({ kind: 'turn', sessionId: 's1', seq: 17, ok: true, interrupted: false });
  });
  it('permission.request: requestId обязателен, инструмент и вопрос агента; event:error — только ENGINE_*; без sessionId и прочее — null', () => {
    expect(signalOf({ type: 'event:permission.request', sessionId: 's1', seq: 3, requestId: 'r1', toolName: 'Bash', input: { command: 'ls' } })).toEqual({ kind: 'permission', sessionId: 's1', seq: 3, requestId: 'r1', toolName: 'Bash', question: false });
    expect(signalOf({ type: 'event:permission.request', sessionId: 's1', seq: 4, requestId: 'r2', toolName: 'Edit', questions: [{ question: 'Как?' }] })).toMatchObject({ kind: 'permission', requestId: 'r2', question: true });
    expect(signalOf({ type: 'event:permission.request', sessionId: 's1', seq: 5, toolName: 'Bash' })).toBeNull();
    expect(signalOf({ type: 'event:error', sessionId: 's1', seq: 9, code: 'ENGINE_EXIT', message: 'поток claude завершился' })).toEqual({ kind: 'engine', sessionId: 's1', seq: 9, message: 'поток claude завершился' });
    expect(signalOf({ type: 'event:error', sessionId: 's1', seq: 10, code: 'RESYNC_NEEDED', message: 'x' })).toBeNull();
    expect(signalOf({ type: 'event:error', sessionId: 's1', seq: 11, code: 'FRAME_SCHEMA', message: 'x' })).toBeNull();
    expect(signalOf({ type: 'event:session.state', state: 'idle' })).toBeNull();
    expect(signalOf({ type: 'event:feed.item', item: {} })).toBeNull();
    expect(signalOf({ type: 'hello' })).toBeNull();
  });
});

describe('правила: decide(сигнал, контекст, настройки)', () => {
  const turn = (ok = true, extra: Partial<Extract<Signal, { kind: 'turn' }>> = {}): Signal => ({ kind: 'turn', sessionId: 's1', seq: 20, ok, interrupted: false, ...extra });
  const perm = (extra: Partial<Extract<Signal, { kind: 'permission' }>> = {}): Signal => ({ kind: 'permission', sessionId: 's1', seq: 21, requestId: 'req-1', toolName: 'Bash', question: false, ...extra });

  it('тексты как в бете: «perimeter · <сессия>» / «ход завершён» (+ первые слова итога одной строкой) / «ход прерван · ошибка» / «ждёт разрешения: <инструмент>» / «агент задал вопрос»', () => {
    const done = decide(turn(), away(), ON)!;
    expect(done).toMatchObject({ kind: 'turn', key: 's1:20', other: true, title: 'perimeter · редизайн клиента', body: 'ход завершён · Проверил карточки, всё сошлось. Второй абзац', toast: 'Ход завершён · редизайн клиента', icon: 'check' });
    expect(decide(turn(false, { error: 'Ход упёрся в лимит шагов' }), away(), ON)).toMatchObject({ body: 'ход прерван · Ход упёрся в лимит шагов', toast: 'Ход прерван · редизайн клиента', icon: 'warn' });
    expect(decide(turn(false), away(), ON)).toMatchObject({ body: 'ход прерван' });
    expect(decide(perm(), away(), ON)).toMatchObject({ kind: 'permission', key: 'p:req-1', body: 'ждёт разрешения: Bash', toast: 'Ждёт разрешения: Bash · редизайн клиента', icon: 'bell' });
    expect(decide(perm({ question: true, toolName: '' }), away(), ON)).toMatchObject({ body: 'агент задал вопрос', toast: 'Агент задал вопрос · редизайн клиента' });
    expect(decide(perm({ toolName: '' }), away(), ON)).toMatchObject({ body: 'ждёт разрешения', toast: 'Ждёт разрешения · редизайн клиента' });
    expect(decide({ kind: 'engine', sessionId: 's1', seq: 22, message: 'поток claude завершился' }, away(), ON)).toMatchObject({ kind: 'engine', key: 's1:e22', body: 'движок сессии остановлен · поток claude завершился', toast: 'Движок остановлен · редизайн клиента', icon: 'warn' });
    // сессии нет в списке — «сессия»; лента чужой сессии неизвестна — без первых слов
    expect(decide({ ...turn(), sessionId: 'zzz' }, away(), ON)).toMatchObject({ title: 'perimeter · сессия', body: 'ход завершён', toast: 'Ход завершён · сессия' });
    expect(firstWords('  много   слов\n\nабзац ')).toBe('много слов абзац');
    expect(firstWords('а'.repeat(100), 10)).toBe(`${'а'.repeat(9)}…`);
  });

  it('открыта та же сессия: тост без имени и без «Открыть» (other false)', () => {
    expect(decide(turn(), away('s1'), ON)).toMatchObject({ other: false, toast: 'Ход завершён', body: 'ход завершён · Проверил карточки, всё сошлось. Второй абзац' });
    expect(decide(perm(), away('s1'), ON)).toMatchObject({ other: false, toast: 'Ждёт разрешения: Bash' });
  });

  it('«только когда пульт не перед глазами» (по умолчанию): скрытая вкладка, без фокуса или другая сессия — уведомление; своя сессия в фокусе — только тост; настройка выключена — уведомление всегда', () => {
    const looking = { ...away('s1'), hidden: false, focused: true };
    expect(decide(turn(), looking, ON)).toMatchObject({ notify: false });
    expect(decide(turn(), { ...looking, hidden: true }, ON)).toMatchObject({ notify: true });
    expect(decide(turn(), { ...looking, focused: false }, ON)).toMatchObject({ notify: true });
    expect(decide(turn(), { ...looking, openSessionId: 'other' }, ON)).toMatchObject({ notify: true });
    expect(decide(turn(), { ...looking, openSessionId: null }, ON)).toMatchObject({ notify: true });
    const always: NotifyPrefs = { ...ON, notifyOnlyAway: false };
    expect(decide(turn(), looking, always)).toMatchObject({ notify: true });
    expect(decide(perm(), looking, always)).toMatchObject({ notify: true });
  });

  it('настройки: вид выключен — null (ни тоста, ни уведомления); ход, остановленный человеком, — молча при любых настройках', () => {
    expect(decide(turn(), away(), { ...ON, notifyTurn: false })).toBeNull();
    expect(decide(perm(), away(), { ...ON, notifyTurn: false })).not.toBeNull();
    expect(decide(perm(), away(), { ...ON, notifyPermission: false })).toBeNull();
    expect(decide(turn(), away(), { ...ON, notifyPermission: false })).not.toBeNull();
    expect(decide({ kind: 'engine', sessionId: 's1', seq: 1, message: '' }, away(), { ...ON, notifyTurn: false })).toBeNull();
    expect(decide({ kind: 'engine', sessionId: 's1', seq: 1, message: '' }, away(), ON)).toMatchObject({ body: 'движок сессии остановлен', toast: 'Движок остановлен · редизайн клиента' });
    expect(decide(turn(true, { interrupted: true }), away(), { ...ON, notifyOnlyAway: false })).toBeNull();
  });
});

describe('правила + дедуп + каналы (createNotifier)', () => {
  const mk = (o: { inApp?: boolean; prefs?: NotifyPrefs; ctx?: NotifyCtx; browser?: boolean } = {}) => {
    const toast = vi.fn();
    const appNotify = vi.fn(async () => true);
    const browserNotifyFn = vi.fn(() => o.browser ?? false);
    const n = createNotifier({ prefs: () => o.prefs ?? ON, ctx: () => o.ctx ?? away(), toast, inApp: () => o.inApp ?? false, appNotify, browserNotify: browserNotifyFn });
    return { n, toast, appNotify, browserNotify: browserNotifyFn };
  };
  const perm = (requestId: string): Signal => ({ kind: 'permission', sessionId: 's1', seq: 5, requestId, toolName: 'Edit', question: false });

  it('в приложении: тост + окну по мосту с заголовком и текстом беты; браузерное API не зовётся', async () => {
    const { n, toast, appNotify, browserNotify } = mk({ inApp: true });
    const d = await n.handle(perm('r1'));
    expect(d).toMatchObject({ kind: 'permission', notify: true });
    expect(toast).toHaveBeenCalledWith(d);
    expect(appNotify).toHaveBeenCalledWith('perimeter · редизайн клиента', 'ждёт разрешения: Edit');
    expect(browserNotify).not.toHaveBeenCalled();
  });
  it('вне приложения: тост + Notification API (без разрешения — false, только тост); «не перед глазами» выключено правилом — уведомления нет, тост есть', async () => {
    const { n, toast, appNotify, browserNotify } = mk({ browser: true });
    await n.handle(perm('r1'));
    expect(browserNotify).toHaveBeenCalledWith('perimeter · редизайн клиента', 'ждёт разрешения: Edit');
    expect(appNotify).not.toHaveBeenCalled();
    const denied = mk();
    expect(await denied.n.handle(perm('r1'))).toMatchObject({ notify: true });
    expect(denied.browserNotify).toHaveBeenCalledTimes(1);
    const looking = mk({ browser: true, ctx: away('s1') });
    expect(await looking.n.handle(perm('r1'))).toMatchObject({ notify: false });
    expect(looking.browserNotify).not.toHaveBeenCalled();
    expect(looking.toast).toHaveBeenCalledTimes(1);
  });
  it('дедуп: перевыпущенная карточка (тот же requestId, новый seq) — без второго тоста и уведомления; другой requestId — новое; итог хода — по sessionId:seq', async () => {
    const { n, toast, browserNotify } = mk({ browser: true });
    await n.handle(perm('r1'));
    expect(await n.handle({ ...perm('r1'), seq: 90 })).toBeNull();
    await n.handle(perm('r2'));
    expect(toast).toHaveBeenCalledTimes(2);
    await n.handle({ kind: 'turn', sessionId: 's1', seq: 7, ok: true, interrupted: false });
    expect(await n.handle({ kind: 'turn', sessionId: 's1', seq: 7, ok: true, interrupted: false })).toBeNull();
    await n.handle({ kind: 'turn', sessionId: 's1', seq: 8, ok: true, interrupted: false });
    expect(toast).toHaveBeenCalledTimes(4);
    expect(browserNotify).toHaveBeenCalledTimes(4);
    expect(n.seen('p:r1')).toBe(true);
    expect(n.seen('p:r9')).toBe(false);
  });
  it('память ключей ограничена: старые карточки вытесняются', async () => {
    const { n } = mk();
    const small = createNotifier({ prefs: () => ON, ctx: () => away(), toast: () => undefined, inApp: () => false, appNotify: async () => true, browserNotify: () => false }, { seenMax: 2 });
    await small.handle(perm('a'));
    await small.handle(perm('b'));
    await small.handle(perm('c'));
    expect(small.seen('p:a')).toBe(false);
    expect(small.seen('p:b')).toBe(true);
    expect(small.seen('p:c')).toBe(true);
    expect(SEEN_MAX).toBeGreaterThan(100);
  });
  it('вид выключен и остановленный ход — null без тоста', async () => {
    const { n, toast } = mk({ prefs: { ...ON, notifyTurn: false } });
    expect(await n.handle({ kind: 'turn', sessionId: 's1', seq: 1, ok: true, interrupted: false })).toBeNull();
    const on = mk();
    expect(await on.n.handle({ kind: 'turn', sessionId: 's1', seq: 1, ok: false, interrupted: true })).toBeNull();
    expect(toast).not.toHaveBeenCalled();
    expect(on.toast).not.toHaveBeenCalled();
  });
});

describe('браузерное разрешение', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('browserPermission / permissionText словами; browserNotify — только с разрешением и без падения', () => {
    vi.stubGlobal('Notification', undefined);
    expect(browserPermission()).toBe('unsupported');
    expect(permissionText('unsupported', false)).toContain('не умеет');
    expect(permissionText('granted', true)).toContain('окно');
    expect(permissionText('granted', false)).toBe('разрешены');
    expect(permissionText('denied', false)).toContain('запрещены');
    expect(permissionText('default', false)).toContain('не разрешены');
    expect(browserNotify('t', 'b')).toBe(false);
    const made: unknown[] = [];
    vi.stubGlobal('Notification', class { static permission = 'default'; constructor(t: string, o: { body: string }) { made.push([t, o.body]); } });
    expect(browserPermission()).toBe('default');
    expect(browserNotify('t', 'b')).toBe(false);
    (Notification as unknown as { permission: string }).permission = 'granted';
    expect(browserNotify('t', 'b')).toBe(true);
    expect(made).toEqual([['t', 'b']]);
    vi.stubGlobal('Notification', class { static permission = 'granted'; constructor() { throw new Error('SecurityError'); } });
    expect(browserNotify('t', 'b')).toBe(false);
  });
});
