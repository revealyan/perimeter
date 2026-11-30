// Реплика пришла во время хода, затем interrupt: держит ли CLI её в своей очереди (новый ход стартует сам)
// или выбрасывает? Настоящий CLI + подставной шлюз.   INTERRUPT=1 npx tsx scripts/probe-queue-interrupt.ts
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { startFakeGateway } from './fake-gateway.js';

const home = mkdtempSync(join(tmpdir(), 'probe-qi-'));
const cwd = join(home, 'proj'); mkdirSync(cwd);
const gw = await startFakeGateway({ script: (n) => (n === 1 ? { toolUse: { name: 'Bash', input: { command: 'sleep 4 && echo hi' } } } : { delayMs: 3000, text: `ответ ${n}` }) });
const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
delete (env as Record<string, string | undefined>)['ANTHROPIC_API_KEY'];
const items: SDKUserMessage[] = []; let wake: (() => void) | null = null;
const push = (text: string) => { items.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' }); wake?.(); };
async function* input(): AsyncIterable<SDKUserMessage> { for (;;) { while (items.length) yield items.shift()!; await new Promise<void>((r) => { wake = r; }); wake = null; } }
const t0 = Date.now(); const log = (...a: unknown[]) => console.log(`${String(Date.now() - t0).padStart(5)}мс`, ...a);
const q = query({ prompt: input(), options: { cwd, env, model: 'claude-sonnet-4-5', permissionMode: 'default', canUseTool: async () => ({ behavior: 'allow', updatedInput: undefined }) } as never });
push('первое');
let results = 0; let pushed = false; let interrupted = false;
const timer = setTimeout(async () => { interrupted = true; log('INTERRUPT'); await q.interrupt(); }, 3500);
for await (const m of q) {
  if (m.type === 'stream_event') continue;
  const r = m as Record<string, unknown>;
  const sub = typeof r['subtype'] === 'string' ? `/${r['subtype']}` : '';
  let brief = '';
  if (m.type === 'user' || m.type === 'assistant') brief = ` ${JSON.stringify(m.message.content).slice(0, 120)}`;
  log(`${m.type}${sub}`, brief, m.type === 'result' ? JSON.stringify({ is_error: r['is_error'], subtype: r['subtype'] }) : '');
  if (m.type === 'assistant' && !pushed) { pushed = true; push('второе (до interrupt)'); log('PUSH второе'); }
  if (m.type === 'result') {
    results++;
    if (results === 1) { clearTimeout(timer); log('ждём 6с — стартует ли новый ход с «второе» сам'); await new Promise((res) => setTimeout(res, 6000)); }
    else break;
  }
}
if (!interrupted) clearTimeout(timer);
log('конец; results =', results, 'запросов к шлюзу =', gw.requests.length);
q.close(); await gw.close(); process.exit(0);
