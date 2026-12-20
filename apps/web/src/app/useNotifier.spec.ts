// Хук уведомлений (Э3-7c) — чистые части: последние слова агента из ленты источника (для «ход завершён · …») и
// внимание страницы (скрыта / в фокусе); сама подписка и каналы — на стенде apps/web/scripts/notify-shot.mts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveSource } from '../data/live';
import type { FeedItem as HubItem } from '@perimeter/protocol';
import { lastAgentText, pageAttention } from './useNotifier';

const item = (kind: string, id: string, seq: number, data: Record<string, unknown>): HubItem => ({ id, v: 1, seq, ts: seq * 1000, kind, data } as unknown as HubItem);

afterEach(() => { vi.unstubAllGlobals(); });

describe('useNotifier: что хук читает из страницы и источника', () => {
  it('последний ответ агента сессии — текст последнего элемента text; не открыта / только шаги — undefined', async () => {
    const client = { cmd: async (f: Record<string, unknown>) => ({ ok: true, data: f['type'] === 'cmd:snapshot.get' ? { items: [item('tool', 'b1', 1, { callId: 'c', tool: 'Bash', status: 'done', title: 'ls' }), item('text', 'b2', 2, { text: 'Готово: карточки проверены', truncated: false }), item('text', 'b3', 3, { text: '**Второй** абзац ответа', truncated: false })], next: null } : {} }), subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1 };
    const source = new LiveSource(client as never, { env: 'vps' });
    expect(lastAgentText(source, 's1')).toBeUndefined();
    await source.open('s1');
    expect(lastAgentText(source, 's1')).toBe('**Второй** абзац ответа');
    const tools = new LiveSource({ ...client, cmd: async (f: Record<string, unknown>) => ({ ok: true, data: f['type'] === 'cmd:snapshot.get' ? { items: [item('tool', 'b1', 1, { callId: 'c', tool: 'Bash', status: 'done' })] } : {} }) } as never, { env: 'vps' });
    await tools.open('s1');
    expect(lastAgentText(tools, 's1')).toBeUndefined();
  });
  it('внимание страницы: hidden и hasFocus на момент вопроса; без DOM — как «не перед глазами»', () => {
    vi.stubGlobal('document', { hidden: true, hasFocus: () => false });
    expect(pageAttention()).toEqual({ hidden: true, focused: false });
    vi.stubGlobal('document', { hidden: false, hasFocus: () => true });
    expect(pageAttention()).toEqual({ hidden: false, focused: true });
    vi.stubGlobal('document', undefined);
    expect(pageAttention()).toEqual({ hidden: false, focused: false });
  });
});
