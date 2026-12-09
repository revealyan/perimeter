// Кадры карточек, которым тесно в колонке: развёрнутая карточка поверх ленты (e9) и поповер ссылки из карточки «Приложение» (e10).
import { act, feed, plan, comp, frame, side, head2, status2, column, cardDiff, cardTerm, cardApp, cardCtx, ic } from './lib.mjs';

const KW = (t) => `<span class="kw">${t}</span>`;
const dl = (la, lb, sg, code, cls = '') => `<span class="dl${cls ? ' ' + cls : ''}"><i class="ln">${la}</i><i class="ln">${lb}</i><i class="sg">${sg}</i><span class="cd">${code}</span></span>`;
const HUNK1 = [
  dl(6, 6, ' ', `  ${KW('if')} (!d) ${KW('return')} ${KW('null')};`),
  dl(7, '', '−', `  ${KW('const')} raw = d[<span class="str">'usedPercentage'</span>] ?? d[<span class="str">'used_percentage'</span>];`, 'del'),
  dl('', 7, '+', `  ${KW('const')} pct = d[<span class="str">'percentage'</span>];`, 'add'),
  dl(8, '', '−', `  ${KW('if')} (${KW('typeof')} raw === <span class="str">'number'</span>) ${KW('return')} { pct: ${KW('Math.round')}(raw) };`, 'del'),
  dl('', 8, '+', `  ${KW('if')} (${KW('typeof')} pct === <span class="str">'number'</span>) ${KW('return')} { pct: ${KW('Math.round')}(pct) };`, 'add'),
].join('');
const HUNK2 = [
  dl(12, 12, ' ', `## Что отдаёт SDK`),
  dl(13, '', '−', `- <code>usedPercentage</code> — доля контекста, 0–100;`, 'del'),
  dl('', 13, '+', `+ <code>percentage</code> — доля контекста, 0–100;`, 'add'),
].join('');

const HUNK3 = [
  dl(4, 4, ' ', `  ${KW('describe')}(<span class="str">'ctxNumbers'</span>, () => {`),
  dl(5, '', '−', `    it(<span class="str">'parses usedPercentage'</span>, () => {`, 'del'),
  dl('', 5, '+', `    it(<span class="str">'parses percentage'</span>, () => {`, 'add'),
  dl(6, '', '−', `      expect(ctxUsage({ usedPercentage: <span class="num">38</span> })).toEqual({ pct: <span class="num">38</span> });`, 'del'),
  dl('', 6, '+', `      expect(ctxUsage({ percentage: <span class="num">38</span> })).toEqual({ pct: <span class="num">38</span> });`, 'add'),
].join('');
const fileHead = (icon, name, where, stats, btn = true) => `<div class="chg-f">${icon}<code>${name}</code><span class="dim">${where}</span><span class="r">${stats}${btn ? `<span class="btn">${ic('check', 's')}Принять файл</span>` : ''}</span></div>`;

export const xcard = () => `<section class="ccard xcard">
  <div class="c-h"><i class="grip"></i>${ic('diff')}<span class="ttl">Изменения</span><span class="n">ветка <code>perimeter/s/8f2a</code> · база <code>main</code></span><span class="sp"></span>
    <span class="btn sm ghost" title="Вернуть в колонку · Esc">${ic('panel', 's')}Свернуть${'<kbd>Esc</kbd>'}</span><span class="ib x" title="Закрыть">${ic('x', 's')}</span></div>
  <div class="c-b xb">
    <div class="xb-bar"><span class="seg mini"><span class="on">за ход · 3</span><span>за сессию · 11</span><span>все файлы ветки</span></span><span class="dim xs">снапшот 14:03 ушёл в origin</span><span class="sp"></span><span class="lnk xs">${ic('refresh', 's')}обновить</span></div>
    ${fileHead(ic('file', 's'), 'RightRail.tsx', 'apps/desktop/renderer/src/components', '<b class="add">+6</b><b class="del">−2</b>')}
    <div class="hunk">
      <div class="hh"><span class="dim">Хунк 1 · строки 6–8 · <code>ctxUsage</code></span><span class="r"><span class="btn sm primary">${ic('check', 's')}Принять${'<kbd>⏎</kbd>'}</span><span class="btn sm">${ic('x', 's')}Отклонить${'<kbd>⌫</kbd>'}</span></span></div>
      <pre>${HUNK1}</pre>
    </div>
    <div class="hunk ok">
      <div class="hh"><span class="st ok">${ic('check', 's')}Хунк 2 · принят</span><span class="dim xs">строки 22–23 · <code>+2 −1</code></span><span class="r"><span class="lnk xs">вернуть</span></span></div>
    </div>
    ${fileHead(ic('file', 's'), 'usage.md', 'docs', '<b class="add">+2</b><b class="del">−1</b>')}
    <div class="hunk">
      <div class="hh"><span class="dim">Хунк 1 · строки 12–14</span><span class="r"><span class="btn sm primary">${ic('check', 's')}Принять</span><span class="btn sm">${ic('x', 's')}Отклонить</span></span></div>
      <pre>${HUNK2}</pre>
    </div>
    ${fileHead(ic('file', 's'), 'ctxNumbers.spec.ts', 'apps/desktop/renderer/src/lib', '<b class="add">+5</b><b class="del">−3</b>')}
    <div class="hunk">
      <div class="hh"><span class="dim">Хунк 1 · строки 4–7</span><span class="r"><span class="btn sm primary">${ic('check', 's')}Принять</span><span class="btn sm">${ic('x', 's')}Отклонить</span></span></div>
      <pre>${HUNK3}</pre>
    </div>
    <div class="xmore">${ic('d', 's')}показать ещё 14 строк<span class="sp"></span><span class="lnk xs">принять файл</span></div>
  </div>
  <div class="xf"><span class="dim xs">Принятое — в ветку сессии; в <code>main</code> — отдельно, с этим же просмотром</span><span class="sp"></span><span class="btn">Отклонить ход</span><span class="btn primary">${ic('git', 's')}Собрать в main</span></div>
</section>`;

export const sharePop = () => `<div class="pop flip2" style="--pop-top:596px"><div class="pt">${ic('link')}Ссылка на 24 часа</div><div class="pu"><code>perimeter.pp.yan.dev/s/k3f9q2</code><span class="tag ok">${ic('clock', 's')}до 14:06</span></div><p>Только <code>:5173</code>, без входа в пульт. Открывается с телефона и у команды.</p><div class="pr"><span class="btn sm">${ic('copy', 's')}Копировать</span><span class="btn sm">${ic('qr', 's')}Показать QR</span><span class="sp"></span><span class="btn sm danger">Выключить</span></div></div>`;

const center = (head, inner, tail = '') => `<section class="center md">${head}${inner}${plan(false)}${comp({ q: false })}${tail}</section>`;

export const cardFrames = () => `
${frame('e9', null, 'Карточке тесно в колонке — «Развернуть»: «Изменения» плывут поверх ленты почти на весь центр, хунки читаются целиком, принять или отклонить можно по хунку и по файлу; внизу — «Собрать в main». Свернуть — Esc', `<div class="win cards">
  ${act('sessions')}${side({ filter: 'vps' })}${center(head2({ env: 'vps' }), feed({ short: true }), xcard())}${column({ cards: [`<section class="card collapsed" data-k="diff"><div class="c-h"><i class="grip"></i>${ic('diff')}<b>Изменения</b><span class="n">развёрнуто</span><span class="sp"></span><span class="btn sm ghost">${ic('panel', 's')}Свернуть</span></div></section>`, cardTerm({ x: false }), cardApp({ x: false })], count: 3 })}${status2('vps')}
</div>`, '9')}
${frame('e10', null, 'Из карточки «Приложение»: «Поделиться» — ссылка со сроком на один порт, поповер уходит влево от колонки, поверх ленты, стрелкой к кнопке; карточки остаются видны целиком', `<div class="win cards">
  ${act('sessions')}${side({})}${center(head2({ env: 'vps' }), feed({ tools: true }))}${column({ cards: [cardDiff({ x: false }), cardTerm({ x: false }), cardApp({ x: false, share: true })], count: 3, pop: sharePop() })}${status2('vps')}
</div>`, '10')}
`;
