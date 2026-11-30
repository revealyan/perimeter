import { describe, expect, it } from 'vitest';
import { shortNames } from './envNames';

describe('shortNames — короткие имена сред', () => {
  it('общий префикс отбрасывается: velohost / velohost-xxl → velohost / xxl (30.11: в фильтре было «velohost-…»)', () => {
    expect(shortNames({ a: 'velohost', b: 'velohost-xxl' })).toEqual({ a: 'velohost', b: 'xxl' });
    expect(shortNames({ a: 'velohost-1', b: 'velohost-2' })).toEqual({ a: '1', b: '2' });
    expect(shortNames({ a: 'VPS RackNerd', b: 'VPS Hetzner' })).toEqual({ a: 'RackNerd', b: 'Hetzner' });
  });
  it('без общего префикса (или он короче 3) имена целы; одно имя — цело', () => {
    expect(shortNames({ a: 'velohost', b: 'RackNerd' })).toEqual({ a: 'velohost', b: 'RackNerd' });
    expect(shortNames({ a: 'ab1', b: 'ab2' })).toEqual({ a: 'ab1', b: 'ab2' });
    expect(shortNames({ a: 'velohost-xxl' })).toEqual({ a: 'velohost-xxl' });
    expect(shortNames({ a: 'velohost', b: 'velohost' })).toEqual({ a: 'velohost', b: 'velohost' });
  });
  it('длиннее 12 — с многоточием', () => {
    expect(shortNames({ a: 'очень-длинное-имя-сервера' })).toEqual({ a: 'очень-длинн…' });
  });
});
