// Настройки → «Среды и синхронизация»: плитки-показатели, карточки сред, проекты с папками и снапшотом, правила.
import { useState } from 'react';
import type { ReactNode } from 'react';
import { ENVS, ENV_PROJECTS } from '../../data/mock';
import { PROJECTS } from '../../data/sessions';
import { byEnv } from '../../lib/sessions';
import { cx } from '../../lib/cx';
import { useConsole } from '../../app/Console';
import { Icon } from '../../components/Icon';
import { Btn, PageHead, Rule, SecHead, Switch, Tiles } from '../../components/primitives';

const cell = (v: string | null, miss: string): ReactNode => (v ? <code>{v}</code> : <span className="miss">{miss}</span>);
const plural = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'сессия' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'сессии' : 'сессий'}`;

export function Envs() {
  const c = useConsole();
  const here = byEnv(c.sessions, 'here').length;
  const vps = byEnv(c.sessions, 'vps').length;
  const [rules, setRules] = useState([true, true, false]);
  const RULES = ['Сессии — в отдельных ветках|каждая в своём worktree, основная папка не тронута', 'В основную ветку — только руками|«Собрать в main» с просмотром хунков', 'Зеркало папки|«правлю здесь, dev-сервер там» — пока нет'];
  return (
    <section className="page">
      <PageHead title="Среды и синхронизация" sub="Где идут сессии и что между ними ездит само"><Btn icon="plus">Добавить среду</Btn></PageHead>
      <div className="chipsrow"><span className="tag">Обновлено только что</span><span className="tag">{ENVS.length} среды на связи</span><span className="tag">Синк в порядке</span></div>
      <Tiles items={[[String(ENVS.length), 'Среды', 'обе на связи'], [String(PROJECTS.length), 'Проекта', 'один без git'], [String(c.sessions.length), 'Сессии', `${vps} на VPS · ${here} здесь`], ['14:03', 'Последний снапшот', 'ушёл в origin']]} />
      <div className="envgrid">
        {ENVS.map((e) => (
          <div className="envc" key={e.env}>
            <div className="eh"><Icon n={e.env === 'vps' ? 'server' : 'laptop'} />{e.title}<span className="st"><i className={cx('dot', e.ok && 'ok')}></i>{e.status}</span></div>
            {e.lines.map((l, i) => {
              const text = e.env === 'vps' && l.warn ? `${plural(vps)} · ${PROJECTS.length} проекта · ${l.text}` : l.text;
              const [head, rest] = l.code && text.includes(' · ') ? [text.slice(0, text.indexOf(' · ')), text.slice(text.indexOf(' · ') + 3)] : [null, text];
              return (
                <div className={cx('el', l.warn && 'w')} key={i}>
                  {head && <code>{head}</code>}{head && rest ? ` · ${rest}` : rest}
                </div>
              );
            })}
            <div className="ea">{e.actions.map((a) => <Btn sm key={a} onClick={() => { c.setFilter(e.env); c.go({ kind: 'session', id: c.lastSessionId }); }}>{a}</Btn>)}</div>
          </div>
        ))}
      </div>
      <SecHead small="один проект — один remote; папка в каждой среде своя">Проекты</SecHead>
      <table className="t">
        <thead><tr><th>Проект</th><th>remote</th><th>Здесь</th><th>VPS</th><th className="n">Снапшот</th></tr></thead>
        <tbody>
          {ENV_PROJECTS.map((p) => (
            <tr key={p.name} className={p.snap === 'warn' ? 'hi' : undefined}>
              <td>{p.name}</td><td>{p.remote ? <code>{p.remote}</code> : <span className="miss">без git</span>}</td>
              <td>{cell(p.here, 'папки нет')}</td><td>{cell(p.vps, '—')}</td>
              <td className="n">
                {p.snap === 'ok' && <span className="st ok"><Icon n="check" s />14:03 · ушёл</span>}
                {p.snap === 'warn' && <span className="st w"><Icon n="warn" s />нет доступа</span>}
                {p.snap === 'none' && <span className="miss">не синкается</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <SecHead>Правила</SecHead>
      <div className="two">
        <div>
          {RULES.map((r, i) => {
            const [title, sub] = r.split('|') as [string, string];
            return (
              <div className="swrow" key={title}>
                <span className="tt">{title}<small>{sub}</small></span>
                <Switch on={rules[i]!} onChange={(v) => setRules((rs) => rs.map((x, k) => (k === i ? v : x)))} label={title} />
              </div>
            );
          })}
        </div>
        <div>
          <Rule ok title="Едет само" sub="задачи, база знаний, снапшот файлов сессии в конце хода, пересказ разговора при переезде" />
          <Rule ok={false} title="Никогда" sub="секреты и ключи, история ленты, зависимости, базы и порты — у каждой среды свои" />
        </div>
      </div>
    </section>
  );
}
