// Подставные данные: решение по черновику базы знаний видно в дереве; данные целостные — на них собраны экраны.
import { describe, expect, it } from 'vitest';
import { KB_DRAFT, KB_PAGES, SEARCH_DOCS, TASK_COLUMNS, kbPagesAfter } from './mock';

const names = (d: 'open' | 'accepted' | 'declined'): string[] => kbPagesAfter(d).map((p) => p.name);
const draft = (d: 'open' | 'accepted' | 'declined') => kbPagesAfter(d).find((p) => p.id === KB_DRAFT.pageId);

describe('подставные данные', () => {
  it('база знаний: черновик — предложение; после «Записать» стал страницей без пометки, после «Отклонить» исчез', () => {
    expect(names('open')).toEqual(KB_PAGES.map((p) => p.name));
    expect(draft('open')).toMatchObject({ draft: true, mark: 'черновик' });
    expect(draft('accepted')).toMatchObject({ draft: false, updated: 'сегодня' });
    expect(draft('accepted')?.mark).toBeUndefined();
    expect(JSON.stringify(draft('accepted')?.body)).toContain(KB_DRAFT.final);
    expect(draft('declined')).toBeUndefined();
    expect(names('declined')).toHaveLength(KB_PAGES.length - 1);
    // остальные страницы решение не трогает
    expect(kbPagesAfter('accepted').filter((p) => !p.draft && p.id !== KB_DRAFT.pageId)).toEqual(KB_PAGES.filter((p) => p.id !== KB_DRAFT.pageId));
  });
  it('у каждой страницы базы знаний есть тело и раздел; идентификаторы уникальны', () => {
    expect(new Set(KB_PAGES.map((p) => p.id)).size).toBe(KB_PAGES.length);
    for (const p of KB_PAGES) {
      expect(p.body.length, p.id).toBeGreaterThan(0);
      expect(['project', 'common']).toContain(p.scope);
    }
  });
  it('поиск: документы трёх видов, у каждого среда и сниппет', () => {
    const kinds = new Set(SEARCH_DOCS.map((d) => d.kind));
    expect([...kinds].sort()).toEqual(['kb', 'session', 'task']);
    for (const d of SEARCH_DOCS) {
      expect(d.text.length, d.title).toBeGreaterThan(0);
      expect(d.snippet.length, d.title).toBeGreaterThan(0);
      expect(['here', 'vps']).toContain(d.env);
    }
  });
  it('задачи: четыре колонки, идентификаторы уникальны, исполнитель — с цветом', () => {
    expect(TASK_COLUMNS.map((c) => c.id)).toEqual(['queue', 'progress', 'review', 'done']);
    const all = TASK_COLUMNS.flatMap((c) => c.tasks);
    expect(new Set(all.map((t) => t.id)).size).toBe(all.length);
    for (const t of all) if (t.agent) expect(['a', 'b', 'c']).toContain(t.agent.color);
  });
});
