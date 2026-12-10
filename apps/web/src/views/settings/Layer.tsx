// Настройки → «Слой проекта»: правила и команды проекта, которые едут между средами с git. Кадра в дизайн-системе
// нет — собрано на тех же строках и таблицах (кадры 5, 11).
import type { Settings } from '../../data/types';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { PageHead, SecHead, Select, SetRow, Switch, Table } from '../../components/primitives';

const ok = <span className="st ok"><Icon n="check" s />на месте</span>;

export function Layer() {
  const c = useConsole();
  const s = c.settings;
  return (
    <section className="page" style={{ paddingBottom: 14 }}>
      <PageHead title="Слой проекта" sub="Правила и команды проекта, которые едут между средами с git" />
      <SecHead small="в репозитории; читает агент каждой сессии" style={{ marginTop: 4 }}>Файлы</SecHead>
      <Table head={['Файл', 'Где', 'Состояние', { n: 'Изменён' }]} rows={[
        [<code>AGENTS.md</code>, <code>в корне репозитория</code>, ok, '10.12'],
        [<code>CLAUDE.md</code>, <code>в корне репозитория</code>, ok, '09.12'],
        [<code>.perimeter/skills/</code>, <code>три навыка проекта</code>, <span className="st">3 навыка</span>, '—'],
      ]} />
      <SecHead>Правила</SecHead>
      <SetRow title="Основной файл" sub="в него агент пишет правила проекта"><Select value={s.layerMain} options={[['AGENTS.md', 'AGENTS.md'], ['CLAUDE.md', 'CLAUDE.md']]} onChange={(v) => c.setSetting('layerMain', v)} width={220} /></SetRow>
      <SetRow title="Писать слой через агента — с подтверждением" sub="изменения правил попадают в git только после «Разрешить»"><Switch on={s.layerConfirm} onChange={(v) => c.setSetting('layerConfirm', v)} label="Писать слой с подтверждением" /></SetRow>
      <SetRow title="Слой едет между средами" sub="правила и команды проекта — частью ветки, как код"><Switch on={s.layerSync} onChange={(v) => c.setSetting('layerSync', v)} label="Слой едет между средами" /></SetRow>
      <SecHead>Команды проекта</SecHead>
      <Table head={['Команда', 'Что делает', { n: 'Где' }]} rows={[
        [<code>npm test</code>, 'тесты всего репозитория', 'здесь и на VPS'],
        [<code>npm run typecheck</code>, 'типы: корень и рендерер', 'здесь и на VPS'],
        [<code>python3 scripts/relwatch.py</code>, 'следить за релизом', 'только здесь'],
      ]} />
    </section>
  );
}
