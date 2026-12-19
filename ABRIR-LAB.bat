@echo off
cd /d "%~dp0"
start "" "http://127.0.0.1:8137/index.html"
python -m http.server 8137 --bind 127.0.0.1
pause
