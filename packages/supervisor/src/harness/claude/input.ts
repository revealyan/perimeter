// Адаптер Claude: реплика человека → кадр стримингового входа Agent SDK (первый шов харнесов, стори H0.1).
// Чистая функция: движок сессии больше не знает, как выглядит вход SDK.

import type { SdkUserInput } from '../../session/types.js';

/**
 * Реплика человека → SdkUserInput. Картинки — data-URL или чистый base64; пустая (data URL без данных — вставка
 * файла 0 байт) не шлётся: Claude Code заменит её на «Image file is empty», а клиент старой версии такую ещё
 * может прислать. Без картинок — просто текст (не массив из одного блока).
 */
export function toSdkUserInput(text: string, imagesIn?: string[]): SdkUserInput {
  const images = imagesIn?.filter((d) => d.replace(/^data:[^,]*,/, '').trim() !== '');
  const content: SdkUserInput['message']['content'] = images && images.length
    ? [
        { type: 'text', text },
        ...images.map((data) => {
          // принимаем и полный dataURL (data:image/jpeg;base64,…), и чистый base64 (по умолчанию png)
          const m = /^data:(image\/[a-z+]+);base64,(.*)$/s.exec(data);
          return {
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: (m?.[1] ?? 'image/png') as 'image/png', data: m?.[2] ?? data },
          };
        }),
      ]
    : text;
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' };
}
