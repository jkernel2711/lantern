#!/bin/bash
export PATH="$HOME/.local/bin:/opt/homebrew/opt/python@3.12/libexec/bin:/usr/local/opt/python@3.12/libexec/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"
cd "$(dirname "$0")" || exit 1
need() { command -v "$1" >/dev/null 2>&1 || { echo; echo "  '$1' is not installed. Open Terminal and run:  brew install $2"; echo "  (no Homebrew? get it from https://brew.sh)"; read -n 1 -s -r -p "  Press any key to close"; exit 1; }; }
later() { ( sleep "${2:-2}"; open "$1" ) >/dev/null 2>&1 & }
need python3 python
need node node
need ollama ollama
[ -x .venv/bin/python ] || python3 -m venv .venv || exit 1
if [ ! -f .venv/.deps-ok ]; then .venv/bin/python -m pip install -q -r backend/requirements-dev.txt || exit 1; touch .venv/.deps-ok; fi
[ -d frontend/node_modules ] || (cd frontend && npm install --no-fund --no-audit) || exit 1
[ -f frontend/dist/index.html ] || (cd frontend && npx vite build) || exit 1
ollama list >/dev/null 2>&1 || { nohup ollama serve >/dev/null 2>&1 & sleep 3; }
for m in gemma4:26b-nvfp4 nomic-embed-text:latest; do ollama list | awk '{print $1}' | grep -qxF "$m" || ollama pull "$m" || exit 1; done
later http://127.0.0.1:7950 4
echo "Lantern at http://127.0.0.1:7950 - drop PDFs/.md into the library folder.  (Ctrl+C to stop)"
cd backend && exec ../.venv/bin/python -W ignore -m uvicorn app.main:app --host 127.0.0.1 --port 7950
