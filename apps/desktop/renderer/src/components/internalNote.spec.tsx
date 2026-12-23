// Internal-запись в ленте (23.12): итог воркера делегирования и сторожа релиза — не реплика «ты», а запись с подписью;
// у релиза — кнопка «Открыть релиз» и черта по исходу. Флаг internal приходит кадром/журналом, по ресинку из транскрипта
// Claude его нет — узнаём по шапке текста. Рендер в строку.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FeedItem } from '../supervisor';

beforeAll(() => {
  vi.stubGlobal('window', { perimeterIPC: undefined });
});

const load = async () => await import('./Feed');
const model = async () => await import('../lib/feedModel');

const sid = '11111111-1111-4111-8111-111111111111';
const RELEASE = { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true };
const OK_TEXT = '[сторож · релиз v0.3.37 · собран]\nv0.3.37 собран: windows ✓ mac ✓\nассеты: latest.yml · 348 Б\nhttps://github.com/revealyan/perimeter/releases/tag/v0.3.37';
const item = (data: Record<string, unknown>, ts = 1_700_000_000_000): FeedItem => ({ id: 'i5', kind: 'user', data, ts });

describe('internal-запись: модель', () => {
  it('isInternalItem: флаг кадра/журнала или шапка текста (сторож, воркер); реплика человека — нет', async () => {
    const { isInternalItem } = await model();
    expect(isInternalItem(item({ text: OK_TEXT, internal: true }))).toBe(true);
    expect(isInternalItem(item({ text: OK_TEXT }))).toBe(true);               // ресинк из транскрипта Claude — по шапке
    expect(isInternalItem(item({ text: '[воркер «обзор» · zai · 42 с · ходов 3 · сессия x]\nГотово.' }))).toBe(true);
    expect(isInternalItem(item({ text: 'привет' }))).toBe(false);
    expect(isInternalItem({ id: 'x', kind: 'text', data: { text: '[сторож · релиз v1 · собран]' } })).toBe(false);
  });

  it('releaseNoteOf: release из кадра важнее текста; без него — тег из шапки и страница репозитория; исход по словам шапки; не релиз — null', async () => {
    const { releaseNoteOf } = await model();
    expect(releaseNoteOf(item({ text: OK_TEXT, internal: true, release: RELEASE }))).toEqual(RELEASE);
    expect(releaseNoteOf(item({ text: OK_TEXT }))).toEqual(RELEASE);
    expect(releaseNoteOf(item({ text: '[сторож · релиз v0.3.35 · провал]\nv0.3.35: failure · windows: failure' }))).toEqual({ tag: 'v0.3.35', ok: false, url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.35' });
    expect(releaseNoteOf(item({ text: '[сторож · релиз v2.0.0-pre.6 · отменён]\n…' }))?.tag).toBe('v2.0.0-pre.6');
    expect(releaseNoteOf(item({ text: '[воркер «обзор» · zai]\nГотово.' }))).toBeNull();
    expect(releaseNoteOf({ id: 'x', kind: 'tool-result', data: { text: OK_TEXT } })).toBeNull();
  });

  it('internalTitle / internalBody: подпись вместо «ты», шапка не повторяется; чужой формат — «сервер», текст целиком', async () => {
    const { internalTitle, internalBody } = await model();
    expect(internalTitle(item({ text: OK_TEXT }))).toBe('сторож · релиз v0.3.37');
    expect(internalTitle(item({ text: '[воркер «обзор» · zai · 42 с]\nГотово.' }))).toBe('воркер «обзор»');
    expect(internalTitle(item({ text: 'сервер перезапущен', internal: true }))).toBe('сервер');
    expect(internalBody(item({ text: OK_TEXT }))).toBe('v0.3.37 собран: windows ✓ mac ✓\nассеты: latest.yml · 348 Б\nhttps://github.com/revealyan/perimeter/releases/tag/v0.3.37');
    expect(internalBody(item({ text: 'сервер перезапущен', internal: true }))).toBe('сервер перезапущен');
  });

  it('вебхук GitHub (23.12): шапка [github · …] — internal-запись с подписью «github · push»; релиз из вебхука — как сторож (тег, кнопка); ping — подписью', async () => {
    const { isInternalItem, releaseNoteOf, internalTitle, internalBody } = await model();
    const push = '[github · push · main]\n3 коммита от yan:\n- a1b2c3d первая строка (Yan)\nhttps://github.com/revealyan/perimeter/compare/x...y';
    expect(isInternalItem(item({ text: push }))).toBe(true);
    expect(isInternalItem(item({ text: '[github · issues · #12 · opened]\n#12 Падает — @yan' }))).toBe(true);
    expect(isInternalItem(item({ text: '[github · ping]\nGitHub ping — вебхук доставлен' }))).toBe(true);
    expect(isInternalItem(item({ text: '[github.com · что-то]' }))).toBe(false);   // не шапка
    expect(internalTitle(item({ text: push }))).toBe('github · push');
    expect(internalTitle(item({ text: '[github · issues · #12 · opened]\n…' }))).toBe('github · issues');
    expect(internalTitle(item({ text: '[github · pull_request · #13 · влит]\n…' }))).toBe('github · pull_request');
    expect(internalTitle(item({ text: '[github · ping]\n…' }))).toBe('github · ping');
    expect(internalBody(item({ text: push }))).toBe('3 коммита от yan:\n- a1b2c3d первая строка (Yan)\nhttps://github.com/revealyan/perimeter/compare/x...y');
    // релиз из вебхука — тот же вид, что у сторожа; «опубликован» — исход хороший
    expect(internalTitle(item({ text: '[github · релиз v0.3.38 · собран]\nv0.3.38 собран' }))).toBe('github · релиз v0.3.38');
    expect(releaseNoteOf(item({ text: '[github · релиз v0.3.38 · опубликован]\nv0.3.38 «Perimeter 0.3.38»' }))).toEqual({ tag: 'v0.3.38', ok: true, url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.38' });
    expect(releaseNoteOf(item({ text: '[github · релиз v0.3.38 · провал]\n…' }))?.ok).toBe(false);
    expect(releaseNoteOf(item({ text: push }))).toBeNull();
  });

  it('лента: internal-запись — блок user (не событие); retryPrompt её не повторяет как реплику человека', async () => {
    const { feedBlocks, retryPrompt } = await model();
    const blocks = feedBlocks([item({ text: 'сделай релиз' }), { id: 't', kind: 'turn', data: { subtype: 'success' } }, item({ text: OK_TEXT, internal: true }), { id: 't2', kind: 'turn', data: { subtype: 'error_during_execution', isError: true } }]);
    // прошедший ход без блоков агента не рисуется; упавший после реплики сторожа — блок «ход прерван»
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'user', 'agent']);
    expect(blocks[1]!.kind === 'user' && blocks[1]!.item.data['internal']).toBe(true);
    // ход после реплики сторожа упал: «Повторить» с текстом сторожа не предлагаем — ищем реплику человека; её ход прошёл — null
    expect(retryPrompt({ items: [item({ text: 'сделай релиз' }), { id: 't', kind: 'turn', data: { subtype: 'success' } }, item({ text: OK_TEXT, internal: true }), { id: 't2', kind: 'turn', data: { subtype: 'error_during_execution', isError: true } }] })).toBeNull();
  });
});

describe('internal-запись: рендер', () => {
  it('релиз собран: подпись «сторож · релиз v0.3.37», время, кнопка «Открыть релиз» (aria-label), тело без шапки, data-release="ok"; не «ты»', async () => {
    const { InternalBlock } = await load();
    const html = renderToString(<InternalBlock item={item({ text: OK_TEXT, internal: true, release: RELEASE })} />);
    expect(html).toContain('class="block user internal" data-internal="true" data-release="ok"');
    expect(html).toContain('<b>сторож · релиз v0.3.37</b>');
    expect(html).toContain('aria-label="Открыть релиз"');
    expect(html).toContain('Открыть релиз');
    expect(html).toContain('v0.3.37 собран: windows ✓ mac ✓');
    expect(html).not.toContain('[сторож · релиз');      // шапка — подписью, не в теле
    expect(html).not.toContain('<b>ты</b>');
    expect(html).toContain('Страница релиза на GitHub');
  });

  it('провал: data-release="bad", кнопка на месте; ресинк без release-пометки — по шапке текста', async () => {
    const { InternalBlock } = await load();
    const html = renderToString(<InternalBlock item={item({ text: '[сторож · релиз v0.3.35 · провал]\nv0.3.35: failure · windows: failure' })} />);
    expect(html).toContain('data-release="bad"');
    expect(html).toContain('<b>сторож · релиз v0.3.35</b>');
    expect(html).toContain('aria-label="Открыть релиз"');
    expect(html).toContain('v0.3.35: failure · windows: failure');
  });

  it('итог воркера: подпись «воркер «обзор»», без кнопки и черты релиза', async () => {
    const { InternalBlock } = await load();
    const html = renderToString(<InternalBlock item={item({ text: '[воркер «обзор» · zai · 42 с · ходов 3 · сессия x]\nГотово: три панели.', internal: true })} />);
    expect(html).toContain('class="block user internal" data-internal="true"');
    expect(html).not.toContain('data-release');
    expect(html).toContain('<b>воркер «обзор»</b>');
    expect(html).toContain('Готово: три панели.');
    expect(html).not.toContain('Открыть релиз');
  });

  it('вебхук GitHub: push — подпись «github · push», тело без шапки, без кнопки; релиз из вебхука — подпись «github · релиз vX», кнопка, data-release', async () => {
    const { InternalBlock } = await load();
    const push = renderToString(<InternalBlock item={item({ text: '[github · push · main]\n3 коммита от yan:\n- a1b2c3d первая (Yan)\nhttps://github.com/revealyan/perimeter/compare/x...y', internal: true })} />);
    expect(push).toContain('data-internal="true"');
    expect(push).not.toContain('data-release');
    expect(push).toContain('<b>github · push</b>');
    expect(push).toContain('3 коммита от yan:');
    expect(push).not.toContain('[github · push · main]');
    expect(push).not.toContain('Открыть релиз');
    const rel = renderToString(<InternalBlock item={item({ text: '[github · релиз v0.3.38 · опубликован]\nv0.3.38 — @yan: ассеты: a · 96 МБ\nhttps://github.com/revealyan/perimeter/releases/tag/v0.3.38', internal: true, release: { tag: 'v0.3.38', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.38', ok: true } })} />);
    expect(rel).toContain('<b>github · релиз v0.3.38</b>');
    expect(rel).toContain('data-release="ok"');
    expect(rel).toContain('aria-label="Открыть релиз"');
  });
});
