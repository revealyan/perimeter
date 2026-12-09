// Телефон (PWA 390×844): список сессий со средами — фильтр «Везде · Здесь · VPS», ноутбук не в сети. Язык C, токены A — из смеси D.
import { ic, frame } from './lib.mjs';

const SIG = '<svg viewBox="0 0 18 12" width="18" height="12"><rect x="0" y="7" width="3" height="5" rx="1"/><rect x="5" y="5" width="3" height="7" rx="1"/><rect x="10" y="2.5" width="3" height="9.5" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>';
const WIFI = '<svg viewBox="0 0 16 12" width="16" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M1.5 4.4a9.5 9.5 0 0 1 13 0M4.5 7.6a5.5 5.5 0 0 1 7 0"/><circle cx="8" cy="10.6" r="1.2" fill="currentColor" stroke="none"/></svg>';
const BAT = '<svg viewBox="0 0 25 12" width="25" height="12"><rect x=".5" y=".5" width="21" height="11" rx="3.5" fill="none" stroke="currentColor" opacity=".45"/><rect x="2" y="2" width="15" height="8" rx="2"/><rect x="22.5" y="4" width="2" height="4" rx="1" opacity=".45"/></svg>';
const pstat = () => `<div class="pstat"><span>9:41</span><div class="r">${SIG}${WIFI}${BAT}</div></div>`;
const tabs = (on) => `<div class="ptabs">
  <a class="ptab${on === 's' ? ' on' : ''}">${ic('sessions')}Сессии</a>
  <a class="ptab${on === 'f' ? ' on' : ''}">${ic('act')}Лента</a>
  <a class="ptab${on === 'a' ? ' on' : ''}">${ic('app')}Приложение<span class="b">1</span></a>
  <a class="ptab${on === 'm' ? ' on' : ''}">${ic('more')}Ещё</a>
</div>`;
const phone = (inner) => `<div class="phone"><div class="island"></div>${pstat()}${inner}</div>`;
const RUN = '<span class="st run"><i class="dot run"></i>работает</span>';
const pev = (e) => `<span class="pev">${ic(e === 'vps' ? 'server' : 'laptop')}${e === 'vps' ? 'VPS' : 'здесь'}</span>`;
const psrow = (t, s, r, on = false, dim = false) => `<a class="psrow${on ? ' on' : ''}${dim ? ' dim' : ''}"><div class="t">${t}</div>${s ? `<div class="s">${s}</div>` : ''}<div class="r">${r}</div></a>`;
const youband = () => `<div class="youband">
  <div class="h">${ic('bell')}Ждут тебя · 1<span class="r">2 мин</span></div>
  <div class="ycard"><b>Деплой на VPS${pev('vps')}<span class="ask">Разрешить?</span></b><div class="cmd">rm -rf apps/desktop/dist-renderer &amp;&amp; npm run build…</div><div class="btns"><span class="pbtn">Разрешить</span><span class="pbtn sec">Открыть</span></div></div>
</div>`;

const EM1 = phone(`
  <div class="phead h1"><div><h1>Сессии</h1><div class="psub"><span>13 сессий</span><span>·</span><span class="st ok"><i class="dot ok"></i>VPS на связи</span></div></div><span class="pillbtn">${ic('plus')}Новая</span></div>
  <div class="pbody">
    <div class="psearch">${ic('search')}Сессии, задачи, база знаний…</div>
    <div class="pchips"><span class="pchip on">Везде 13</span><span class="pchip">${ic('laptop')}Здесь 4</span><span class="pchip">${ic('server')}VPS 9</span></div>
    <div class="pnote">${ic('warn')}<span><b>Ноутбук не в сети.</b> Сессии «здесь» читаются, писать в них нельзя.</span></div>
    ${youband()}
    <div class="pslist">
    <div class="pgrp"><div class="gh">perimeter<span class="pe">${ic('git')}github</span><span class="n">9</span></div>
      ${psrow(`редизайн клиента${pev('vps')}`, 'Пересобираю клиента, дальше — форматирование', `${RUN}<span>2 мин</span>`, true)}
      ${psrow(`стенд ленты${pev('vps')}`, '', `${RUN}<span>2 ч</span>`)}
      ${psrow(`порты и проброс${pev('vps')}`, '', '<span>1 ч</span>')}
      ${psrow(`документация v2${pev('here')}`, 'ноутбук не в сети', '<span>20 мин</span>', false, true)}
      ${psrow(`макеты D${pev('here')}`, 'ноутбук не в сети', '<span>1 ч</span>', false, true)}
    </div>
    <div class="pgrp"><div class="gh">Делой<span class="pe">${ic('git')}github</span><span class="n">2</span></div>
      ${psrow(`перенос на xxl${pev('vps')}`, '', '<span>2 дня</span>')}
    </div>
    </div>
  </div>${tabs('s')}`);

const EM1B = phone(`
  <div class="phead h1"><div><h1>Сессии</h1><div class="psub"><span>4 сессии здесь</span><span>·</span><span class="st warn">${ic('warn', 's')}ноутбук не в сети</span></div></div><span class="pillbtn">${ic('plus')}Новая</span></div>
  <div class="pbody">
    <div class="psearch">${ic('search')}Сессии, задачи, база знаний…</div>
    <div class="pchips"><span class="pchip">Везде 13</span><span class="pchip off on">${ic('laptop')}Здесь 4</span><span class="pchip">${ic('server')}VPS 9</span></div>
    <div class="pnote">${ic('laptop')}<span><b>Ноутбук не в сети уже 20 минут.</b> Открой Perimeter на нём — и сессии отсюда можно продолжать. Новую сессию «здесь» завести нельзя.</span></div>
    <div class="pslist">
    <div class="pgrp"><div class="gh">perimeter<span class="pe">${ic('git')}github</span><span class="n">3</span></div>
      ${psrow(`документация v2${pev('here')}`, 'Последняя реплика: «соберу подборку ссылок»', '<span>20 мин</span>', true, true)}
      ${psrow(`макеты D${pev('here')}`, 'Последняя реплика: «перерисую колонку»', '<span>1 ч</span>', false, true)}
      ${psrow(`codex: чистка${pev('here')}`, '', '<span>4 ч</span>', false, true)}
    </div>
    <div class="pgrp"><div class="gh">конвейер<span class="pe">без git</span><span class="n">1</span></div>
      ${psrow(`черновик идеи${pev('here')}`, '', '<span>3 дня</span>', false, true)}
    </div>
    </div>
  </div>${tabs('s')}`);

const ph = (id, theme, num, cap, html) => frame(id, theme, cap, html, num, '390 × 844');

export const phoneFrames = () => `
<section class="g-sec">Телефон · PWA 390×844</section>
<div class="phones">
${ph('em1', null, 'М1', 'Сессии со средами: у строки — «VPS» или «здесь», фильтр — пилюлями, «Ждут тебя» — как в смеси D. Ноутбук не в сети — одна строка-предупреждение под фильтром', EM1)}
${ph('em2', null, 'М2', 'Фильтр «Здесь», ноутбук не в сети: что можно сделать отсюда — сказано в предупреждении', EM1B)}
</div>`;
