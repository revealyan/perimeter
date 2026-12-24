#!/bin/bash
# Интерактивный стенд: демо-сервер беты + vite + Electron под Xvfb (изолированный HOME), CDP 9336
set -u
R=$(cd "$(dirname "$0")/../../.." && pwd); W=${UIWALK_DIR:-/tmp/wt-uiwalk}
rm -rf $W/home $W/demo-home; mkdir -p $W/home $W/demo-home $W/shots
cd $R
HOME=$W/demo-home PERIMETER_PORT=8899 setsid node node_modules/tsx/dist/cli.mjs packages/supervisor/scripts/demo-server.ts > $W/demo.log 2>&1 &
echo $! > $W/demo.pid
(cd apps/desktop && setsid npx vite dev --config renderer/vite.config.ts --port 5173 --strictPort > $W/vite.log 2>&1 & echo $! > $W/vite.pid)
sleep 6
HOME=$W/home PERIMETER_DEV_URL=http://localhost:5173 PERIMETER_BETA_UPSTREAM=ws://127.0.0.1:8899 setsid xvfb-run -a -s "-screen 0 1600x1000x24" npx electron apps/desktop --remote-debugging-port=9336 > $W/electron.log 2>&1 &
echo $! > $W/electron.pid
# окружение Electron: через systemd-run нельзя — переменные заданы выше через env у самой команды
sleep 8
ss -ltnp | grep -E ":(8899|5173|9336) " | cut -c1-100
