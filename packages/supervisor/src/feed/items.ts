// Журнал ленты → TranscriptItem[] (H0.4): те же виды, что readTranscriptItems у Claude (user, text, thinking,
// tool-use, tool-result, compact), теми же данными — окно не различает, откуда ресинк получил ленту. Правила
// маппинга — как у живой ленты клиента (supervisor.ts, onEvent) и читателя транскрипта (transcript.ts): результат
// приклеивается к карточке вызова по toolUseId, изложение сжатия — к строке сжатия, пустое thinking не показывается.

import type { Event } from '@perimeter/protocol';
import type { TranscriptItem } from '../transcript.js';
import { RingBuffer } from '../ringbuffer.js';
import { prepareFrame, ringTail, type FeedRecord } from './journal.js';

/** Журнал + хвост ринга после него (ringTail): лента на сейчас — без дублей и дыр на стыке; хвост — той же обработкой, что журнал (картинки вырезаны). */
export function feedItemsWithTail(records: FeedRecord[], ring: RingBuffer<Event> | undefined): TranscriptItem[] {
  return feedItems([...records, ...ringTail(records, ring).map((f) => prepareFrame(f))]);
}

export function feedItems(records: FeedRecord[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  // реплика, ушедшая агенту дважды (очередь пережила смерть процесса), — в ленте одна: метка клиента та же
  const seenTags = new Set<string>();
  for (const r of records) {
    if (r.t === 'u') {
      if (r.clientTag !== undefined) {
        if (seenTags.has(r.clientTag)) continue;
        seenTags.add(r.clientTag);
      }
      // internal — реплика не от человека (итог воркера, сторожа релиза): окно показывает записью, не «ты»
      items.push({ kind: 'user', data: { text: r.text, ...(r.images && r.images.length ? { images: r.images } : {}), ...(r.imagesDropped !== undefined ? { imagesDropped: r.imagesDropped } : {}), ...(r.internal ? { internal: true } : {}), ...(r.release ? { release: { ...r.release } } : {}) } });
      continue;
    }
    const e = r.f;
    switch (e.type) {
      case 'event:message.assistant': {
        // ветка субагента — не основная лента
        if (e.parentToolUseId) continue;
        const b = e.block;
        if (b.type === 'text') items.push({ kind: 'text', data: { text: b.text } });
        else if (b.type === 'thinking') { if (b.thinking) items.push({ kind: 'thinking', data: { text: b.thinking } }); } // пустое (скрытое) — не показываем
        else items.push({ kind: 'tool-use', data: { id: b.id, name: b.name, input: b.input, result: undefined, isError: false, done: false } });
        break;
      }
      case 'event:message.user': {
        // internal-реплика живым клиентам кадром, в журнале — запись 'u' (выше); кадр в хвосте ринга — не результат инструмента
        if (e.internal === true) continue;
        const target = e.toolUseId !== undefined ? findToolUse(items, e.toolUseId) : undefined;
        if (target) {
          target.data['result'] = e.result;
          target.data['isError'] = e.isError === true;
          target.data['done'] = true;
        } else {
          items.push({ kind: 'tool-result', data: { toolName: e.toolName, isError: e.isError === true, result: e.result, ...(e.toolUseId !== undefined ? { toolUseId: e.toolUseId } : {}) } });
        }
        break;
      }
      case 'event:context.compact': {
        // «сжимаю» в строке активности — не предмет; строка с цифрами — предмет, изложение — под ней
        if (e.phase === 'summary') {
          const last = [...items].reverse().find((it) => it.kind === 'compact');
          if (last && e.summary) last.data['summary'] = e.summary;
        } else if (e.phase !== 'start') {
          items.push({
            kind: 'compact',
            data: e.phase === 'failed'
              ? { failed: true, ...(e.error !== undefined ? { error: e.error } : {}) }
              : { ...(e.trigger !== undefined ? { trigger: e.trigger } : {}), ...(e.preTokens !== undefined ? { preTokens: e.preTokens } : {}), ...(e.postTokens !== undefined ? { postTokens: e.postTokens } : {}), ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}) },
          });
        }
        break;
      }
      default:
        // состояния, итоги хода, повторы API, карточки и субагенты — в ленте из истории не нужны (у Claude из транскрипта их тоже нет)
        break;
    }
  }
  return items;
}

function findToolUse(items: TranscriptItem[], toolUseId: string): TranscriptItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === 'tool-use' && it.data['id'] === toolUseId) return it;
  }
  return undefined;
}
