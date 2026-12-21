// Реестр профилей хаба (models.ts): имя-слаг, подпись, модели; флаг delegate: false записи (ЭП-1) доезжает до пульта
// (cmd:profile.list и ack на hello — чекбокс «делегирование» у профиля, ЭП-2), true и мусор — как «включено» (поля нет).
import { describe, expect, it } from 'vitest';
import { parseProfiles } from './models';

describe('parseProfiles: реестр data/profiles.json', () => {
  it('имя — слаг, подпись, модель, модели по схеме; delegate: false — полем, иначе — без поля; битые и дубли — пропуск', () => {
    const lines: string[] = [];
    const log = (l: string) => { lines.push(l); };
    const out = parseProfiles({ profiles: [
      { name: 'yan' },
      { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]', models: [{ id: 'glm-5.3[1m]', label: 'GLM' }, { id: 'bad', label: 5 }] },
      { name: 'kodex', displayName: 'Codex', delegate: false },
      { name: 'on', delegate: true },
      { name: 'junk', delegate: 'no' },
      { name: 'Bad Name' }, { name: 'yan' }, { displayName: 'без имени' },
    ] }, log);
    expect(out).toEqual([
      { name: 'yan', models: [] },
      { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]', models: [{ id: 'glm-5.3[1m]', label: 'GLM' }] },
      { name: 'kodex', displayName: 'Codex', models: [], delegate: false },
      { name: 'on', models: [] },
      { name: 'junk', models: [] },
    ]);
    expect(lines.filter((l) => /модель не той формы/.test(l))).toHaveLength(1);
    expect(lines.filter((l) => /профиль не той формы/.test(l))).toHaveLength(3);
    expect(parseProfiles(undefined)).toEqual([]);
    expect(parseProfiles({ profiles: 'x' })).toEqual([]);
    expect(parseProfiles(null)).toEqual([]);
  });
});
