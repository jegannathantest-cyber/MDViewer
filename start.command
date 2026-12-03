#!/bin/bash
# Double-click to start MD Studio at http://localhost:5173
cd "$(dirname "$0")" || exit 1
open "http://localhost:5173/index.html"
exec python3 -m http.server 5173 --bind 127.0.0.1
