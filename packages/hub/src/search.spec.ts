// Поиск по своим сессиям хаба (этап 3, Э3-7a): слова и нормализация (регистр, ё), маска секретов, сниппет с
// подсветкой, индекс по настоящему журналу (тот же проектор, что лента), обновление по hook'у потока без перечитывания,
// рестарт — перестройка из файлов, kinds/limit/truncated, ранжирование (имя > реплика > текст > шаг, свежесть),
// права: устройство без read — UNAUTHORIZED, уровень 1 — UNSUPPORTED, возможность search в ack. Замер на синтетике —
// scripts/bench-search.ts (100 МБ); здесь — маленькая синтетика, чтобы убедиться, что запрос не сканирует тексты.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ENVELOPE_VERSION, deviceFingerprint, exportDeviceKey, generateDeviceKey, searchHitSchema, searchDataSchema, signDeviceNonce,
  type DeviceInfo, type FeedItem, type SessionSummaryV2,
} from '@perimeter/protocol';
import {
  DeviceRegistry, Hub, MemoryDeviceStore, Pairing, SearchIndex, SessionStream, headSnippet, highlight, maskSecrets, normalizeWord, queryWords,
  replayItems, searchKindLabel, snippetAt, spreadByKind, startHubServer, tokenize,
  type HubConn, type HubServer, type SessionRegistry,
} from './index.js';

type Frame = Record<string, unknown>;
type Parts = Array<{ text: string; hit: boolean }>;
const data = (f: Frame): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};
const plain = (parts: Parts): string => parts.map((p) => p.text).join('');
const hits = (parts: Parts): string[] => parts.filter((p) => p.hit).map((p) => p.text);

class Registry implements SessionRegistry {
  readonly sessions = new Map<string, SessionSummaryV2>();
  summary(id: string) { return this.sessions.get(id); }
  list() { return [...this.sessions.values()]; }
  queue() { return undefined; }
  lastSeq() { return undefined; }
  add(id: string, name: string, projectId?: string): SessionSummaryV2 {
    const s: SessionSummaryV2 = { id, name, state: 'idle', needs: null, ...(projectId ? { projectId } : {}) };
    this.sessions.set(id, s);
    return s;
  }
}

const dirs: string[] = [];
const servers: HubServer[] = [];
const feedDir = (): string => { const d = mkdtempSync(join(tmpdir(), 'hub-search-')); dirs.push(d); return d; };
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Часы потока: строго растущие метки — порядок «свежее раньше» проверяем точно. */
const ticker = (): (() => number) => { let t = 1_000; return () => (t += 1000); };

/** Обычный ход через настоящий поток: реплика, размышление, ответ, вызов Edit с результатом, итог. */
function turn(s: Pick<SessionStream, 'user' | 'emit' | 'delta'>, tag: string, user = `Соберём план по ${tag}`): void {
  s.user(user);
  s.emit({ type: 'event:session.state', state: 'working' });
  s.delta('thinking', `Думаю про ${tag}`);
  s.emit({ type: 'event:message.assistant', messageId: `m-${tag}-t`, block: { type: 'thinking', thinking: `Думаю про ${tag}` } });
  s.delta('text', 'Привет');
  s.delta('text', `, мир ${tag}`);
  s.emit({ type: 'event:message.assistant', messageId: `m-${tag}`, block: { type: 'text', text: `Привет, мир ${tag}` } });
  s.emit({ type: 'event:message.assistant', messageId: `m-${tag}-u`, block: { type: 'tool_use', id: `t-${tag}`, name: 'Edit', input: { file_path: `a-${tag}.ts`, old_string: 'a\nb\n', new_string: 'a\nc\n' } } });
  s.emit({ type: 'event:message.user', toolUseId: `t-${tag}`, toolName: 'Edit', result: { filePath: `a-${tag}.ts`, structuredPatch: [] } });
  s.emit({ type: 'event:turn.result', subtype: 'success', numTurns: 1, durationMs: 1200 });
}

describe('слова и нормализация', () => {
  it('слово — буквы, цифры и подчёркивание от двух знаков; нижний регистр, ё → е; позиции — исходного текста', () => {
    expect(normalizeWord('Ёж')).toBe('еж');
    expect(normalizeWord('HELLO')).toBe('hello');
    expect(tokenize('Привет, мир! a_b 8790 x Ёлка')).toEqual([
      { w: 'привет', at: 0, len: 6 }, { w: 'мир', at: 8, len: 3 }, { w: 'a_b', at: 13, len: 3 }, { w: '8790', at: 17, len: 4 }, { w: 'елка', at: 24, len: 4 },
    ]);
    expect(queryWords('Контекст контекст  в статусе')).toEqual(['контекст', 'статусе']);
    expect(queryWords('  a 1 ... ')).toEqual([]);
  });
});

describe('маска секретов', () => {
  it('ключи известных видов, JWT, длинные hex и base64, Bearer и подписанные значения — звёздочками; обычный текст не трогается', () => {
    expect(maskSecrets('ключ sk-ant-api03-AbCdEf0123456789AbCdEf0123456789-AA')).toBe('ключ sk-***');
    expect(maskSecrets('токен ghp_16characterstokenXXXXXXXXXX и github_pat_ABCDEFGHijklmnopqrstuvwx1234')).toBe('токен ghp_*** и github_pat_***');
    expect(maskSecrets('AWS AKIAIOSFODNN7EXAMPLE end')).toBe('AWS AKIA*** end');
    expect(maskSecrets('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N')).toBe('Authorization: Bearer eyJ***');
    expect(maskSecrets('sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')).toBe('sha256 ***');
    expect(maskSecrets('xoxb-abcdefghij-abcdefghijklmnop')).toBe('xox…'); // буквы вместо цифр: синтетика не должна походить на ключ для сканеров секретов
    expect(maskSecrets('glpat-abcdefghijklmnopqrst')).toBe('glpat-***');
    expect(maskSecrets('API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu')).toBe('API_KEY: ***');
    expect(maskSecrets('база QmFzZTY0U3RyaW5nV2l0aE1peGVkQ2FzZTEyMz45')).toBe('база ***');
    expect(maskSecrets('password: hunter2hunter2hunter2')).toBe('password: ***');
    expect(maskSecrets('пароль = "СекретныйПароль12345678"')).toBe('пароль: ***');
    expect(maskSecrets('Basic dXNlcjpwYXNzd29yZDEyMzQ1Njc4')).toBe('Basic ***');
    // не секреты: путь, идентификатор из слов, слово без цифр, короткое слово, ключ без значения, метка без значения
    for (const keep of ['packages/supervisor/src/sessionSearch.ts', 'sessionSearch', 'openai', 'aBcDeFgH', 'const x = 12345;', 'sk-', 'sk-abc', 'ключ: sessionId', 'токен', 'GITHUB_TOKEN=']) {
      expect(maskSecrets(keep), keep).toBe(keep);
    }
  });
});

describe('сниппет', () => {
  const words = new Set(['контекст']);
  it('окно вокруг первого совпадения по границам слов, многоточия на обрезах, совпавшие слова — части hit', () => {
    const intro = 'Сначала длинное вступление которое не влезет в окно целиком и должно быть обрезано. ';
    const text = intro.repeat(3) + 'Здесь контекст берётся из usage и ещё немного слов после совпадения чтобы окно кончилось. ' + 'Хвост.'.repeat(40);
    const at = text.indexOf('контекст');
    const parts = snippetAt(text, at, words);
    expect(parts[0]).toEqual({ text: '… ', hit: false });
    expect(parts.at(-1)).toEqual({ text: '…', hit: false });
    expect(hits(parts)).toEqual(['контекст']);
    const s = plain(parts);
    expect(s.length).toBeLessThanOrEqual(243);
    expect(s).toContain('Здесь контекст берётся из usage');
    // начало окна — на границе слова (целое слово после многоточия с пробелом), конец — тоже
    expect(/^… \S+ /.test(s)).toBe(true);
    expect(/ \S+…$/.test(s)).toBe(true);
    // совпадение ближе к концу текста — окно отодвигается назад, а не обрезается перед совпадением; в конце текста многоточия нет
    const tail = snippetAt(text, text.length - 6, new Set(['хвост']));
    expect(tail[0]).toEqual({ text: '… ', hit: false });
    expect(tail.at(-1)).toEqual({ text: 'Хвост', hit: true });
    expect(plain(tail).length).toBeLessThanOrEqual(243);
    // слово из одной буквы на краю окна не рвётся на «…»: «Привет, мир a» — целиком
    expect(snippetAt('Привет, мир a', 0, new Set(['привет']))).toEqual([{ text: 'Привет', hit: true }, { text: ', мир a', hit: false }]);
  });
  it('в начале и в конце текста — без многоточий; секреты маскируются до подсветки; whitespace — в пробел', () => {
    const one = snippetAt('контекст в\n\nстатусе', 0, words);
    expect(one).toEqual([{ text: 'контекст', hit: true }, { text: ' в статусе', hit: false }]);
    const withSecret = snippetAt('возьми ключ sk-ant-api03-AbCdEf0123456789AbCd и контекст', 0, new Set(['ключ', 'контекст']));
    expect(plain(withSecret)).toBe('возьми ключ sk-*** и контекст');
    expect(hits(withSecret)).toEqual(['ключ', 'контекст']);
    // несколько совпадений — каждое своей частью, текст между ними не дробится
    expect(highlight('контекст и ещё контекст', words)).toEqual([{ text: 'контекст', hit: true }, { text: ' и ещё ', hit: false }, { text: 'контекст', hit: true }]);
    expect(headSnippet('Редизайн  клиента\n', new Set(['клиента']))).toEqual([{ text: 'Редизайн ', hit: false }, { text: 'клиента', hit: true }]);
  });
  it('подсветка не зависит от регистра и ё; слово ищется целиком', () => {
    expect(highlight('Ёжики и Ежи, KYIV', new Set(['ежи', 'kyiv']))).toEqual([{ text: 'Ёжики и ', hit: false }, { text: 'Ежи', hit: true }, { text: ', ', hit: false }, { text: 'KYIV', hit: true }]);
  });
});

describe('индекс по журналу потока', () => {
  it('ход через поток: имя, реплика, размышление, ответ, шаг — находятся по словам (регистр, ё); сниппет, seq и itemId — чтобы пульт встал на элемент', () => {
    const dir = feedDir();
    const sid = randomUUID();
    const s = new SessionStream({ sessionId: sid, feedsDir: dir, now: ticker() });
    turn(s, 'a');
    const registry = new Registry();
    registry.add(sid, 'Редизайн клиента', 'p1');
    const idx = new SearchIndex({ feedsDir: dir, registry });
    const text = idx.query('привет');
    expect(text.results).toHaveLength(1);
    expect(text.results[0]).toMatchObject({ sessionId: sid, name: 'Редизайн клиента', projectId: 'p1', kind: 'text', matches: 1, itemId: expect.any(String), seq: expect.any(Number) });
    expect(text.results[0]!.snippet).toEqual([{ text: 'Привет', hit: true }, { text: ', мир a', hit: false }]);
    expect(text.truncated).toBe(false);
    expect(searchDataSchema.safeParse(text).success, JSON.stringify(text)).toBe(true);
    // ё → е и регистр: «Соберём» ищется как «соберем», «Думаю» — «думаю»
    expect(idx.query('СОБЕРЕМ').results.map((r) => [r.kind, plain(r.snippet)])).toEqual([['user', 'Соберём план по a']]);
    expect(idx.query('думаю').results.map((r) => r.kind)).toEqual(['text']);
    expect(idx.query('редизайн').results.map((r) => r.kind)).toEqual(['name']);
    expect(idx.query('редизайн').results[0]).not.toHaveProperty('itemId');
    // шаг: имя инструмента, путь файла и результат — один документ (вторая версия шага заменяет первую);
    // id — от рождения (tool_use, seq 7), seq — итоговой версии (результат, seq 8)
    const step = idx.query('a-a.ts');
    expect(step.results).toHaveLength(1);
    expect(step.results[0]).toMatchObject({ kind: 'step', itemId: 'b7', seq: 8 });
    expect(plain(step.results[0]!.snippet)).toContain('Edit');
    expect(idx.query('edit').results).toHaveLength(1);
    // все слова запроса должны найтись в одном элементе
    expect(idx.query('привет мир').results).toHaveLength(1);
    expect(idx.query('привет несуществующее')).toEqual({ results: [], truncated: false, tookMs: expect.any(Number) });
    // пустой запрос и запрос из однобуквенных слов — пусто без чтения журналов
    const empty = new SearchIndex({ feedsDir: dir, registry });
    expect(empty.query('  ')).toEqual({ results: [], truncated: false, tookMs: 0 });
    expect(empty.query('в а')).toEqual({ results: [], truncated: false, tookMs: 0 });
    expect(empty.size).toBe(0);
    s.close();
  });

  it('ранжирование: имя > реплика > текст > шаг, внутри вида — свежее раньше; kinds и limit/truncated; служебное не ищется', () => {
    const dir = feedDir();
    const sid = randomUUID();
    const s = new SessionStream({ sessionId: sid, feedsDir: dir, now: ticker() });
    s.emit({ type: 'event:session.init', model: 'сонет', permissionMode: 'default', mcpServers: [], tools: ['Read'] });
    s.user('План по портам');
    s.emit({ type: 'event:message.assistant', messageId: 'm1', block: { type: 'text', text: 'Старый план' } });
    s.emit({ type: 'event:message.assistant', messageId: 'm2', block: { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ss -ltnp | grep порт' } } });
    s.emit({ type: 'event:message.user', toolUseId: 't1', toolName: 'Bash', result: { stdout: 'порт 8790 слушает' } });
    s.emit({ type: 'event:message.assistant', messageId: 'm3', block: { type: 'text', text: 'Новый план' } });
    s.user('Ещё план');
    s.emit({ type: 'event:error', code: 'X', message: 'ошибка порта' });
    s.emit({ type: 'event:turn.result', subtype: 'success', numTurns: 1 });
    s.close();
    const registry = new Registry();
    registry.add(sid, 'План портов');
    const idx = new SearchIndex({ feedsDir: dir, registry });
    const all = idx.query('план');
    // имя, реплики (свежая раньше), ответы (свежий раньше); шаг — по «порт», не по «план»
    expect(all.results.map((r) => [r.kind, plain(r.snippet)])).toEqual([
      ['name', 'План портов'],
      ['user', 'Ещё план'], ['user', 'План по портам'],
      ['text', 'Новый план'], ['text', 'Старый план'],
    ]);
    // слово ищется целиком: «порт» — шаг (команда и результат); «порта» — ошибка текстом; «портам» — реплика
    const port = idx.query('ПОРТ');
    expect(port.results.map((r) => r.kind)).toEqual(['step']);
    // заголовок шага (команда), имя инструмента и результат — строками, без JSON с ключами
    expect(port.results[0]!.snippet).toEqual([{ text: 'ss -ltnp | grep ', hit: false }, { text: 'порт', hit: true }, { text: ' Bash ', hit: false }, { text: 'порт', hit: true }, { text: ' 8790 слушает', hit: false }]);
    expect(port.results[0]!.matches).toBe(2);
    expect(idx.query('порта').results.map((r) => [r.kind, plain(r.snippet)])).toEqual([['text', 'ошибка порта']]);
    expect(idx.query('портам').results.map((r) => r.kind)).toEqual(['user']);
    // notice «сессия готова» и итог хода не ищутся
    expect(idx.query('готова').results).toEqual([]);
    expect(idx.query('success').results).toEqual([]);
    // kinds: только реплики; пустой список — всё; limit: одна и truncated
    expect(idx.query('план', { kinds: ['user'] }).results.map((r) => r.kind)).toEqual(['user', 'user']);
    expect(idx.query('план', { kinds: ['step'] }).results).toEqual([]);
    expect(idx.query('план', { kinds: [] }).results).toHaveLength(5);
    const one = idx.query('план', { limit: 1 });
    expect(one.results.map((r) => r.kind)).toEqual(['name']);
    expect(one.truncated).toBe(true);
    expect(idx.query('план', { limit: 5 }).truncated).toBe(false);
    expect(idx.query('план', { limit: 1000 }).results).toHaveLength(5);
    expect(searchKindLabel('step')).toBe('Шаги');
    expect(port.tookMs).toBeGreaterThanOrEqual(0);
    // лимит делится по видам: частое слово в 120 ответах не вытесняет имя, реплику и шаг за пределы страницы
    const many = [...Array.from({ length: 120 }, (_, i) => `t${i}`), 'n', 'u', 's'].map((id) => ({ id, kind: (id[0] === 't' ? 'text' : id === 'n' ? 'name' : id === 'u' ? 'user' : 'step') as 'text' | 'name' | 'user' | 'step' }));
    // сортировка по рангу вида: имя, реплика, шаг... шаг — последний; порядок внутри входа сохраняется
    const ordered = [many[120]!, many[121]!, ...many.slice(0, 120), many[122]!];
    expect(spreadByKind(ordered, 30, (x) => x.kind).map((x) => x.id)).toEqual(['n', 'u', ...Array.from({ length: 27 }, (_, i) => `t${i}`), 's']);
    expect(spreadByKind(ordered, 1, (x) => x.kind).map((x) => x.id)).toEqual(['n']);
    expect(spreadByKind(ordered, 2, (x) => x.kind).map((x) => x.id)).toEqual(['n', 'u']);
    expect(spreadByKind(ordered, 100, (x) => x.kind)).toHaveLength(100);
    expect(spreadByKind(ordered.filter((x) => x.kind === 'text'), 30, (x) => x.kind)).toHaveLength(30);
  });

  it('обновление по hook\'ю: после первого чтения новые элементы — только через upsert (журнал не перечитывается); версии шага и снятая реплика — один документ', () => {
    const dir = feedDir();
    const sid = randomUUID();
    const s = new SessionStream({ sessionId: sid, feedsDir: dir, now: ticker() });
    turn(s, 'a');
    const registry = new Registry();
    registry.add(sid, 'Сессия');
    const idx = new SearchIndex({ feedsDir: dir, registry });
    expect(idx.query('привет').results).toHaveLength(1);
    expect(idx.size).toBe(1);
    // запись в журнал без hook'а — не видна (индекс не перечитывает файлы на каждом запросе)
    s.user('письмо пришло позже');
    expect(idx.query('письмо').results).toEqual([]);
    // элемент от потока (hook) — виден, с тем же itemId, что в ленте
    const item: FeedItem = { id: 'b77', v: 1, seq: 77, ts: 5000, kind: 'user', data: { text: 'письмо пришло позже', status: 'queued' } };
    idx.upsert(sid, item);
    expect(idx.query('письмо').results[0]).toMatchObject({ kind: 'user', itemId: 'b77', seq: 77, updatedAt: 5000, matches: 1 });
    // та же реплика со статусом sent — тот же документ (текст не менялся), позиция и время — новые
    idx.upsert(sid, { ...item, v: 2, seq: 78, ts: 6000, data: { text: 'письмо пришло позже', status: 'sent' } });
    expect(idx.query('письмо').results).toHaveLength(1);
    expect(idx.query('письмо').results[0]).toMatchObject({ seq: 78, updatedAt: 6000 });
    // снятая из очереди — не ищется; реплика делегирования — тоже; служебное — не документ
    idx.upsert(sid, { ...item, v: 3, seq: 79, data: { text: 'письмо пришло позже', status: 'dropped' } });
    expect(idx.query('письмо').results).toEqual([]);
    idx.upsert(sid, { id: 'b80', v: 1, seq: 80, ts: 7000, kind: 'user', data: { text: 'внутреннее поручение', status: 'sent', internal: true } });
    idx.upsert(sid, { id: 'b81', v: 1, seq: 81, ts: 7100, kind: 'notice', data: { text: 'заметка' } });
    expect(idx.query('поручение').results).toEqual([]);
    expect(idx.query('заметка').results).toEqual([]);
    // шаг: вторая версия (результат) заменяет первую — одна находка, сниппет умеет показывать результат
    const tool: FeedItem = { id: 'b90', v: 1, seq: 90, ts: 9000, kind: 'tool', data: { callId: 'c1', tool: 'Bash', title: 'ls -la', status: 'running', input: { command: 'ls -la' } } };
    idx.upsert(sid, tool);
    expect(idx.query('ls').results).toHaveLength(1);
    idx.upsert(sid, { ...tool, v: 2, seq: 91, ts: 9500, data: { ...tool.data, status: 'done', result: { stdout: 'итог списания' } } });
    expect(idx.query('ls').results).toHaveLength(1);
    expect(idx.query('списания').results[0]).toMatchObject({ kind: 'step', itemId: 'b90', seq: 91 });
    // результат с null-полями (Edit из Claude Code: originalFile: null, structuredPatch: null) — не роняет индекс (22.12: адаптер беты)
    const edit: FeedItem = { id: 'b95', v: 1, seq: 95, ts: 9700, kind: 'tool', data: { callId: 'c2', tool: 'Edit', title: 'README.md', status: 'done', input: { file_path: 'README.md' }, result: { filePath: 'README.md', originalFile: null, structuredPatch: null } } };
    expect(() => idx.upsert(sid, edit)).not.toThrow();
    expect(idx.query('README').results.some((r) => r.itemId === 'b95')).toBe(true);
    // до hook'а: сессию, которую ещё не читали, upsert не трогает — читает целиком при первом запросе
    const other = randomUUID();
    registry.add(other, 'Другая');
    idx.upsert(other, { id: 'bx', v: 1, seq: 1, ts: 1, kind: 'user', data: { text: 'мимо', status: 'sent' } });
    expect(idx.query('мимо').results).toEqual([]);
    // сессию удалили из реестра — находок нет (и при следующем запросе она не воскреснет)
    registry.sessions.delete(sid);
    expect(idx.query('привет').results).toEqual([]);
    expect(idx.size).toBe(1);
    s.close();
  });

  it('переименование и удаление подхватываются при запросе; пустая сессия (журнала нет) — индексируется имя', () => {
    const dir = feedDir();
    const a = randomUUID();
    const b = randomUUID();
    const s = new SessionStream({ sessionId: a, feedsDir: dir });
    s.user('раз');
    s.close();
    const registry = new Registry();
    registry.add(a, 'Старое имя');
    registry.add(b, 'Пустая сессия');
    const idx = new SearchIndex({ feedsDir: dir, registry });
    expect(idx.query('старое').results.map((r) => r.kind)).toEqual(['name']);
    expect(idx.query('пустая').results.map((r) => r.kind)).toEqual(['name']);
    expect(idx.size).toBe(2);
    registry.sessions.get(a)!.name = 'Новое имя';
    registry.sessions.delete(b);
    expect(idx.query('старое').results).toEqual([]);
    expect(idx.query('новое').results).toHaveLength(1);
    expect(idx.query('пустая').results).toEqual([]);
    expect(idx.size).toBe(1);
  });

  it('рестарт: новый индекс по той же папке журналов и реестру — те же находки (перестройка из файлов)', () => {
    const dir = feedDir();
    const sid = randomUUID();
    const s = new SessionStream({ sessionId: sid, feedsDir: dir, now: ticker() });
    turn(s, 'a');
    turn(s, 'b', 'Вторая реплика');
    s.close();
    const registry = new Registry();
    registry.add(sid, 'Сессия');
    const before = new SearchIndex({ feedsDir: dir, registry }).query('привет');
    const after = new SearchIndex({ feedsDir: dir, registry }).query('привет');
    expect(after).toEqual({ ...before, tookMs: after.tookMs });
    expect(after.results.map((r) => plain(r.snippet))).toEqual(['Привет, мир b', 'Привет, мир a']);
    expect(searchHitSchema.safeParse(after.results[0]).success).toBe(true);
    // реплики после рестарта: id и версия — из iv журнала, статус — из записи
    expect(replayItems([{ t: 'u', seq: 3, ts: 1, text: 'раз', status: 'sent', iv: { id: 'b3', v: 2 } }]).map((i) => [i.id, i.v, (i as { data: { status: string } }).data.status])).toEqual([['b3', 2, 'sent']]);
  });
});

/** Клиент без сокета: уровень ставит конструктор, кадры копятся. */
class Local implements HubConn {
  readonly frames: Frame[] = [];
  private n = 0;
  constructor(readonly id: string, readonly level: 1 | 2) {}
  send(f: Frame): void { this.frames.push(f); }
  async ask(hub: Hub, frame: object): Promise<Frame> {
    const from = this.frames.length;
    const id = `r${++this.n}`;
    await hub.command(this, { v: ENVELOPE_VERSION, ts: 1, id, ...frame });
    return this.frames.slice(from).find((f) => f['id'] === id)!;
  }
}

async function ready(hub: Hub, level: 1 | 2, id = `c${level}`): Promise<Local> {
  const c = new Local(id, level);
  hub.add(c);
  await hub.command(c, { v: ENVELOPE_VERSION, ts: 1, id: 'h', type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) });
  return c;
}

describe('команда cmd:search.query в хабе', () => {
  it('живое: элементы потока попадают в индекс hook\'ом (без перечитывания), локальному — можно; уровень 1 — UNSUPPORTED; возможность search — в ack', async () => {
    const dir = feedDir();
    const registry = new Registry();
    const hub = new Hub({ feedsDir: dir, version: 't', registry });
    const sid = randomUUID();
    registry.add(sid, 'Поиск в хабе');
    expect(hub.features()).toContain('search');
    hub.user(sid, 'первая реплика');
    const c = await ready(hub, 2);
    expect(c.frames.find((f) => f['ok'] === true)).toMatchObject({ data: { features: expect.arrayContaining(['search']) } });
    const first = await c.ask(hub, { type: 'cmd:search.query', query: 'первая' });
    expect(first['ok'], JSON.stringify(first)).toBe(true);
    expect(data(first)['results']).toMatchObject([{ sessionId: sid, kind: 'user', name: 'Поиск в хабе' }]);
    // запись в журнал без hook'а не видна: сессия уже прочитана
    appendFileSync(join(dir, `${sid}.jsonl`), `${JSON.stringify({ t: 'u', seq: 500, ts: 5, text: 'мимо hook' })}\n`);
    expect(data(await c.ask(hub, { type: 'cmd:search.query', query: 'мимо' }))['results']).toEqual([]);
    // элемент от движка — через hook: дописанный блок текста; секрет в сниппете замаскирован на сервере
    hub.emit(sid, { type: 'event:message.assistant', messageId: 'm1', block: { type: 'text', text: 'ответ с ключом sk-ant-api03-AbCdEf0123456789AbCd и словами' } });
    const hit = data(await c.ask(hub, { type: 'cmd:search.query', query: 'ключом', kinds: ['text'], limit: 5 }));
    expect(hit['truncated']).toBe(false);
    expect((hit['results'] as Array<{ snippet: Parts }>)[0]!.snippet).toEqual([{ text: 'ответ с ', hit: false }, { text: 'ключом', hit: true }, { text: ' sk-*** и словами', hit: false }]);
    expect(hit['tookMs']).toEqual(expect.any(Number));
    expect(data(await c.ask(hub, { type: 'cmd:search.query', query: 'поиск' }))['results']).toMatchObject([{ kind: 'name', name: 'Поиск в хабе' }]);
    // сессия удалена — из поиска тоже
    hub.drop(sid);
    registry.sessions.delete(sid);
    expect(data(await c.ask(hub, { type: 'cmd:search.query', query: 'первая' }))['results']).toEqual([]);
    // уровень 1 — не умеет
    const old = await ready(hub, 1, 'old');
    expect(await old.ask(hub, { type: 'cmd:search.query', query: 'x' })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    hub.remove(c);
    hub.remove(old);
  });

  it('рестарт хаба: новый Hub по той же папке — находит старое; разогрев в фоне (по сессии за так) строит индекс до первого запроса', async () => {
    const dir = feedDir();
    const registry = new Registry();
    const sid = randomUUID();
    registry.add(sid, 'После рестарта');
    const h1 = new Hub({ feedsDir: dir, version: 't', registry });
    h1.user(sid, 'реплика: рестарт');
    h1.emit(sid, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'ответ: рестарт' } });
    const h2 = new Hub({ feedsDir: dir, version: 't', registry });
    const c2 = await ready(h2, 2);
    expect(data(await c2.ask(h2, { type: 'cmd:search.query', query: 'рестарт' }))['results']).toHaveLength(2);
    // разогрев: сессия в реестре, индекс ещё пуст — stream() планирует чтение; после двух тактов индекс готов без запроса
    const h3 = new Hub({ feedsDir: dir, version: 't', registry });
    h3.stream(sid);
    await new Promise((r) => setImmediate(() => setImmediate(r)));
    const c3 = await ready(h3, 2);
    const warm = data(await c3.ask(h3, { type: 'cmd:search.query', query: 'рестарт' }));
    expect(warm['results']).toHaveLength(2);
    expect(warm['tookMs']).toBeLessThanOrEqual(5);
    h3.remove(c3);
    h2.remove(c2);
  });

  it('снаружи по ключу: устройство без права read — err UNAUTHORIZED только на эту команду (соединение живёт), с read — находит', async () => {
    const dir = feedDir();
    const registry = new Registry();
    const devices = new DeviceRegistry(new MemoryDeviceStore(), Date.now, () => undefined);
    await devices.load();
    const pairing = new Pairing({ publicOrigin: 'https://perimeter.example' });
    const hub = new Hub({ feedsDir: dir, version: 't', registry, devices, pairing });
    const server = await startHubServer({ port: 0, feedsDir: dir, version: 't', hub, registry, devices, pairing, publicOrigin: 'https://perimeter.example' });
    servers.push(server);
    const sid = randomUUID();
    registry.add(sid, 'Внешняя');
    hub.user(sid, 'реплика для телефона');
    const make = async (name: string, rights: DeviceInfo['rights']): Promise<{ keys: CryptoKeyPair; id: string }> => {
      const keys = await generateDeviceKey();
      const pubkey = await exportDeviceKey(keys.publicKey);
      const id = await deviceFingerprint(pubkey);
      expect(devices.add({ id, name, platform: 'iOS · Safari', rights, pubkey }), 'реестр полон').not.toBeNull();
      return { keys, id };
    };
    const entered = async (d: { keys: CryptoKeyPair; id: string }): Promise<Frame[] & { cmd(f: object): Promise<Frame>; close(): void }> => {
      const frames: Frame[] = [];
      let n = 0;
      const pending = new Map<string, { res: (f: Frame) => void; rej: (e: Error) => void }>();
      const ws = new WebSocket(server.url, { headers: { Origin: 'https://perimeter.example', 'X-Perimeter-Via': 'caddy' }, handshakeTimeout: 3000 });
      // обработчик — до open: вызов приходит первым кадром, сразу после рукопожатия сокета
      ws.on('message', (raw) => {
        const f = JSON.parse(String(raw)) as Frame;
        frames.push(f);
        const p = typeof f['id'] === 'string' ? pending.get(f['id']) : undefined;
        if (p) { pending.delete(f['id'] as string); p.res(f); }
      });
      await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
      const cmd = (f: object): Promise<Frame> => new Promise((res, rej) => { const id = `p${++n}`; pending.set(id, { res, rej }); ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: 1, id, ...f })); });
      const deadline = Date.now() + 3000;
      while (!frames.some((f) => f['type'] === 'event:auth.challenge')) { if (Date.now() > deadline) throw new Error('вызов не пришёл первым кадром'); await new Promise((r) => setTimeout(r, 10)); }
      const nonce = String(frames.find((f) => f['type'] === 'event:auth.challenge')!['nonce']);
      const sig = await signDeviceNonce(d.keys.privateKey, nonce);
      const hello = await cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device: d.id, nonce, alg: 'ES256', sig } });
      if (hello['ok'] !== true) throw new Error(`рукопожатие не прошло: ${JSON.stringify(hello)}`);
      return Object.assign(frames, { cmd, close: () => ws.close() });
    };
    const w = await entered(await make('Без чтения', ['write', 'perm']));
    const r = await entered(await make('Читатель', ['read']));
    try {
      const denied = await w.cmd({ type: 'cmd:search.query', query: 'телефона' });
      expect(denied).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'read', command: 'cmd:search.query' } });
      // соединение живёт: ping отвечает
      expect((await w.cmd({ type: 'cmd:ping' }))['ok']).toBe(true);
      const allowed = await r.cmd({ type: 'cmd:search.query', query: 'телефона' });
      expect(allowed['ok'], JSON.stringify(allowed)).toBe(true);
      expect(data(allowed)['results']).toMatchObject([{ sessionId: sid, kind: 'user', name: 'Внешняя' }]);
      expect(r.find((f) => f['ok'] === true)).toMatchObject({ data: { proto: 2, features: expect.arrayContaining(['search', 'device.auth']) } });
    } finally { w.close(); r.close(); }
  });
});

describe('синтетика: запрос не сканирует тексты', () => {
  it('5 МБ текста в одной сессии: построение — до пары секунд, запрос по частому и редкому слову — миллисекунды (числа — в консоль)', () => {
    const dir = feedDir();
    const sid = randomUUID();
    // 5 МБ ≈ 320 записей по 16 КБ текста (как режет журнал и проектор): слова из словаря в 2 000, частое слово — в каждой записи;
    // редкое — первым словом записи (хвост записи проектор режет до 16 КБ)
    const vocab = Array.from({ length: 2000 }, (_, i) => `слово${i}`);
    let x = 1;
    const rnd = (): number => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
    const lines: string[] = [];
    for (let i = 0; i < 320; i++) {
      const parts: string[] = [i === 217 ? 'редчайший' : 'контекст'];
      let len = parts[0]!.length;
      while (len < 16 * 1024) { const w = vocab[Math.floor(rnd() * vocab.length)]!; parts.push(w); len += w.length + 1; }
      lines.push(JSON.stringify({ t: 'e', seq: i, ts: 1_700_000_000_000 + i, f: { v: 1, ts: 1, sessionId: sid, seq: i, type: 'event:message.assistant', messageId: `m${i}`, block: { type: 'text', text: parts.join(' ') } }, iv: { id: `b${i}`, v: 1 } }));
    }
    writeFileSync(join(dir, `${sid}.jsonl`), `${lines.join('\n')}\n`);
    const registry = new Registry();
    registry.add(sid, 'Большая');
    const idx = new SearchIndex({ feedsDir: dir, registry });
    // построение — отдельно (первый запрос после рестарта платит за него); бюджет §4 — про запрос по готовому индексу
    const t0 = performance.now();
    idx.ensure();
    const buildMs = performance.now() - t0;
    expect(idx.size).toBe(1);
    const common = idx.query('контекст', { limit: 100 });
    expect(common.results).toHaveLength(100);
    expect(common.truncated).toBe(true);
    expect(hits(common.results[0]!.snippet)).toEqual(['контекст']);
    const t1 = performance.now();
    const rare = idx.query('редчайший');
    const rareMs = performance.now() - t1;
    expect(rare.results).toHaveLength(1);
    expect(rare.results[0]).toMatchObject({ itemId: 'b217' });
    const t2 = performance.now();
    for (let i = 0; i < 50; i++) idx.query(`слово${i}`);
    const avgMs = (performance.now() - t2) / 50;
    console.log(`[search] 5 МБ: построение ${buildMs.toFixed(0)} мс, частое слово ${common.tookMs} мс, редкое ${rareMs.toFixed(2)} мс, среднее по словарю ${avgMs.toFixed(2)} мс`);
    expect(buildMs).toBeLessThan(5000);
    expect(avgMs).toBeLessThan(20);
    expect(common.tookMs).toBeLessThan(300);
  });
});
