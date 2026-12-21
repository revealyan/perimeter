// Список моделей у провайдера (/v1/models) — копия спеки беты (адаптирована к хосту): доступ по окружению аккаунта, разбор
// ответа, страницы, ошибки; модели Claude Code у шлюза — только подменяемые слоты (gatewayModels, profiles.ts хоста).
import { describe, expect, it } from 'vitest';
import { ANTHROPIC_API, fetchProviderModels, providerAccess, providerHeaders, toModel, type FetchLike } from './providerModels.js';
import { gatewayModels } from './profiles.js';

const OPUS = {
  type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', max_input_tokens: 1_000_000, max_tokens: 128_000,
  capabilities: { effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: true } } },
};
const HAIKU45 = { type: 'model', id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', max_input_tokens: 200_000, capabilities: { effort: { supported: false } } };

describe('доступ к провайдеру', () => {
  it('ключ API → x-api-key; токен шлюза → Bearer; токен подписки → Bearer + бета oauth; без ключа — null', () => {
    expect(providerAccess({ ANTHROPIC_API_KEY: 'sk-ant-1' })).toEqual({ baseUrl: ANTHROPIC_API, kind: 'x-api-key', key: 'sk-ant-1' });
    expect(providerAccess({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic/', ANTHROPIC_AUTH_TOKEN: 'zk' }))
      .toEqual({ baseUrl: 'https://api.z.ai/api/anthropic', kind: 'bearer', key: 'zk' });
    expect(providerAccess({ CLAUDE_CODE_OAUTH_TOKEN: 'oat' })).toMatchObject({ kind: 'oauth' });
    expect(providerAccess({ PATH: '/bin' })).toBeNull();
    expect(providerHeaders({ baseUrl: '', kind: 'x-api-key', key: 'k' })).toMatchObject({ 'x-api-key': 'k', 'anthropic-version': '2023-06-01' });
    expect(providerHeaders({ baseUrl: '', kind: 'bearer', key: 'k' })).toMatchObject({ authorization: 'Bearer k' });
    expect(providerHeaders({ baseUrl: '', kind: 'oauth', key: 'k' })).toMatchObject({ authorization: 'Bearer k', 'anthropic-beta': 'oauth-2025-04-20' });
  });
});

describe('ответ /v1/models', () => {
  it('id как есть, название — пояснением, окно контекста и усилия из capabilities', () => {
    expect(toModel(OPUS)).toEqual({ id: 'claude-opus-5-5', description: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], ctx: 1_000_000 });
    expect(toModel(HAIKU45)).toEqual({ id: 'claude-haiku-4-5', description: 'Claude Haiku 4.5', efforts: [], ctx: 200_000 });
    // шлюз без capabilities и без названия (z.ai)
    expect(toModel({ id: 'glm-5.3' })).toEqual({ id: 'glm-5.3', efforts: [] });
    expect(toModel({ id: '' })).toBeNull();
  });

  it('страницы по after_id, без повторов; заголовки с ключом', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const f: FetchLike = async (url, init) => {
      calls.push({ url, headers: init.headers });
      const page = url.includes('after_id') ? { data: [HAIKU45, OPUS], has_more: false } : { data: [OPUS], has_more: true, last_id: 'claude-opus-5-5' };
      return { ok: true, status: 200, json: async () => page };
    };
    const list = await fetchProviderModels({ baseUrl: ANTHROPIC_API, kind: 'x-api-key', key: 'sk' }, f);
    expect(list.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-haiku-4-5']);
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(calls[1]!.url).toContain('after_id=claude-opus-5-5');
    expect(calls[0]!.headers['x-api-key']).toBe('sk');
  });

  it('ошибки: HTTP с пояснением, не тот ответ, пустой список; ключа в тексте нет', async () => {
    const a = { baseUrl: 'https://gw.example', kind: 'bearer' as const, key: 'SECRET-KEY-1' };
    const reply = (status: number, body: unknown): FetchLike => async () => ({ ok: status < 400, status, json: async () => body });
    await expect(fetchProviderModels(a, reply(404, {}))).rejects.toThrow(/404 — списка моделей у него нет/);
    await expect(fetchProviderModels(a, reply(401, {}))).rejects.toThrow(/ключ не подходит/);
    await expect(fetchProviderModels(a, reply(200, { models: [] }))).rejects.toThrow(/не похож/);
    await expect(fetchProviderModels(a, reply(200, { data: [] }))).rejects.toThrow(/пустой/);
    await expect(fetchProviderModels(a, reply(500, {}))).rejects.not.toThrow(/SECRET/);
  });
});

describe('модели Claude Code у аккаунта-шлюза (z.ai): только подменяемые на GLM', () => {
  const env = { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'k', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3[1m]', ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash' };
  const list = [
    { id: 'default', label: 'По умолчанию · Sonnet 5.5', description: 'Sonnet' },
    { id: 'opus', label: 'Opus', description: 'Best' }, { id: 'sonnet', label: 'Sonnet', description: '' },
    { id: 'claude-fable-5-1', label: 'Fable' }, { id: 'glm-9', label: 'GLM 9' },
  ];
  it('fable и прочие неподменяемые убираются, opus/sonnet подписаны моделью шлюза; не шлюз — список как есть', () => {
    const out = gatewayModels(env, list);
    expect(out.map((m) => m.id)).toEqual(['default', 'opus', 'sonnet', 'glm-9']);
    expect(out.find((m) => m.id === 'opus')).toMatchObject({ label: 'glm-5.3 · 1M', description: 'вместо Opus' });
    expect(out.find((m) => m.id === 'sonnet')).toMatchObject({ label: 'glm-5.4', description: 'вместо Sonnet' });
    expect(out.find((m) => m.id === 'default')?.label).toBe('По умолчанию');
    expect(gatewayModels({ ANTHROPIC_AUTH_TOKEN: 'k' }, list)).toEqual(list);
    expect(gatewayModels(undefined, list)).toEqual(list);
  });
});
