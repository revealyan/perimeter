// Лимиты аккаунта (копия беты usage.spec.ts, адаптирована к хосту): разбор rate_limit_event Claude Code, /usage, квоты z.ai
// (форма — из живых ответов 23.11 и 26.11). Рассылка из сессии и cmd:profile.usage — profile-service.spec.ts / profile-driver.spec.ts.
import { describe, expect, it } from 'vitest';
import { usageFromRateLimit, usageFromUsageApi, usageFromZai, fetchZaiUsage, isZaiHost } from './usage.js';

describe('usage: разбор источников', () => {
  it('rate_limit_event: окна unifiedWindows (доля → %, секунды → мс), порядок 5 ч → неделя', () => {
    const u = usageFromRateLimit({ status: 'allowed', unifiedWindows: {
      seven_day: { utilization: 0.17, resetsAt: 1_795_713_360, status: 'allowed' },
      five_hour: { utilization: 0.42, resetsAt: 1_795_457_760, status: 'allowed_warning' },
    } }, 1)!;
    expect(u).toEqual({ source: 'claude', at: 1, windows: [
      { id: 'five_hour', label: '5 часов', pct: 42, resetsAt: 1_795_457_760_000, status: 'allowed_warning' },
      { id: 'seven_day', label: 'неделя', pct: 17, resetsAt: 1_795_713_360_000, status: 'allowed' },
    ] });
    expect(usageFromRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5, resetsAt: 10 })!.windows).toEqual([{ id: 'five_hour', label: '5 часов', pct: 50, resetsAt: 10_000, status: 'allowed' }]);
    expect(usageFromRateLimit({ status: 'allowed' })).toBeNull();
    expect(usageFromRateLimit(null)).toBeNull();
  });

  it('/usage: проценты 0–100, ISO-время, окна по моделям; недоступно — null', () => {
    const u = usageFromUsageApi({ subscription_type: 'max', rate_limits_available: true, rate_limits: {
      five_hour: { utilization: 12, resets_at: '2026-11-23T20:00:00Z' }, seven_day: { utilization: 30, resets_at: null }, seven_day_opus: null,
      model_scoped: [{ display_name: 'Fable', utilization: 5, resets_at: '2026-11-25T00:00:00Z' }],
    } }, 1)!;
    expect(u.plan).toBe('max');
    expect(u.windows.map((w) => [w.id, w.label, w.pct])).toEqual([['five_hour', '5 часов', 12], ['seven_day', 'неделя', 30], ['model:Fable', 'неделя · Fable', 5]]);
    expect(u.windows[0]!.resetsAt).toBe(Date.parse('2026-11-23T20:00:00Z'));
    expect(usageFromUsageApi({ subscription_type: null, rate_limits_available: false, rate_limits: null })).toBeNull();
  });

  it('z.ai: кредиты по окнам (unit 3/5 — 5 часов, 6/1 — неделя), MCP — отдельно; короткое окно первым', () => {
    const live = { code: 200, success: true, data: { level: 'max', limits: [
      { type: 'CREDIT_LIMIT', percentage: 25, nextResetTime: 1_795_984_056_999, unit: 6, number: 1, usage: 140000, currentValue: 35455 },
      { type: 'CREDIT_LIMIT', percentage: 2, nextResetTime: 1_795_471_631_385, unit: 3, number: 5, usage: 28000, currentValue: 780 },
      { type: 'TIME_LIMIT', percentage: 10, unit: 5, number: 1, usage: 4000, currentValue: 400 },
    ] } };
    const u = usageFromZai(live, 1)!;
    expect(u.plan).toBe('max');
    // процент — из израсходованного/лимита (их percentage округлён вниз), с точностью до десятой
    expect(u.windows.map((w) => [w.label, w.pct, w.used, w.limit])).toEqual([['5 часов', 2.8, 780, 28000], ['неделя', 25.3, 35455, 140000], ['MCP · месяц', 10, 400, 4000]]);
    expect(usageFromZai({ code: 401, success: false, msg: 'bad key' })).toBeNull();
  });

  it('z.ai, живой ответ 26.11: 87,9% недели (у них 87), 10,8% за 5 часов (у них 10); без счётчиков — их процент', () => {
    const live = { code: 200, msg: 'Operation successful', success: true, data: { level: 'max', limits: [
      { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 28000, currentValue: 3034, remaining: 24965, percentage: 10, nextResetTime: 1_795_698_787_036 },
      { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 140000, currentValue: 123021, remaining: 16978, percentage: 87, nextResetTime: 1_795_984_056_999 },
    ] } };
    expect(usageFromZai(live, 1)!.windows.map((w) => [w.label, w.pct, w.resetsAt])).toEqual([['5 часов', 10.8, 1_795_698_787_036], ['неделя', 87.9, 1_795_984_056_999]]);
    expect(usageFromZai({ data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 33 }] } })!.windows[0]!.pct).toBe(33);
    expect(usageFromZai({ data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 4, usage: 0, currentValue: 0 }] } })!.windows[0]!.pct).toBe(4);
  });

  it('z.ai: запрос квоты — домен шлюза, ключ в Authorization как есть (без Bearer)', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ success: true, data: { level: 'pro', limits: [{ type: 'TOKENS_LIMIT', percentage: 7, unit: 3, number: 5 }] } }), { status: 200 });
    }) as typeof fetch;
    const u = await fetchZaiUsage('https://api.z.ai/api/anthropic', 'zai-key-123', fake);
    expect(calls).toEqual([{ url: 'https://api.z.ai/api/monitor/usage/quota/limit', auth: 'zai-key-123' }]);
    expect(u.windows[0]).toMatchObject({ label: '5 часов', pct: 7 });
    expect(isZaiHost('api.z.ai')).toBe(true);
    expect(isZaiHost('open.bigmodel.cn')).toBe(true);
    expect(isZaiHost('api.anthropic.com')).toBe(false);
  });
});
