@echo off
setlocal
cd /d "%~dp0"
set PY=.venv\Scripts\python.exe
if not exist "%PY%" set PY=python

echo === Building & validating ONIX 3.1 ===
"%PY%" onix_tool.py build --release 3.1
if errorlevel 1 exit /b 1

echo.
echo === Building & validating ONIX 3.0 ===
"%PY%" onix_tool.py build --release 3.0
if errorlevel 1 exit /b 1

echo.
echo === Generating wholesale / BookManager info sheet ===
"%PY%" onix_tool.py po-sheet
if errorlevel 1 exit /b 1

echo.
echo Done! Files written to .\out\
pause
