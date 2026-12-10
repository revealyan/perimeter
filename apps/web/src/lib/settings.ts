// Настройки пульта — на этом устройстве (localStorage); неизвестные и пропущенные ключи берутся из умолчаний.
import type { SettingId, Settings } from '../data/types';
import { DEFAULT_SETTINGS } from '../data/mock';

const KEY = 'perimeter:settings';

export function loadSettings(raw: string | null, theme: Settings['themeMode'] = DEFAULT_SETTINGS.themeMode): Settings {
  // сохранённого нет: тема раздела настроек следует той, что уже стоит у страницы (адрес ?theme= или прежний выбор),
  // иначе умолчание «тёмная» тут же перебьёт светлую тему, открытую по адресу
  if (!raw) return { ...DEFAULT_SETTINGS, themeMode: theme === 'system' ? DEFAULT_SETTINGS.themeMode : theme };
  const out = { ...DEFAULT_SETTINGS };
  try {
    const saved = JSON.parse(raw) as Record<string, unknown>;
    for (const k of Object.keys(out) as SettingId[]) {
      if (saved[k] !== undefined && typeof saved[k] === typeof out[k]) (out as Record<string, unknown>)[k] = saved[k];
    }
  } catch { /* битое сохранение — живём с умолчаниями */ }
  return out;
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* приватный режим — не запоминается */ }
}
