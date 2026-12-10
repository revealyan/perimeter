// Настройки: сохранённое сливается с умолчаниями по ключам и типам; битое — не мешает.
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../data/mock';
import { loadSettings } from './settings';

describe('настройки', () => {
  it('пусто — умолчания; тема раздела — та, что уже стоит у страницы', () => {
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings('not json', 'light')).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(null, 'light')).toMatchObject({ themeMode: 'light' });
    expect(loadSettings(null, 'dark')).toEqual(DEFAULT_SETTINGS);
  });
  it('сохранённая тема не уступает текущей теме страницы', () => {
    expect(loadSettings(JSON.stringify({ themeMode: 'system' }), 'light')).toMatchObject({ themeMode: 'system' });
  });
  it('известные ключи берутся, неизвестные и не того типа — нет', () => {
    const s = loadSettings(JSON.stringify({ glass: false, idleMinutes: '15 минут', effort: 5, nope: 1 }));
    expect(s.glass).toBe(false);
    expect(s.idleMinutes).toBe('15 минут');
    expect(s.effort).toBe(DEFAULT_SETTINGS.effort);
    expect('nope' in s).toBe(false);
  });
});
