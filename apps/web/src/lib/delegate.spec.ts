// Делегирование в пульте (ЭП-2): аргументы вызова delegate_to_agent, id воркера из слов результата, живая фаза воркера
// по состоянию его сессии, разбор итога воркера — внутренней реплики родителю в форме хоста (workerDoneText), подписи.
import { describe, expect, it } from 'vitest';
import type { SessionRow } from '../data/types';
import { accountLabel, branchOf, canStop, contentText, delegateArgsOf, delegatePhase, delegateWorkerId, DELEGATE_MODES, modeLabel, parseWorkerResult, phaseLabel, workerResultTitle } from './delegate';

const W = 'a1b2c3d4-1111-4222-8333-444455556666';
const row = (hubState: string, extra: Partial<SessionRow> = {}): SessionRow => ({ id: W, name: 'ремонт', env: 'vps', model: '', time: '', state: 'idle', hubState, project: null, ...extra });

describe('делегирование: вызов инструмента', () => {
  it('аргументы: имя воркера (нет — «сабагент»), аккаунт (нет — как у родителя), задача; id воркера — из слов результата', () => {
    expect(delegateArgsOf({ name: 'ремонт', account: 'zai', prompt: 'сделай обзор' })).toEqual({ name: 'ремонт', account: 'zai', prompt: 'сделай обзор' });
    expect(delegateArgsOf({ prompt: 'обзор' })).toEqual({ name: 'сабагент', prompt: 'обзор' });
    expect(delegateArgsOf({ name: '  ', account: '', prompt: '' })).toEqual({ name: 'сабагент', prompt: '' });
    expect(delegateArgsOf(undefined)).toEqual({ name: 'сабагент', prompt: '' });
    expect(delegateWorkerId(`Воркер «ремонт» запущен под аккаунтом этой сессии — вне git — сессия ${W}. Не жди его`)).toBe(W);
    expect(delegateWorkerId('Воркер запущен — сессии нет')).toBeUndefined();
    expect(delegateWorkerId('сессия not-a-uuid')).toBeUndefined();
    // текст результата MCP (content-блоки CallToolResult), строка, вложенный content
    expect(contentText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'image', data: 'x' }] })).toBe('a\n\nb');
    expect(contentText([{ type: 'text', text: 'a' }])).toBe('a');
    expect(contentText('строка')).toBe('строка');
    expect(contentText({ stdout: 'x' })).toBe('');
  });

  it('фаза воркера: вызов идёт — starting; отказ — refused; итог пришёл — answered; упал / идёт / ждёт / остановлен / спокоен — по состоянию хаба; воркера нет в списке — по итогу', () => {
    expect(delegatePhase('running', undefined, false)).toBe('starting');
    expect(delegatePhase('error', undefined, false)).toBe('refused');
    expect(delegatePhase('error', row('working'), false)).toBe('refused');
    expect(delegatePhase('done', row('working'), true)).toBe('answered');
    expect(delegatePhase('done', row('dead'), true)).toBe('answered');
    expect(delegatePhase('done', row('interrupted'), true)).toBe('stopped'); // «Стоп»: хост закрыл ход пустым итогом
    expect(delegatePhase('done', undefined, true)).toBe('answered');
    expect(delegatePhase('done', undefined, false)).toBe('idle');
    for (const st of ['error', 'dead']) expect(delegatePhase('done', row(st), false)).toBe('down');
    for (const st of ['creating', 'initializing', 'working']) expect(delegatePhase('done', row(st), false)).toBe('running');
    for (const st of ['waiting_permission', 'waiting_input']) expect(delegatePhase('done', row(st), false)).toBe('waiting');
    expect(delegatePhase('done', row('interrupted'), false)).toBe('stopped');
    expect(delegatePhase('done', row('idle'), false)).toBe('idle');
    expect(phaseLabel('starting')).toBe('запускает…');
    expect(phaseLabel('refused')).toBe('не запущен');
    expect(phaseLabel('running')).toBe('идёт');
    expect(phaseLabel('waiting')).toBe('ждёт разрешения');
    expect(phaseLabel('answered')).toBe('ответил');
    expect(phaseLabel('stopped')).toBe('остановлен');
    expect(phaseLabel('idle')).toBe('спокоен');
    expect(phaseLabel('idle', true)).toBe('удалён');
    expect(phaseLabel('down')).toBe('упал');
    expect(canStop('running')).toBe(true);
    expect(canStop('waiting')).toBe(true);
    expect(canStop('answered')).toBe(false);
    expect(canStop('starting')).toBe(false);
  });
});

describe('делегирование: итог воркера из внутренней реплики', () => {
  it('шапка «[воркер «имя» · аккаунт · N с · ходов K · сессия id]», текст и сводка правок с веткой; аккаунт с « · » разбирается справа', () => {
    const text = `[воркер «ремонт» · z.ai · GLM — zai · 42 с · ходов 3 · сессия ${W}]\nОбзор готов: три файла, два замечания.\n\nВетка чистая.\nПравки воркера: 2 файла (3 insertions(+), 1 deletion(-)) в ветке perimeter/w-a1b2c3d4 — забрать в проект: git merge perimeter/w-a1b2c3d4`;
    expect(parseWorkerResult(text)).toEqual({
      name: 'ремонт', account: 'z.ai · GLM — zai', secs: 42, turns: 3, workerId: W,
      text: 'Обзор готов: три файла, два замечания.\n\nВетка чистая.',
      changes: { summary: 'Правки воркера: 2 файла (3 insertions(+), 1 deletion(-)) в ветке perimeter/w-a1b2c3d4 — забрать в проект: git merge perimeter/w-a1b2c3d4', branch: 'perimeter/w-a1b2c3d4' },
    });
    // без ходов и правок (read-only вне git), аккаунт один
    expect(parseWorkerResult(`[воркер «сабагент» · yan · 7 с · сессия ${W}]\nответ 0 на «обзор»`)).toEqual({ name: 'сабагент', account: 'yan', secs: 7, workerId: W, text: 'ответ 0 на «обзор»' });
    expect(parseWorkerResult(`[воркер «x» · аккаунт службы · 3 с · ходов 1 · сессия ${W}]\nитог`)).toEqual({ name: 'x', account: 'аккаунт службы', secs: 3, turns: 1, workerId: W, text: 'итог' });
  });

  it('упал / остановлен до завершения хода — failed; «работает дольше обычного» — pending; не формат воркера — null', () => {
    const failed = parseWorkerResult(`[воркер «ремонт» · yan · 12 с · сессия ${W}]\nворкер упал: ENGINE_EXIT: процесс умер`);
    expect(failed).toMatchObject({ failed: true, text: 'воркер упал: ENGINE_EXIT: процесс умер' });
    expect('secs' in failed! && (failed as { turns?: number }).turns).toBeUndefined();
    expect(parseWorkerResult(`[воркер «ремонт» · yan · 3 с · сессия ${W}]\nворкер остановлен до завершения хода`)).toMatchObject({ failed: true });
    const slow = parseWorkerResult(`[воркер «ремонт» · yan · 7200 с · сессия ${W}]\nВоркер работает дольше обычного — не перезапускай задачу без нужды; следи за его лентой.`)!;
    expect(slow).toMatchObject({ pending: true });
    expect('failed' in slow).toBe(false);
    const aborted = parseWorkerResult(`[воркер «ремонт» · yan · 1 с · сессия ${W}]\nОжидание прервано — воркер продолжает в своей сессии.`)!;
    expect('failed' in aborted).toBe(false);
    expect('pending' in aborted).toBe(false);
    expect(parseWorkerResult('привет')).toBeNull();
    expect(parseWorkerResult('[воркер «x» · yan] без переноса')).toBeNull();
    // пустой итог (ход остановлен): шапка и ничего после — перенос необязателен
    expect(parseWorkerResult(`[воркер «долгий» · yan · 1 с · ходов 1 · сессия ${W}]`)).toEqual({ name: 'долгий', account: 'yan', secs: 1, turns: 1, workerId: W, text: '' });
    expect(parseWorkerResult(`[сабагент «x» · yan · 1 с · сессия ${W}]\nитог`)).toBeNull();
    expect(branchOf('Правки воркера: 1 файл в ветке perimeter/w-abc — забрать в проект: git merge perimeter/w-abc')).toBe('perimeter/w-abc');
    expect(branchOf('без ветки')).toBeUndefined();
  });

  it('подписи: шапка итога, режимы как в бете, аккаунт по профилям', () => {
    expect(workerResultTitle({ name: 'ремонт', account: 'zai', secs: 42, turns: 3 })).toBe('Итог воркера «ремонт» · zai · 42 с · ходов 3');
    expect(workerResultTitle({ name: 'ремонт', account: 'zai' })).toBe('Итог воркера «ремонт» · zai');
    expect(DELEGATE_MODES.map(([id]) => id)).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
    expect(modeLabel('acceptEdits')).toBe('Правки без спроса');
    expect(modeLabel('auto')).toBe('Авто');
    expect(modeLabel(null)).toBe('—');
    expect(modeLabel('strange')).toBe('strange');
    const profiles = [{ name: 'zai', displayName: 'z.ai · GLM' }, { name: 'yan' }];
    expect(accountLabel('zai', profiles)).toBe('z.ai · GLM');
    expect(accountLabel('yan', profiles)).toBe('yan');
    expect(accountLabel('kodex', profiles)).toBe('kodex');
    expect(accountLabel(undefined, profiles)).toBe('как у родителя');
  });
});
