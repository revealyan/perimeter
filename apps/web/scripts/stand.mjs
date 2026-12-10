// Стенд пульта: тот же Vite dev-сервер, что `npm run dev`, но с именем процесса «vite» — иначе Node 24 в ss -p
// называется «MainThread», и вкладка «Порты» в приложении не узнаёт dev-сервер (как у макетов serve.mjs).
// Останов — по PID: ss -ltnp | grep ":5174 ".
//   npm run stand -w @perimeter/web      (из корня: npm run web)
import { fileURLToPath } from 'node:url';

process.title = 'vite';
const root = fileURLToPath(new URL('..', import.meta.url));
const { createServer } = await import(new URL('../node_modules/vite/dist/node/index.js', import.meta.url));
const server = await createServer({ root, clearScreen: false });
await server.listen();
server.printUrls();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { await server.close(); process.exit(0); });
