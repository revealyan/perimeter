// Очередь событий адаптера: сообщения харнеса, готовность процесса и отмена карточки — в один поток движка.
// Общая для адаптеров «процесс на сессию» (Claude) и «процесс на аккаунт» (Codex: своя на каждую нить).
// Как AsyncQueue, но источник может упасть: после уже накопленных событий итератор бросит ошибку.

import type { HarnessEvent } from './types.js';

export class HarnessBus {
  private items: HarnessEvent[] = [];
  private waiters: Array<() => void> = [];
  private closed = false;
  private failure: unknown;
  private failed = false;

  push(ev: HarnessEvent): void {
    if (this.closed) return; // источник закрылся — поздние ready/отмена карточки уже никому не адресованы
    this.items.push(ev);
    const w = this.waiters.shift();
    if (w) w();
  }

  close(): void { this.closed = true; this.wake(); }
  fail(err: unknown): void { this.failure = err; this.failed = true; this.closed = true; this.wake(); }

  private wake(): void { for (const w of this.waiters.splice(0)) w(); }

  iterator(): AsyncIterableIterator<HarnessEvent> {
    const self = this;
    return {
      [Symbol.asyncIterator]() { return this; },
      async next(): Promise<IteratorResult<HarnessEvent>> {
        for (;;) {
          const item = self.items.shift();
          if (item !== undefined) return { value: item, done: false };
          if (self.failed) throw self.failure;
          if (self.closed) return { value: undefined, done: true };
          await new Promise<void>((resolve) => self.waiters.push(resolve));
        }
      },
    };
  }
}
