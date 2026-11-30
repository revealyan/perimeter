// Что шлёт SDK, когда реплика приходит во время хода: есть ли эхо user-сообщения, когда реплика попадает
// в запрос к модели, и что происходит с репликой, пришедшей после последнего запроса хода (новый ход сам?).
// Настоящий CLI + подставной шлюз — без токенов.
//   npx tsx scripts/probe-queue.ts
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { startFakeGateway } from './fake-gateway.js';

const home = mkdtempSync(join(tmpdir(), 'probe-queue-'));
const cwd = join(home, 'proj'); mkdirSync(cwd);
const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
delete (env as Record<string, string | undefined>)['ANTHROPIC_API_KEY'];

const texts = ['первое', 'второе (в очереди)', 'третье (после результата)'];
const gw = await startFakeGateway({
  script: (n) => (n === 1 ? { toolUse: { name: 'Bash', input: { command: 'echo hi' } } } : n === 2 ? { delayMs: 4000, text: 'ответ после инструмента' } : { text: `ответ ${n}` }),
});
env.ANTHROPIC_BASE_URL = gw.url;

const items: SDKUserMessage[] = []; let wake: (() => void) | null = null;
const push = (text: string) => { items.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' }); wake?.(); };
async function* input(): AsyncIterable<SDKUserMessage> {
  for (;;) {
    while (items.length) yield items.shift()!;
    await new Promise<void>((r) => { wake = r; });
    wake = null;
  }
}

const t0 = Date.now();
const at = () => `${String(Date.now() - t0).padStart(5)}мс`;
const log = (...a: unknown[]) => console.log(at(), ...a);
const q = query({
  prompt: input(),
  options: { cwd, env, model: 'claude-sonnet-4-5', permissionMode: 'default', canUseTool: async () => ({ behavior: 'allow', updatedInput: undefined }) } as never,
});
let results = 0; let pushedSecond = false; let pushedThird = false;
push(texts[0]);
log('push', texts[0]);
const report = () => {
  for (const [i, r] of gw.requests.entries()) {
    const msgs = Array.isArray(r.body['messages']) ? r.body['messages'] as Array<{ role: string; content: unknown }> : [];
    const blob = JSON.stringify(msgs);
    log(`  запрос ${i + 1}: ролей ${msgs.length}; содержит:`, texts.map((t, k) => `${k + 1}=${blob.includes(t)}`).join(' '), '| последний:', msgs.at(-1)?.role, JSON.stringify(msgs.at(-1)?.content).slice(0, 120));
  }
};
for await (const m of q) {
  const r = m as Record<string, unknown>;
  const sub = typeof r['subtype'] === 'string' ? `/${r['subtype']}` : '';
  let brief = '';
  if (m.type === 'user' || m.type === 'assistant') brief = ` parent=${String(r['parent_tool_use_id'])} ${JSON.stringify(m.message.content).slice(0, 160)}`;
  if (m.type === 'stream_event') brief = ` ${(m as { event: { type: string } }).event.type}`;
  if (m.type !== 'stream_event') log(`${m.type}${sub}`, brief);
  if (m.type === 'user' && !pushedSecond) { pushedSecond = true; push(texts[1]); log('PUSH', texts[1]); }
  if (m.type === 'result') {
    results++;
    log('RESULT', results, 'is_error=', r['is_error']);
    report();
    if (results === 1) { pushedThird = true; push(texts[2]); log('PUSH', texts[2]); }
    else break;
  // (сценарий interrupt ниже — отдельный запуск с INTERRUPT=1)
  }
}
log('конец цикла; results =', results, 'pushedSecond =', pushedSecond, 'pushedThird =', pushedThird);
q.close();
await gw.close();
// что и когда записалось в транскрипт
const proj = join(home, '.claude', 'projects');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
for (const f of walk(proj).filter((p) => p.endsWith('.jsonl'))) {
  const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  log('транскрипт', lines.length, 'записей:');
  for (const l of lines) log('  ', l['type'], l['timestamp'], JSON.stringify((l['message'] as { content?: unknown } | undefined)?.content ?? '').slice(0, 100));
}
process.exit(0);
