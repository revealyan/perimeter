// Карточка «Терминал» на живых данных (этап 3, Э3-2): xterm.js грузится при открытии карточки (lib/term.ts — CSS и JS
// отдельным куском, первый экран не тянет), команды cmd:term.* — через LiveSource, вывод снаряда идёт событиями
// event:term.output/exit прямо в xterm, минуя рендер. Терминал живёт на хосте в папке сессии и переживает уход карточки
// (возврат и переподключение — attach со scrollback); «Закрыть» убивает снаряд, после exit — «сеанс завершён · заново».
// Право — по таблице протокола (term.* — admin): без него карточка честно говорит «недоступно по правам».
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useConsole } from '../app/Console';
import type { LiveSource } from '../data/live';
import { panelError, type TermAttached, type TermInfo } from '../lib/panels';
import { DIM, createTerm, loadXterm, termTheme, type TermHandle } from '../lib/term';
import { CardBar, NoRight, Offline, PanelNote, Tool, usePanel } from './LiveCards';
import { Icon } from './Icon';

type Phase = 'loading' | 'live' | 'exited' | 'error';

/** Карточка «Терминал» на живых данных: сессия не открыта — подсказка; без права — «недоступно»; нет связи — честно. */
export function LiveTermCard(): ReactNode {
  const c = useConsole();
  const { source, allowed, online, right } = usePanel('cmd:term.open');
  const sid = c.active?.id;
  if (!source) return null;
  if (!allowed) return <NoRight right={right!} what="Терминал на сервере" verb="открывает" />;
  if (!online) return <Offline />;
  if (sid === undefined) return <div className="c-b"><PanelNote status>Откройте сессию — терминал живёт в её папке.</PanelNote></div>;
  // ключ — сессия и поколение соединения: после обрыва подписчики панелей на хосте отписаны, терминал подключается заново
  return <TermBody key={`${sid}:${source.connGeneration}`} source={source} sid={sid} />;
}

/** Тело: один экземпляр xterm на монтирование; снаряд — attach к живому терминалу сессии или новый. */
function TermBody({ source, sid }: { source: LiveSource; sid: string }): ReactNode {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<TermHandle | null>(null);
  /** id терминала, к которому подключены (ввод, resize, закрытие) */
  const idRef = useRef<string | null>(null);
  const phaseRef = useRef<Phase>('loading');
  /** отписка от потока текущего терминала */
  const offRef = useRef<(() => void) | null>(null);
  const [phase, setPhaseState] = useState<Phase>('loading');
  const setPhase = (p: Phase): void => { phaseRef.current = p; setPhaseState(p); };
  const [info, setInfo] = useState<TermInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** «заново» после выхода или ошибки: новый снаряд */
  const [attempt, setAttempt] = useState(0);

  /** Подключить xterm к терминалу: scrollback (attach) → подписка на поток (пришедшее до неё — первым делом) → размер. */
  const attach = (term: TermHandle, t: TermInfo | TermAttached): void => {
    const id = t.termId;
    idRef.current = id;
    term.setMode(t.mode);
    setInfo(t);
    if ('scrollback' in t && t.scrollback) term.write(t.scrollback);
    const off = source.onTerm(id, (ev) => {
      if (ev.type === 'output') { term.write(ev.data); return; }
      setPhase('exited');
      term.write(`\r\n${DIM(`[процесс завершён${ev.code !== null ? ` · код ${ev.code}` : ''}]`)}\r\n`);
      // запись на хосте больше не нужна (закрываемый терминал исчезает из list); снаряд уже вышел — второго exit не будет
      source.termClose(sid, id).catch(() => undefined);
    });
    offRef.current?.();
    offRef.current = off;
    setPhase(t.alive ? 'live' : 'exited');
    if (t.alive) { source.termResize(sid, id, term.cols, term.rows).catch(() => undefined); term.focus(); }
  };

  /** Снаряд: живой терминал сессии на хосте (attach со scrollback) или новый; forceOpen — только новый («заново»). */
  const run = async (term: TermHandle, forceOpen: boolean): Promise<void> => {
    setPhase('loading');
    setError(null);
    try {
      let joined: TermAttached | null = null;
      if (!forceOpen) {
        const alive = (await source.termList(sid)).find((t) => t.alive);
        if (alive) {
          try { joined = await source.termAttach(sid, alive.termId); } catch (e) { if ((e as { code?: string }).code !== 'TERM_NOT_FOUND') throw e; } // закрыли между list и attach — новый
        }
      }
      if (joined) { attach(term, joined); return; }
      attach(term, await source.termOpen(sid, Math.max(term.cols, 2), Math.max(term.rows, 1)));
    } catch (e) {
      offRef.current?.(); offRef.current = null; idRef.current = null;
      setError(panelError(e));
      setPhase('error');
    }
  };

  // монтирование: грузим xterm (кусок CSS/JS), создаём экземпляр в контейнере, подгоняем — и снаряд
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    const css = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name);
    void (async () => {
      try {
        const m = await loadXterm();
        if (!alive) return;
        const term = createTerm(m, host, {
          theme: termTheme(css), mode: 'pty',
          onInput: (d) => {
            const id = idRef.current;
            if (!id || phaseRef.current !== 'live') return;
            source.termInput(sid, id, d).catch((e: unknown) => term.write(`\r\n${DIM(`[ввод не доставлен: ${panelError(e)}]`)}\r\n`));
          },
        });
        if (!alive) { term.dispose(); return; }
        termRef.current = term;
        term.fit();
        await run(term, false);
      } catch (e) {
        if (alive) { setError(panelError(e)); setPhase('error'); }
      }
    })();
    return () => { alive = false; offRef.current?.(); offRef.current = null; termRef.current?.dispose(); termRef.current = null; idRef.current = null; };
  }, [source, sid]);

  // «заново»: чистый экран, новый снаряд
  useEffect(() => {
    if (attempt === 0 || !termRef.current) return;
    const term = termRef.current;
    term.reset();
    void run(term, true);
  }, [attempt]);

  // размер по контейнеру: изменился — хосту (с задержкой: колонки дёргаются при перетаскивании)
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      const term = termRef.current;
      if (!term || !term.fit()) return;
      const id = idRef.current;
      if (!id || phaseRef.current !== 'live') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; if (idRef.current === id && phaseRef.current === 'live') source.termResize(sid, id, term.cols, term.rows).catch(() => undefined); }, 120);
    });
    ro.observe(host);
    return () => { ro.disconnect(); if (timer) clearTimeout(timer); };
  }, [source, sid]);

  const close = (): void => { const id = idRef.current; if (id) source.termClose(sid, id).catch((e: unknown) => { setError(panelError(e)); }); };
  const again = (): void => { setError(null); setAttempt((n) => n + 1); };
  const title = info ? `${info.shell.split(/[\\/]/).pop() || info.shell}${info.cwd ? ` · ${info.cwd}` : ''}` : 'Терминал';
  return (
    <div className="c-b term-card" data-live="term" data-phase={phase} data-term={idRef.current ?? ''} data-mode={info?.mode ?? ''}>
      <CardBar tools={phase === 'live' ? <Tool label="Закрыть терминал" icon="x" onClick={close} /> : phase === 'exited' ? <Tool label="Заново" icon="refresh" onClick={again} /> : undefined}>
        <Icon n="term" /><span className="lnk">{title}</span>{info && <span className="n">· {info.mode === 'pty' ? 'pty' : 'строки'}</span>}
      </CardBar>
      {phase === 'loading' && info === null && <PanelNote status>Загружаю терминал…</PanelNote>}
      {phase === 'error' && (
        <PanelNote alert live="term-error">{error}
          <button type="button" className="lnk2" onClick={again}>Заново</button>
        </PanelNote>
      )}
      {phase !== 'error' && <div className="term-live" ref={hostRef} data-live="term-screen" aria-label="Терминал сессии" />}
      {phase === 'exited' && <PanelNote status live="term-exited">сеанс завершён · <button type="button" className="lnk2" onClick={again}>заново</button></PanelNote>}
      {phase === 'live' && info?.mode === 'pipe' && <PanelNote>Запасной режим без pty: история и редактирование строки стрелками не работают.</PanelNote>}
    </div>
  );
}

