// Картинка из результата инструмента в транскрипте Claude Code (этап 3.5, ЭП-7 — паритет с бетой; копия
// supervisor/src/transcript.ts · findToolResultImage). Подгрузка истории (transcript.get) вырезает картинки из результатов
// инструментов (stripImages — главный вес кадра через туннель), оставляя пометку «картинка, N байт» и toolUseId; по кнопке
// окно просит одну картинку — cmd:transcript.image (маршрут драйвера, обоим уровням): ack { src } — data URL, не нашлась — {}.
// Файл — транскрипт профиля сессии (<CLAUDE_CONFIG_DIR аккаунта>/projects/<слаг cwd>/<claudeSessionId>.jsonl,
// transcriptPath из @perimeter/engine), какой есть на машине хоста. Сами читатели транскриптов (слаг, путь, взятые
// реплики) — в @perimeter/engine/transcript.ts; здесь только то, чего там нет.
import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

/**
 * Картинка из результата инструмента в транскрипте: потоково до первой записи с tool_use_id, без загрузки файла
 * целиком (транскрипты бывают по 100+ МБ). Резолвится data URL или null — не нашлась.
 */
export function findToolResultImage(path: string, toolUseId: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!existsSync(path)) { resolve(null); return; }
    const dataUrl = (mediaType: unknown, data: unknown): string | null =>
      typeof data === 'string' && data !== '' ? `data:${typeof mediaType === 'string' ? mediaType : 'image/png'};base64,${data}` : null;
    const input = createReadStream(path, 'utf8');
    const rl = createInterface({ input, crlfDelay: Infinity });
    let done = false;
    const finish = (r: string | null) => { if (done) return; done = true; rl.close(); resolve(r); };
    rl.on('line', (line) => {
      // id встречается и в строке вызова (assistant/tool_use) — там нет картинки, отсеем разбором
      if (done || !line.includes(toolUseId)) return;
      try {
        const rec = JSON.parse(line) as { toolUseResult?: unknown; message?: { content?: unknown } };
        const content = rec.message?.content;
        if (!Array.isArray(content)) return;
        for (const b of content as Array<Record<string, unknown>>) {
          if (b['type'] !== 'tool_result' || b['tool_use_id'] !== toolUseId) continue;
          // содержимое блока: [{ type: 'image', source: { type: 'base64', data, media_type } }]
          const inner = Array.isArray(b['content']) ? (b['content'] as Array<Record<string, unknown>>) : [];
          for (const c of inner) {
            const src = c['source'] as Record<string, unknown> | undefined;
            if (c['type'] === 'image' && src && src['type'] === 'base64') {
              const url = dataUrl(src['media_type'], src['data']);
              if (url) { finish(url); return; }
            }
          }
          // Read картинки: CLI дублирует её в toolUseResult { type: 'image', file: { base64, type } }
          const tur = rec.toolUseResult as Record<string, unknown> | undefined;
          const file = tur && typeof tur === 'object' ? (tur['file'] as Record<string, unknown> | undefined) : undefined;
          if (tur?.['type'] === 'image' && file) {
            const url = dataUrl(file['type'] ?? file['media_type'], file['base64']);
            if (url) { finish(url); return; }
          }
        }
      } catch { /* битая строка — мимо */ }
    });
    rl.on('close', () => finish(null));
    input.on('error', () => finish(null));
  });
}
