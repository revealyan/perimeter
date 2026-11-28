// Что шлёт SDK при /compact: порядок system/status (compacting → null + compact_result), system/compact_boundary
// (pre/post токены, длительность), user-сообщения команды и итог хода. Настоящий CLI + подставной шлюз — без токенов.
//   npx tsx scripts/probe-compact.ts
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { startFakeGateway } from './fake-gateway.js';

const home = mkdtempSync(join(tmpdir(), 'probe-compact-'));
const cwd = join(home, 'proj'); mkdirSync(cwd);
const gw = await startFakeGateway({ reply: 'ок, краткое содержание: поздоровались' });
const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
delete (env as Record<string, string | undefined>)['ANTHROPIC_API_KEY'];

const items: SDKUserMessage[] = []; let wake: (() => void) | null = null;
const push = (text: string) => { items.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' }); wake?.(); };
async function* input(): AsyncIterable<SDKUserMessage> { for (;;) { while (items.length) yield items.shift()!; await new Promise<void>((r) => { wake = r; }); wake = null; } }

const t0 = Date.now();
const q = query({ prompt: input(), options: { cwd, env, model: 'claude-sonnet-4-5', permissionMode: 'default' } });
let results = 0;
push('привет');
for await (const m of q) {
  const r = m as Record<string, unknown>;
  const sub = typeof r['subtype'] === 'string' ? `/${r['subtype']}` : '';
  const extra: Record<string, unknown> = {};
  for (const k of ['status', 'compact_result', 'compact_error', 'compact_metadata', 'result', 'is_error', 'isReplay', 'isSynthetic', 'parent_tool_use_id']) if (r[k] !== undefined) extra[k] = r[k];
  if (m.type === 'user' || m.type === 'assistant') extra['content'] = JSON.stringify(m.message.content).slice(0, 200);
  if (m.type !== 'stream_event') console.log(`${Date.now() - t0}мс ${m.type}${sub}`, JSON.stringify(extra));
  if (m.type === 'result') {
    results++;
    if (results === 1) push('/compact');
    else break;
  }
}
q.close();
await gw.close();
process.exit(0);
