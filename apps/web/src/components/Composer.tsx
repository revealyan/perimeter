// Композер-«стекло»: слева плюс и три пикера (модель, усилие, доступ), справа — среда, кольцо контекста, круглая отправка.
import { useState, type KeyboardEvent } from 'react';
import type { Env } from '../data/types';
import { cx } from '../lib/cx';
import { Icon } from './Icon';

export interface ComposerProps {
  env: Env;
  /** сколько контекста занято, % */
  contextPct: number;
  placeholder?: string;
  onSend: (text: string) => void;
}

/** Кольцо контекста: дуга 38% и т.п.; градиент — #rg (объявлен в App). */
function Ring({ pct }: { pct: number }) {
  const len = 56.5;
  return (
    <svg className="ring" viewBox="0 0 24 24" role="img" aria-label={`Контекст: ${pct}%`}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="rgba(127,127,127,.38)" strokeWidth="2.6" />
      <circle cx="12" cy="12" r="9" fill="none" stroke="url(#rg)" strokeWidth="2.6" strokeLinecap="round"
        strokeDasharray={len} strokeDashoffset={len * (1 - pct / 100)} transform="rotate(-90 12 12)" />
    </svg>
  );
}

export function Composer({ env, contextPct, placeholder = 'Написать агенту…', onSend }: ComposerProps) {
  const [value, setValue] = useState('');
  const send = () => {
    const text = value.trim();
    if (!text) return;
    onSend(text);
    setValue('');
  };
  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const pick = (icon: 'spark' | 'gauge' | 'shield' | 'server' | 'laptop', label: string, extra?: string) => (
    <button type="button" className={cx('pick', extra)}><Icon n={icon} />{label} <Icon n="d" /></button>
  );
  return (
    <div className="comp">
      <div className="cbox">
        <textarea className="ctext" rows={1} value={value} placeholder={placeholder} aria-label="Сообщение агенту" onChange={(e) => setValue(e.target.value)} onKeyDown={key} />
        <div className="cbar">
          <button type="button" className="plus" aria-label="Прикрепить"><Icon n="plus" /></button>
          {pick('spark', 'Sonnet')}
          {pick('gauge', 'Среднее')}
          {pick('shield', 'Авто')}
          <span className="sp"></span>
          {pick(env === 'vps' ? 'server' : 'laptop', env === 'vps' ? 'VPS' : 'здесь')}
          <Ring pct={contextPct} />
          <button type="button" className={cx('send', value.trim() && 'on')} aria-label="Отправить" disabled={!value.trim()} onClick={send}><Icon n="up" /></button>
        </div>
      </div>
    </div>
  );
}
