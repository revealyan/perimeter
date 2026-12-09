#!/bin/bash
# Сборка D2 «Парящая колонка»: d2.css (части смеси D + 80-float.css) и index.html — на уровень выше
set -e
cd "$(dirname "$0")"
node build.mjs
