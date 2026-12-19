@echo off
cd /d "%~dp0"
echo Iniciando Miner Ultra Adventures 2...
start "" http://localhost:8123/
python -m http.server 8123
pause
