// Сборка пульта тем же Vite, что и на машине: парсер Vite (oxc) строже местами, чем tsc — то, что проходит
// typecheck, должно собираться и в приложение (10.12: oxc не взял строку, на которую tsc не жаловался).
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));

it('приложение собирается Vite без ошибок', async () => {
  const out = await build({ root, configFile: `${root}/vite.config.ts`, logLevel: 'error', build: { write: false, emptyOutDir: false } });
  const files = (Array.isArray(out) ? out : [out]).flatMap((r) => ('output' in r ? r.output : []).map((f) => f.fileName));
  expect(files.some((f) => f.endsWith('.js'))).toBe(true);
  expect(files.some((f) => f.endsWith('.css'))).toBe(true);
}, 60_000);
