// Замер поиска по сессиям (этап 3, Э3-7a) на синтетике: 100 МБ текста ленты (бюджет §4 scope-v1: результат по всем
// средам меньше 300 мс) — сколько занимает построение индекса из журналов и запросы по нему, память. Журналы —
// настоящие записи <данные>/feeds/<sessionId>.jsonl (блоки текста по 16 КБ, как режет журнал и проектор; вперемешку
// реплики и вызовы инструментов), слова — словарь с распределением «немного частых, много редких».
//   npx tsx packages/hub/scripts/bench-search.ts [МБ текста, по умолчанию 100]
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SearchIndex, maskSecrets } from '../src/search.js';
import type { SessionSummaryV2 } from '@perimeter/protocol';

const MB = Number(process.argv[2] ?? '100');
const CHARS = Math.ceil((MB * 1024 * 1024) / 1.9); // кириллица по 2 байта и пробелы по одному — в среднем 1,9 байта на знак
const SESSIONS = 20;
const BLOCK = 16 * 1024;
const blocksPerSession = Math.ceil(CHARS / SESSIONS / BLOCK);
const dir = mkdtempSync(join(tmpdir(), 'pm-bench-search-'));

/** Словарь: 40 частых слов (служебные, тема), дальше — редкие составные. */
const common = 'и в на по для что как не это если потом чтобы или где когда уже просто очень нужно можно было'.split(' ');
const topic = 'сессия лента журнал поиск индекс хаб пульт сервер порт реплика ответ шаг инструмент ошибка настройка проект задача клиент телефон модель аккаунт профиль перенос спаривание устройство ключ право разрешение'.split(' ');
const stems = ['конфиг', 'запрос', 'ответ', 'файл', 'строка', 'тест', 'сборка', 'релиз', 'обновление', 'канал', 'сокет', 'кадр', 'подписка', 'догон', 'снапшот', 'страница', 'элемент', 'версия', 'дельта', 'батч'];
const tails = ['а', 'и', 'ой', 'у', 'ем', 'ах', 'ами', 'е', 'ы', 'ю'];
const rare = Array.from({ length: 1200 }, (_, i) => `${stems[i % stems.length]}${Math.floor(i / stems.length) + 2}${tails[i % tails.length]!}`);
const vocab = [...common, ...topic, ...rare];
/** Частые — часто: степень искажает равномерное распределение к началу словаря. */
let x = 12345;
const rnd = (): number => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
const pick = (): string => vocab[Math.floor(Math.pow(rnd(), 2.2) * vocab.length)]!;

function text(n: number): string {
  const parts: string[] = [];
  let len = 0;
  while (len < n) { const w = pick(); parts.push(w); len += w.length + 1; }
  return parts.join(' ');
}

let seq = 0;
/** Запись события с номером seq: номер, кадр и iv — один и тот же номер (иначе id элементов столкнутся). */
const rec = (sessionId: string, f: Record<string, unknown>, withIv = true): string => {
  const n = seq++;
  return JSON.stringify({ t: 'e', seq: n, ts: 1_700_000_000_000 + n, f: { v: 1, ts: 1, sessionId, seq: n, ...f }, ...(withIv ? { iv: { id: `b${n}`, v: 1 } } : {}) });
};
/** Вторая версия шага (результат приклеивает к готовому элементу): id — элемента вызова, версия 2. */
const recResult = (sessionId: string, itemId: string, f: Record<string, unknown>): string => {
  const n = seq++;
  return JSON.stringify({ t: 'e', seq: n, ts: 1_700_000_000_000 + n, f: { v: 1, ts: 1, sessionId, seq: n, ...f }, iv: { id: itemId, v: 2 } });
};
const recUser = (sessionId: string, text: string): string => {
  const n = seq++;
  return JSON.stringify({ t: 'u', seq: n, ts: 1_700_000_000_000 + n, text, iv: { id: `b${n}`, v: 1 } });
};
const sessions: SessionSummaryV2[] = [];
let bytes = 0;
let textBytes = 0;
const t0 = performance.now();
for (let s = 0; s < SESSIONS; s++) {
  const id = randomUUID();
  sessions.push({ id, name: `Сессия ${s + 1}: ${topic[s % topic.length]} и ${topic[(s * 7) % topic.length]}`, state: 'idle', needs: null, projectId: s % 3 === 0 ? 'p1' : undefined });
  seq = 0;
  const lines: string[] = [];
  for (let b = 0; b < blocksPerSession; b++) {
    const t = text(BLOCK);
    textBytes += Buffer.byteLength(t, 'utf8');
    lines.push(rec(id, { type: 'event:message.assistant', messageId: `m${b}`, block: { type: b % 5 === 0 ? 'thinking' : 'text', ...(b % 5 === 0 ? { thinking: t } : { text: t }) } }));
    if (b % 4 === 1) {
      const call = rec(id, { type: 'event:message.assistant', messageId: `m${b}u`, block: { type: 'tool_use', id: `t${b}`, name: 'Bash', input: { command: text(80) } } });
      const itemId = (JSON.parse(call) as { iv: { id: string } }).iv.id;
      lines.push(call);
      const out = text(600);
      textBytes += Buffer.byteLength(out, 'utf8');
      lines.push(recResult(id, itemId, { type: 'event:message.user', toolUseId: `t${b}`, toolName: 'Bash', result: { stdout: out, stderr: '' } }));
    }
    if (b % 10 === 7) { const u = text(200); textBytes += Buffer.byteLength(u, 'utf8'); lines.push(recUser(id, u)); }
  }
  const body = `${lines.join('\n')}\n`;
  bytes += Buffer.byteLength(body, 'utf8');
  writeFileSync(join(dir, `${id}.jsonl`), body);
}
const genMs = performance.now() - t0;
const diskBytes = sessions.reduce((n, s) => n + statSync(join(dir, `${s.id}.jsonl`)).size, 0);
console.log(`синтетика: ${SESSIONS} сессий, ${(textBytes / 1024 / 1024).toFixed(0)} МБ текста ленты, журнал ${((diskBytes) / 1024 / 1024).toFixed(0)} МБ на диске; генерация ${genMs.toFixed(0)} мс`);

const registry = {
  list: () => sessions,
  summary: (id: string) => sessions.find((s) => s.id === id),
};
const heap = (): number => Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
const idx = new SearchIndex({ feedsDir: dir, registry });
const h0 = heap();
const t1 = performance.now();
idx.ensure();
const buildMs = performance.now() - t1;
const h1 = heap();
console.log(`построение (ensure, синхронно): ${buildMs.toFixed(0)} мс; куча ${h0} → ${h1} МБ (+${h1 - h0})`);

const q = (query: string, o?: { limit?: number; kinds?: ('name' | 'user' | 'text' | 'step')[] }): [number, number, boolean] => {
  // лучший из пяти — как смотрят на «сколько занимает запрос» без холодного старта
  let best = Infinity;
  let r = { results: [] as unknown[], truncated: false, tookMs: 0 };
  for (let i = 0; i < 5; i++) { const s = performance.now(); r = idx.query(query, o); best = Math.min(best, performance.now() - s); }
  return [best, r.results.length, r.truncated];
};
const row = (label: string, [ms, n, tr]: [number, number, boolean]): void => console.log(`  ${label.padEnd(56)} ${ms.toFixed(1).padStart(7)} мс   ${String(n).padStart(3)} находок${tr ? ' (truncated)' : ''}`);
console.log('запросы (лучший из 5):');
row('частое слово «что» (в каждом блоке), limit 30', q('что'));
row('частое слово «что», limit 100', q('что', { limit: 100 }));
row('частое «сессия», limit 30', q('сессия'));
row('два частых слова AND «поиск индекс», limit 30', q('поиск индекс'));
row('редкое составное «конфиг17а», limit 30', q('конфиг17а'));
row('редкое + частое «конфиг17а сессия»', q('конфиг17а сессия'));
row('имя «Сессия 7» (число — слово)', q('сессия 7', { kinds: ['name'] }));
row('слово которого нет', q('такогослованет'));
row('только реплики «что», kinds [user]', q('что', { kinds: ['user'] }));
row('только шаги «что», kinds [step]', q('что', { kinds: ['step'] }));
console.log(`маска секретов на сниппете 240 знаков: ${((): string => { const s = 'код sk-ant-api03-AbCdEf0123456789 и Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc def '.repeat(4); const t = performance.now(); for (let i = 0; i < 1000; i++) maskSecrets(s); return ((performance.now() - t) / 1000).toFixed(3); })()} мс`);
// разогрев в фоне — тот же объём по сессии за так
const idx2 = new SearchIndex({ feedsDir: dir, registry });
const t2 = performance.now();
idx2.warm();
await new Promise<void>((r) => { const t = setInterval(() => { if ((idx2 as unknown as { warming: boolean }).warming === false) { clearInterval(t); r(); } }, 5); });
console.log(`разогрев в фоне (warm, по сессии за так): ${(performance.now() - t2).toFixed(0)} мс до готовности, сессий ${idx2.size}`);
rmSync(dir, { recursive: true, force: true });
