#!/bin/bash
# Сборка G «Стекло»: glass.css и index.html — на уровень выше
set -e
cd "$(dirname "$0")"
node build.mjs
