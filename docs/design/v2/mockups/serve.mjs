// Статический сервер макетов v2 (дизайн-сессии): отдаёт эту папку на 127.0.0.1, смотреть через «Порты».
//
//   node docs/design/v2/mockups/serve.mjs [порт=8892]
//
// В папке есть index.html — отдаётся он, иначе — список подпапок-направлений со ссылками. Только GET и HEAD, путь не
// выходит за папку, только 127.0.0.1.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

process.title = 'http-server'; // иначе Node 24 в ss -p называется «MainThread» и «Порты» не узнаёт сервер

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 8892);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Страница-список: подпапки с index.html — крупно, остальные файлы папки — строкой ниже. */
function listing(dir, rel) {
  const names = readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  const dirs = names.filter((n) => statSync(join(dir, n)).isDirectory() && existsSync(join(dir, n, 'index.html')));
  const files = names.filter((n) => statSync(join(dir, n)).isFile());
  const base = rel === '/' ? '' : rel;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Макеты Perimeter v2</title>
<style>body{margin:0;padding:32px 40px;font:16px/1.5 system-ui,sans-serif;background:#15161a;color:#e8e8ea;max-width:900px}
h1{font-size:22px;margin:0 0 4px}p{color:#a0a2a8;margin:0 0 24px}a{color:#8ab4f8}
.nav{display:flex;flex-direction:column;gap:12px;margin-bottom:28px}.nav a{font-size:18px;padding:14px 18px;border:1px solid #2c2e35;border-radius:10px;text-decoration:none}
.nav a:hover{border-color:#8ab4f8}.nav small{display:block;color:#a0a2a8;font-size:13px;margin-top:2px}
.files a{margin-right:16px;font-size:14px}</style></head><body>
<h1>Макеты Perimeter v2</h1><p>Дизайн-сессии: каждое направление — отдельная папка, внутри галерея артбордов.</p>
<div class="nav">${dirs.map((d) => `<a href="${base}/${esc(d)}/">${esc(d)}<small>галерея — ${esc(d)}/index.html</small></a>`).join('') || '<p>пока пусто</p>'}</div>
<div class="files">${files.map((f) => `<a href="${base}/${esc(f)}">${esc(f)}</a>`).join('')}</div>
</body></html>`;
}

createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { res.writeHead(400); res.end(); return; }
  let file = resolve(join(ROOT, pathname));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) { res.writeHead(403); res.end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) {
    if (existsSync(join(file, 'index.html'))) file = join(file, 'index.html');
    else {
      const body = listing(file, pathname.endsWith('/') ? pathname : pathname + '/');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
  }
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end('нет такого файла'); return; }
  const body = readFileSync(file);
  res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store', 'content-length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`макеты v2: http://127.0.0.1:${PORT}`);
});
