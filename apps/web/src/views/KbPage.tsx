// База знаний: дерево страниц с пометками «старт» и «черновик», страница с рендером; предложение агента записать
// в базу решает человек.
import { useState } from 'react';
import type { KbPage as Page } from '../data/types';
import { KB_PAGES, kbPagesAfter } from '../data/mock';
import { LiveEmpty } from '../components/LiveEmpty';
import { LIVE_EMPTY } from '../lib/liveUi';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon } from '../components/Icon';
import { Rich } from '../components/Rich';
import { Btn } from '../components/primitives';

function Item({ page, on, onPick }: { page: Page; on: boolean; onPick: (id: string) => void }) {
  return (
    <button type="button" className={cx('kbi', on && 'on', page.l2 && 'l2')} aria-current={on ? 'page' : undefined} onClick={() => onPick(page.id)}>
      <Icon n={page.draft ? 'draft' : 'md'} s /><span className="nm">{page.name}</span>
      {page.mark && <span className={cx('m', page.mark === 'черновик' && 'w')}>{page.mark}</span>}
    </button>
  );
}

export function KbPage() {
  const c = useConsole();
  const [pageId, setPageId] = useState('client');
  if (c.live) return <section className="page"><LiveEmpty title="База знаний" text={LIVE_EMPTY.kb} /></section>;
  // решение по черновику меняет дерево: «Записать» — раздел становится обычной страницей, «Отклонить» — исчезает
  const pages = kbPagesAfter(c.kbDraft);
  const page = pages.find((p) => p.id === pageId) ?? pages[0]!;
  const project = pages.filter((p) => p.scope === 'project');
  const common = pages.filter((p) => p.scope === 'common');
  const draftOpen = c.kbDraft === 'open';
  return (
    <section className="page" style={{ padding: 0 }}>
      <header className="mhead">
        <span className="ttl">База знаний</span>
        <button type="button" className="pick">perimeter <Icon n="d" s /></button>
        <span className="sp"></span>
        <button type="button" className="gbtn lite"><Icon n="search" s />Поиск</button>
        <button type="button" className="btn primary"><Icon n="plus" s />Страница</button>
      </header>
      <div className="kb">
        <div className="kbtree">
          <div className="th">perimeter<span className="sp"></span><span className="lnk" style={{ fontSize: 13, fontWeight: 500 }}>{project.length} страниц</span></div>
          {project.map((p) => <Item key={p.id} page={p} on={p.id === page.id} onPick={setPageId} />)}
          <div className="th" style={{ marginTop: 10 }}>Общее — между проектами</div>
          {common.map((p) => <Item key={p.id} page={p} on={p.id === page.id} onPick={setPageId} />)}
        </div>
        <div className="kbart">
          <h1>{page.name}</h1>
          <div className="meta">{'Обновлена '}{page.updated}{' · читают и агент, и человек'}{page.mark === 'старт' ? ' · агент получает на старте' : ''}</div>
          {page.id === 'client' && draftOpen && (
            <div className="draft"><Icon n="draft" />{'Агент предлагает раздел «Среды и синк» — записать в базу?'}<span className="sp"></span><Btn sm onClick={() => setPageId('envs-draft')}>Открыть черновик</Btn></div>
          )}
          {page.draft && draftOpen && (
            <div className="draft"><Icon n="draft" /><span>{'Черновик агента — в базу попадёт после «Записать».'}</span><span className="sp"></span>
              <Btn sm onClick={() => { c.resolveKbDraft('declined'); c.showToast('Черновик отклонён — агент получит отказ'); }}>Отклонить</Btn>
              <Btn sm primary onClick={() => { c.resolveKbDraft('accepted'); c.showToast('Раздел «Среды и синк» записан в базу'); }}>Записать</Btn>
            </div>
          )}
          {page.body.map((b, i) => (
            <div key={i}>
              {b.h2 && <h2>{b.h2}</h2>}
              {b.p && <p><Rich parts={b.p} /></p>}
              {b.ul && <ul>{b.ul.map((li, k) => <li key={k}><Rich parts={li} /></li>)}</ul>}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
