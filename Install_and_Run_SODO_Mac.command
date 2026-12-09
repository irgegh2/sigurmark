#!/bin/bash
# ==============================================================================
# SODO 2.0 — Лаунчер и установщик для macOS
# Автоматическая настройка окружения, установка зависимостей и запуск в 1 клик
# ==============================================================================

# Переход в папку со скриптом
cd "$(dirname "$0")" || exit 1

echo "=================================================================="
echo "    СОДО 2.0 (SODO) — ИИ-Демаркация объектов и видео-анализ"
echo "=================================================================="
echo ""

# 1. Поиск интерпретатора Python 3
PYTHON_CMD=""
if command -v python3 &>/dev/null; then
    PYTHON_CMD="python3"
elif command -v python &>/dev/null && python --version 2>&1 | grep -q "Python 3"; then
    PYTHON_CMD="python"
fi

if [ -z "$PYTHON_CMD" ]; then
    echo "[!] Ошибка: Python 3 не обнаружен на вашем Mac!"
    echo "Установите Python 3 с официального сайта: https://www.python.org"
    echo "или через Homebrew: brew install python"
    echo ""
    read -p "Нажмите Enter для выхода..."
    exit 1
fi

PY_VER=$($PYTHON_CMD --version 2>&1)
echo "[*] Обнаружен $PY_VER"

# 2. Создание изолированного виртуального окружения Python (venv)
if [ ! -d "venv" ]; then
    echo "[*] Первый запуск: создаем изолированное окружение Python (venv)..."
    $PYTHON_CMD -m venv venv
    if [ $? -ne 0 ]; then
        echo "[!] Ошибка при создании venv. Попробуем запустить с системным python..."
    fi
fi

# Активация venv если создан
if [ -f "venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source venv/bin/activate
fi

# Установка зависимостей при первом запуске
if [ ! -f "venv/.installed_ok" ]; then
    echo "[*] Проверка и установка библиотек (requirements.txt)..."
    python -m pip install --upgrade pip --quiet
    if [ -f "requirements.txt" ]; then
        python -m pip install -r requirements.txt
        if [ $? -eq 0 ]; then
            touch "venv/.installed_ok"
            echo "[+] Все библиотеки успешно установлены."
        else
            echo "[!] Предупреждение: некоторые библиотеки могли не установиться."
        fi
    fi
fi

# 3. Создание ярлыка на Рабочем столе macOS (~/Desktop)
DESKTOP_DIR="$HOME/Desktop"
DESKTOP_SHORTCUT="$DESKTOP_DIR/SODO 2.0.command"
APP_DIR="$(pwd)"

if [ -d "$DESKTOP_DIR" ] && [ ! -f "$DESKTOP_SHORTCUT" ]; then
    echo "[*] Создание ярлыка запуска на Рабочем столе..."
    cat << EOF > "$DESKTOP_SHORTCUT"
#!/bin/bash
cd "$APP_DIR" || exit 1
bash "./Install_and_Run_SODO_Mac.command"
EOF
    chmod +x "$DESKTOP_SHORTCUT"
    echo "[+] Ярлык 'SODO 2.0.command' создан на Рабочем столе!"
fi

# 4. Запуск приложения СОДО 2.0
echo ""
echo "=================================================================="
echo "    Запуск сервера СОДО 2.0..."
echo "=================================================================="
echo ""

python app.py

EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
    echo ""
    echo "[!] Приложение завершило работу с кодом $EXIT_CODE."
    read -p "Нажмите Enter для выхода..."
fi
