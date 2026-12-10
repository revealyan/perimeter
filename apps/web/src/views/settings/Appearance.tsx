// Настройки → «Внешний вид»: тема, стекло, обои и палитра — все восемь, у каждой живая кнопка и ссылка.
import { PALETTES, supported, type PaletteId } from '../../lib/theme';
import type { Settings } from '../../data/types';
import { cx } from '../../lib/cx';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { PageHead, SecHead, Seg, SetRow, Switch } from '../../components/primitives';

const HX: Record<PaletteId, string> = { beta: '#7c8cff', sky: '#0a84ff', mint: '#3fdcc0', violet: '#c084fc', sunset: '#ff8a5c', rose: '#ff7aa8', lime: '#c8f05a', graphite: '#e5e5ea' };

export function Appearance() {
  const c = useConsole();
  return (
    <section className="page">
      <PageHead title="Внешний вид" sub="Тема, стекло и палитра — на этом устройстве" />
      <SecHead style={{ marginTop: 2 }}>Тема</SecHead>
      <SetRow title="Тема" sub="«Как в системе» меняется днём и ночью">
        <Seg ariaLabel="Тема" options={[['light', 'Светлая'], ['dark', 'Тёмная'], ['system', 'Как в системе']] as Array<[Settings['themeMode'], string]>} value={c.settings.themeMode} onChange={(v) => c.setSetting('themeMode', v)} />
      </SetRow>
      <SetRow title="Стекло" sub="полупрозрачные поверхности и размытие; на слабой машине — ровный цвет">
        <Switch on={c.settings.glass} onChange={(v) => c.setSetting('glass', v)} label="Стекло" />
      </SetRow>
      <SetRow title="Обои" sub="мягкие пятна за стеклом">
        <Seg ariaLabel="Обои" options={[['wall', 'Обои'], ['flat', 'Ровный цвет']] as Array<[Settings['wall'], string]>} value={c.settings.wall} onChange={(v) => c.setSetting('wall', v)} />
      </SetRow>
      <SecHead small="акцент, кнопки, ссылки и оттенок обоев">Палитра</SecHead>
      <div className="swatches">
        {PALETTES.map((p) => {
          const ok = supported({ theme: c.prefs.theme, palette: p.id });
          return (
            <button type="button" key={p.id} className={cx('swc', 'small', 'wallbg', c.prefs.palette === p.id && 'sel', !ok && 'off')} data-theme="dark" data-palette={p.id}
              aria-pressed={c.prefs.palette === p.id} aria-label={p.name} title={ok ? p.name : `${p.name} — только в тёмной теме`} disabled={!ok} onClick={() => c.setPrefs({ palette: p.id })}>
              <div className="nm">{`«${p.name}»`}</div><div className="hx">{HX[p.id]}</div><div className="bar"><i></i></div>
              <div className="row"><span className="btn sm primary">Кнопка</span><span className="lnk">ссылка</span></div>
              <span className="ck"><Icon n="check" s /></span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
