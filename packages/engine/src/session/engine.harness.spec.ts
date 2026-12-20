// Э3-6: карточки харнесов в нейтральном движке — добавки (kind, title, options, diffs, timeoutMs) едут в кадр, ответ
// вариантом харнеса уходит адаптеру как есть и ложится в ленту permission.result (разрешающий → allow, отказ → deny),
// вопросы — answers; закрытие запроса самим харнесом — timeout. Движок на мок-рантайме (HarnessBus), без процессов.
import { describe, expect, it } from 'vitest';
import { EventSchema } from '@perimeter/protocol';
import { HarnessBus } from '../harness/bus.js';
import type { HarnessEvent, HarnessInput, HarnessRuntime, HarnessSession, PermissionAnswer } from '../harness/types.js';
import type { EventDraft } from './engine.js';
import { isDenyDecision, SessionEngine } from './engine.js';

interface Fake { events: HarnessEvent[]; answers: Array<{ requestId: string; answer: PermissionAnswer }> }
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Рантайм с одной сессией на шине: события тест кладёт в bus, ответы движка — в fake.answers. */
function runtime(fake: Fake): { runtime: HarnessRuntime; bus: HarnessBus; sent: HarnessInput[] } {
  const bus = new HarnessBus();
  const sent: HarnessInput[] = [];
  const session: HarnessSession = {
    events: bus.iterator(),
    send: (x: HarnessInput) => { sent.push(x); },
    interrupt: async () => undefined,
    respondPermission: (requestId: string, answer: PermissionAnswer) => { fake.answers.push({ requestId, answer }); return true; },
    close: async () => bus.close(),
  };
  return { runtime: { open: async () => session, release: async () => undefined }, bus, sent };
}

async function rig(): Promise<{ fake: Fake; frames: EventDraft[]; bus: HarnessBus; engine: SessionEngine; waitFor: (n: number) => Promise<void> }> {
  const fake: Fake = { events: [], answers: [] };
  const frames: EventDraft[] = [];
  const { runtime: rt, bus } = runtime(fake);
  const engine = new SessionEngine({ runtime: rt, spawn: { profile: 'codex', cwd: '/w' }, onEvent: (e) => frames.push(e) });
  void engine.start().catch(() => undefined);
  await sleep(5);
  const waitFor = async (n: number): Promise<void> => { for (let i = 0; i < 200 && frames.length < n; i++) await sleep(5); };
  return { fake, frames, bus, engine, waitFor };
}

describe('карточки харнесов (Э3-6)', () => {
  it('permission.ask с вариантами, правками и таймаутом → кадр карточки с добавками; ответ decision уходит адаптеру и в ленту — allow', async () => {
    const r = await rig();
    const options = [{ id: 'accept', label: 'Разрешить' }, { id: 'acceptForSession', label: 'До конца сессии' }, { id: 'decline', label: 'Отклонить' }];
    r.bus.push({ type: 'permission.ask', requestId: 'req-1', request: { kind: 'command', toolName: 'shell', title: 'Команда удаляет файлы', input: { command: 'rm -rf dist', cwd: '/w' }, options, diffs: [{ path: 'src/app.ts', diff: '@@ -1 +1 @@\n-a\n+b\n' }], timeoutMs: 60_000 }, cancel: () => undefined });
    await r.waitFor(1);
    expect(r.frames[0]).toMatchObject({ type: 'event:permission.request', requestId: 'req-1', toolName: 'shell', kind: 'command', title: 'Команда удаляет файлы', options, diffs: [{ path: 'src/app.ts', diff: '@@ -1 +1 @@\n-a\n+b\n' }], timeoutMs: 60_000 });
    // кадр проходит общую схему протокола (хаб проверяет им до выдачи seq)
    expect(cardValid(r.frames[0]!)).toBe(true);
    expect(r.engine.respondPermission('req-1', { decision: 'acceptForSession' })).toBe(true);
    expect(r.fake.answers).toEqual([{ requestId: 'req-1', answer: { decision: 'acceptForSession' } }]);
    expect(r.frames[1]).toMatchObject({ type: 'event:permission.result', requestId: 'req-1', behavior: 'allow' });
    // второй раз — запроса уже нет
    expect(r.engine.respondPermission('req-1', { decision: 'accept' })).toBe(false);
    await r.engine.stop();
  });

  it('отказ вариантом decline → denial в ленту; вопросы → answers уходят адаптеру, в ленту — allow; закрыв сам — timeout', async () => {
    const r = await rig();
    r.bus.push({ type: 'permission.ask', requestId: 'req-2', request: { kind: 'command', toolName: 'shell', input: { command: 'rm -rf dist' }, options: [{ id: 'accept', label: 'Разрешить' }, { id: 'decline', label: 'Отклонить' }] }, cancel: () => undefined });
    await r.waitFor(1);
    expect(r.engine.respondPermission('req-2', { decision: 'decline' })).toBe(true);
    expect(r.frames[1]).toMatchObject({ type: 'event:permission.result', requestId: 'req-2', behavior: 'deny', reason: 'пользователь отклонил' });
    r.bus.push({ type: 'permission.ask', requestId: 'req-3', request: { kind: 'question', toolName: 'requestUserInput', title: 'Файлы', input: {}, questions: [{ header: 'Файлы', question: 'Какие файлы включить в обзор?', options: [{ label: 'Только src', description: 'Без тестов' }, { label: 'Всё', description: 'Весь проект' }] }] }, cancel: () => undefined });
    await r.waitFor(3);
    expect(r.frames[2]).toMatchObject({ type: 'event:permission.request', requestId: 'req-3', kind: 'question', questions: [{ question: 'Какие файлы включить в обзор?' }] });
    expect(r.engine.respondPermission('req-3', { decision: 'answered', answers: { q1: 'Всё' } })).toBe(true);
    expect(r.fake.answers.at(-1)?.answer).toEqual({ decision: 'answered', answers: { q1: 'Всё' } });
    expect(r.frames[3]).toMatchObject({ type: 'event:permission.result', requestId: 'req-3', behavior: 'allow' });
    // харнес закрыл запрос сам (serverRequest/resolved у Codex, отмена промпта у ACP): карточка гаснет без ответа
    r.bus.push({ type: 'permission.ask', requestId: 'req-4', request: { kind: 'command', toolName: 'shell', input: { command: 'sleep 30' } }, cancel: () => undefined });
    await r.waitFor(5);
    r.bus.push({ type: 'permission.expire', requestId: 'req-4', reason: 'Codex закрыл запрос' });
    await r.waitFor(6);
    expect(r.frames[5]).toMatchObject({ type: 'event:permission.result', requestId: 'req-4', behavior: 'timeout', reason: 'Codex закрыл запрос' });
    expect(r.engine.respondPermission('req-4', { decision: 'accept' })).toBe(false);
    expect(r.fake.answers).toHaveLength(2);
    await r.engine.stop();
  });

  it('форма Claude не меняется: respondPermission(allow, updatedInput, updatedPermissions) → адаптеру behavior, в ленту allow', async () => {
    const r = await rig();
    r.bus.push({ type: 'permission.ask', requestId: 'req-5', request: { kind: 'tool', toolName: 'Edit', input: { file_path: '/w/a.ts' } }, cancel: () => undefined });
    await r.waitFor(1);
    expect(r.frames[0]).toMatchObject({ type: 'event:permission.request', requestId: 'req-5', toolName: 'Edit' });
    // kind 'tool' — умолчание: в кадре его нет (золотой эталон Claude-сессий не меняется)
    expect(r.frames[0]).not.toHaveProperty('kind');
    expect(r.engine.respondPermission('req-5', 'allow', { file_path: '/w/b.ts' }, { allow: ['Edit'] })).toBe(true);
    expect(r.fake.answers).toEqual([{ requestId: 'req-5', answer: { behavior: 'allow', updatedInput: { file_path: '/w/b.ts' }, updatedPermissions: { allow: ['Edit'] } } }]);
    expect(r.frames[1]).toMatchObject({ type: 'event:permission.result', requestId: 'req-5', behavior: 'allow' });
    await r.engine.stop();
  });

  it('какие варианты считаются отказом', () => {
    for (const d of ['decline', 'reject_once', 'reject_always', 'cancel', 'cancelled', 'deny']) expect(isDenyDecision(d)).toBe(true);
    for (const d of ['accept', 'acceptForSession', 'allow_once', 'allow_always', 'answered', undefined]) expect(isDenyDecision(d)).toBe(false);
  });
});

function cardValid(draft: Record<string, unknown>): boolean {
  const r = EventSchema.safeParse({ v: 1, ts: 1, seq: 1, sessionId: '4265f11d-e860-47ad-9b54-306e22e68390', ...draft });
  return r.success;
}
