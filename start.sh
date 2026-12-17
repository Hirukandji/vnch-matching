#!/usr/bin/env bash
# Start auf macOS / Linux
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  echo "=== Erstinstallation: Python-Umgebung wird eingerichtet (einmalig) ==="
  python3 -m venv .venv
  .venv/bin/python -m pip install --upgrade pip
  .venv/bin/python -m pip install -r requirements.txt
fi
exec .venv/bin/python -m app
