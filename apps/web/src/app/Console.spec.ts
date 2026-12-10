// Чистые части состояния: название новой сессии и переезд «продолжить здесь».
import { describe, expect, it } from 'vitest';
import type { FeedItem, SessionRow } from '../data/types';
import { moveTransform, titleFrom, undoTransform, type SessionData } from './Console';

const row: SessionRow = { id: 's', name: 'редизайн клиента', env: 'vps', model: '', time: 'сейчас', state: 'run', project: 'perimeter' };
const feed: FeedItem[] = [{ kind: 'you', paragraphs: [['вопрос']] }, { kind: 'permission', title: 'x', tag: 'Bash', when: '', command: 'ls', why: '' }];

describe('состояние пульта', () => {
  it('название новой сессии — первые слова реплики, не длиннее 34 знаков', () => {
    expect(titleFrom('Пересобери клиент и покажи журнал')).toBe('Пересобери клиент и покажи журнал');
    expect(titleFrom('"Цитата" в начале')).toBe('Цитата в начале');
    expect(titleFrom('очень длинная реплика из многих слов которая не влезает в название сессии').length).toBeLessThanOrEqual(34);
  });
  it('переезд: сессия едет сюда, старая копия остаётся следом, в ленте — строка «переехала» и без карточки разрешения', () => {
    const data: Record<string, SessionData> = { s: { feed, cards: [{ id: 'a', kind: 'diff' }, { id: 'b', kind: 'term' }, { id: 'c', kind: 'app' }, { id: 'd', kind: 'spark' }] } };
    const r = moveTransform({ sessions: [row, { ...row, id: 'other', name: 'другая' }], data } as never, 's');
    expect(r?.sessions?.map((s) => [s.id, s.env, s.state])).toEqual([['s', 'here', 'run'], ['s-vps', 'vps', 'idle'], ['other', 'vps', 'run']]);
    const moved = r?.sessions?.[0];
    expect(moved?.handoff).toEqual({ env: 'vps', host: 'velohost', snapshot: '14:03', branch: 'perimeter/s/8f2a' });
    expect(moved?.state).toBe('run');
    const d = r?.data?.['s'];
    expect(d?.feed.map((x) => x.kind)).toEqual(['handoff', 'you']);
    expect(d?.cards).toHaveLength(3);
    // как было до переезда — припрятано для отмены
    expect(r?.stash?.s).toEqual({ row, data: data.s });
  });
  it('переезд ждущей сессии: здесь она работает и никого не ждёт; старая копия спокойна — уходит из строки сверху в свой проект', () => {
    const urgentRow: SessionRow = { ...row, urgent: true, state: 'wait' };
    const r = moveTransform({ sessions: [urgentRow], data: { s: { feed, cards: [] } } } as never, 's');
    const [moved, old] = r?.sessions ?? [];
    expect(moved).toMatchObject({ id: 's', env: 'here', state: 'run' });
    expect(moved?.urgent).toBeUndefined();
    expect(old).toMatchObject({ id: 's-vps', env: 'vps', state: 'idle' });
    expect(old?.urgent).toBeUndefined();
    // и отменить можно: всё как было, снова ждёт
    const undone = undoTransform({ sessions: r!.sessions, data: r!.data, stash: r!.stash } as never, 's')!;
    expect(undone.sessions).toEqual([urgentRow]);
    expect((undone.data!.s as SessionData).feed).toEqual(feed);
  });
  it('отмена переезда возвращает всё как было: среду, карточку разрешения, колонку — и ничего не держит', () => {
    const before = { sessions: [row, { ...row, id: 'other', name: 'другая' }], data: { s: { feed, cards: [{ id: 'a', kind: 'diff' as const }] } }, stash: {}, toast: null, popover: null };
    const moved = moveTransform(before as never, 's')!;
    const feedAfterMove = (moved.data!.s as SessionData).feed;
    expect(feedAfterMove.map((x) => x.kind)).toEqual(['handoff', 'you']);
    const undone = undoTransform({ ...before, ...moved } as never, 's')!;
    expect(undone.sessions).toEqual(before.sessions);
    expect(undone.sessions?.[0]).toBe(row);
    // после отмены переезд возможен снова
    expect(moveTransform({ ...before, ...undone } as never, 's')).not.toBeNull();
    expect((undone.data!.s as SessionData).feed.map((x) => x.kind)).toEqual(['you', 'permission']);
    expect((undone.data!.s as SessionData).cards).toHaveLength(1);
    expect(undone.stash).toEqual({});
    expect(undone.toast).toBeNull();
    // отменять нечего: сессия не переезжала
    expect(undoTransform({ ...before } as never, 's')).toBeNull();
  });
  it('переезд второй раз и уже «здесь» — ничего не меняется', () => {
    expect(moveTransform({ sessions: [{ ...row, env: 'here' }], data: {} } as never, 's')).toBeNull();
    expect(moveTransform({ sessions: [row], data: {} } as never, 'nope')).toBeNull();
  });
});
