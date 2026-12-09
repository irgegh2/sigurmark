@echo off
chcp 65001 >nul
echo ========================================================
echo     SigurMark — Система разметки данных (СигурТех)
echo ========================================================
echo.

rem Check if compiled executable exists in dist/
if exist "dist\SigurMark\SigurMark.exe" (
    echo [*] Запуск скомпилированной версии: dist\SigurMark\SigurMark.exe
    start "" "dist\SigurMark\SigurMark.exe"
    exit /b 0
)

rem Otherwise run via Python
python --version >nul 2>&1
if %errorlevel% neq 0 (
    echo [!] Python не найден в PATH. Убедитесь, что Python 3.9+ установлен.
    pause
    exit /b 1
)

echo [*] Запуск через Python...
python app.py
pause
