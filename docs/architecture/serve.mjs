// Раздача карты по HTTP на loopback — открыть её из приложения, когда репозиторий лежит на сервере:
// панель «Порты» видит порт как dev-сервер (node) и пробрасывает, клик по нему — карта открывается в браузере владельца.
//   node docs/architecture/serve.mjs [порт=8896]
// Отдаёт только map.html, README.md и img/*.webp; слушает 127.0.0.1, снаружи не виден.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const PORT = Number(process.argv[2] ?? 8896);
const here = import.meta.dirname;
// Имя процесса — как его покажет `ss -p`: без этого Node 24 называется «MainThread», и панель «Порты» не узнаёт
// в порту dev-сервер (список имён — DEV_PROC в renderer/src/lib/browserNav.ts), автопроброс не сработает.
process.title = 'http-server';
const TYPES = { '.html': 'text/html; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.webp': 'image/webp' };

// адрес → [файл, тип]; всё вне списка — 404 (исходники генератора раздавать незачем)
function fileOf(url) {
  const path = decodeURIComponent(url.split('?')[0]);
  if (path === '/favicon.ico') return 'no-content'; // браузер спрашивает его сам — чтобы без 404 в консоли
  if (path === '/' || path === '/map.html') return ['map.html', '.html'];
  if (path === '/README.md') return ['README.md', '.md'];
  const m = /^\/img\/([\w.-]+\.webp)$/.exec(path);
  return m ? [join('img', m[1]), '.webp'] : null;
}

createServer(async (req, res) => {
  const hit = fileOf(req.url ?? '/');
  if (hit === 'no-content') { res.writeHead(204); res.end(); return; }
  if (!hit) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('нет такого файла'); return; }
  try {
    const body = await readFile(join(here, hit[0]));
    res.writeHead(200, { 'content-type': TYPES[hit[1]], 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('нет такого файла');
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`карта программы: http://127.0.0.1:${PORT}/ — pid ${process.pid} (остановить: kill ${process.pid})`);
});
