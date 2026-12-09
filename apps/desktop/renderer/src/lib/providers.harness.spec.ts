// H0.3 на клиенте: способности с сервера (hello.harnesses) важнее зашитой таблицы; старый supervisor без них — таблица.
import { describe, expect, it } from 'vitest';
import type { HarnessInfo } from '@perimeter/protocol';
import { PROVIDERS, has, harnessIdOf, harnessOf, providerOf } from './providers';
import { resolveSlot } from './providerSlot';

const claude: HarnessInfo = { id: 'claude', name: 'Claude Code', version: '2.1.337', installed: true, caps: { topology: 'process-per-session', queue: 'cli', permissions: 'cards', cost: true } };
// сервер говорит: у Codex в этой версии нет плана и появилась детализация контекста — расходимся с таблицей
const codex: HarnessInfo = { id: 'codex', name: 'Codex', installed: true, caps: { queue: 'steer', permissions: 'policy', plan: false, contextBreakdown: true } };
const gemini: HarnessInfo = { id: 'gemini', name: 'Gemini CLI', installed: false, caps: { queue: 'client', plan: false, cost: true } };
const harnesses = [claude, codex, gemini];

describe('harnessOf: способности харнеса сессии', () => {
  it('id сессии: harness → provider → claude; готовое описание — по его id', () => {
    expect(harnessIdOf({ harness: 'gemini', provider: 'codex' })).toBe('gemini');
    expect(harnessIdOf({ provider: 'codex' })).toBe('codex');
    expect(harnessIdOf({})).toBe('claude');
    expect(harnessIdOf(undefined)).toBe('claude');
    expect(harnessIdOf(PROVIDERS.codex)).toBe('codex');
  });

  it('вид сессии с id (uuid сессии) — не описание провайдера: харнес по harness/provider, иначе claude (стенд 07.12: «Контекст» терял реализацию Claude)', () => {
    // как SessionView клиента: свой id (uuid), harness/provider — необязательные
    type View = { id: string; name: string; state: string; items: unknown[]; harness?: string; provider?: string };
    const view: View = { id: '4265f11d-e860-47ad-9b54-306e22e68390', name: 'сессия', state: 'idle', items: [] };
    expect(harnessIdOf(view)).toBe('claude');
    expect(harnessOf(view, harnesses)).toMatchObject({ id: 'claude', name: 'Claude Code', caps: PROVIDERS.claude.caps });
    expect(harnessIdOf({ ...view, provider: 'codex' })).toBe('codex');
    expect(harnessIdOf({ ...view, harness: 'gemini' })).toBe('gemini');
    expect(resolveSlot({ byProvider: { claude: () => null } }, view, harnesses)).not.toBeNull();
  });

  it('способности с сервера важнее таблицы: что сервер прислал — его, остальное — из таблицы по id', () => {
    const h = harnessOf({ harness: 'codex' }, harnesses);
    expect(h).toMatchObject({ id: 'codex', name: 'Codex', caps: { permissions: 'policy', plan: false, contextBreakdown: true } });
    // серверные ключи, которых окно не знает (queue, topology), в caps не тащим
    expect(h.caps).not.toHaveProperty('queue');
    expect(Object.keys(h.caps).sort()).toEqual(Object.keys(PROVIDERS.codex.caps).sort());
    // не прислал — из таблицы Codex
    expect(h.caps.reasoning).toBe('summary');
    expect(h.caps.turnDiff).toBe(true);
    expect(h.caps.cost).toBe(false);
    expect(has(h, 'plan')).toBe(false);
    expect(has(h, 'contextBreakdown')).toBe(true);
  });

  it('старый supervisor без harnesses → таблица; id таблице незнаком — запасные способности Claude, но id и имя сессии', () => {
    expect(harnessOf({ harness: 'codex' }, undefined)).toBe(PROVIDERS.codex);
    expect(harnessOf({ harness: 'codex' }, [])).toBe(PROVIDERS.codex);
    expect(harnessOf({ provider: 'codex' }, null)).toBe(PROVIDERS.codex);
    expect(harnessOf({ harness: 'gemini' }, undefined)).toEqual({ ...PROVIDERS.claude, id: 'gemini', name: 'gemini' });
    expect(harnessOf({ harness: 'такого-нет' }, harnesses).id).toBe('такого-нет');
    expect(has(harnessOf({ harness: 'gemini' }, undefined), 'contextBreakdown')).toBe(true);
  });

  it('незнакомый таблице id (gemini, acp:<id>) — способности сервера, имя сервера; слот и has() их видят', () => {
    const g = harnessOf({ harness: 'gemini' }, harnesses);
    expect(g).toMatchObject({ id: 'gemini', name: 'Gemini CLI', caps: { plan: false, cost: true } });
    // сервер не прислал — берём у Claude (запасной), чтобы признаки не потерялись
    expect(g.caps.contextUsage).toBe(true);
    expect(has(g, 'plan')).toBe(false);
    expect(has(providerOf(g), 'cost')).toBe(true);
    const acp = harnessOf({ harness: 'acp:opencode' }, harnesses);
    expect(acp).toEqual({ ...PROVIDERS.claude, id: 'acp:opencode', name: 'acp:opencode' }); // сервер его не знает — запасные Claude
  });

  it('Claude с сервера — те же способности, что таблица (снимки «Контекст» и «Инструменты» не меняются)', () => {
    expect(harnessOf({ harness: 'claude' }, harnesses).caps).toEqual(PROVIDERS.claude.caps);
    expect(harnessOf(undefined, harnesses).caps).toEqual(PROVIDERS.claude.caps);
  });
});

describe('слот по харнесу', () => {
  const A = () => null;
  const B = () => null;
  const G = () => null;

  it('вариант по id харнеса → общий → ничего; id — от сессии (таблицы он может не знать)', () => {
    const variants = { generic: G, byProvider: { claude: A, gemini: B } };
    expect(resolveSlot(variants, 'claude')).toBe(A);
    expect(resolveSlot(variants, { harness: 'gemini' }, harnesses)).toBe(B);
    expect(resolveSlot(variants, { harness: 'gemini' }, undefined)).toBe(B); // без hello.harnesses id тот же — от поля сессии
    expect(resolveSlot({ byProvider: { codex: A } }, { harness: 'gemini' }, harnesses)).toBeNull();
    expect(resolveSlot({ generic: G }, { provider: 'codex' }, harnesses)).toBe(G);
  });
});
