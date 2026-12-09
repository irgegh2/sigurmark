#!/bin/bash
# ==============================================================================
# SigurMark (СигурМарк) — Автоматический установщик и лаунчер для Linux
# Разработано компанией «СигурТех» (SigurTech)
# Подходит для: Ubuntu, Debian, Astra Linux, РОСА, Alt Linux, Fedora, Arch, Mint
# ==============================================================================

set -e

# Переход в рабочую папку со скриптом
cd "$(dirname "$0")" || exit 1
APP_DIR="$(pwd)"

echo "=================================================================="
echo "    SigurMark — Установка и запуск на Linux | СигурТех"
echo "=================================================================="
echo ""

# 1. Поиск Python 3
PYTHON_CMD=""
if command -v python3 &>/dev/null; then
    PYTHON_CMD="python3"
elif command -v python &>/dev/null && python --version 2>&1 | grep -q "Python 3"; then
    PYTHON_CMD="python"
fi

if [ -z "$PYTHON_CMD" ]; then
    echo "[!] Ошибка: Python 3 не обнаружен!"
    echo "Пожалуйста, установите Python 3 с помощью пакетного менеджера вашей системы:"
    echo "  Ubuntu / Debian / Astra / Mint:  sudo apt update && sudo apt install -y python3 python3-pip python3-venv python3-tk ffmpeg"
    echo "  ROSA / Fedora / RHEL / CentOS:   sudo dnf install -y python3 python3-pip python3-tkinter ffmpeg"
    echo "  Arch Linux / Manjaro:            sudo pacman -S --needed python python-pip tk ffmpeg"
    echo "  Alt Linux:                       sudo apt-get install python3 python3-module-virtualenv python3-module-tkinter ffmpeg"
    echo ""
    read -p "Нажмите Enter для выхода..."
    exit 1
fi

PY_VER=$($PYTHON_CMD --version 2>&1)
echo "[*] Обнаружен $PY_VER"

# 2. Проверка venv и создание виртуального окружения
if [ ! -d "venv" ]; then
    echo "[*] Создание изолированного виртуального окружения Python (venv)..."
    if ! $PYTHON_CMD -m venv venv 2>/dev/null; then
        echo "[!] Модуль python3-venv не установлен или вызвал ошибку."
        echo "[*] Попытка развертывания через virtualenv..."
        if command -v virtualenv &>/dev/null; then
            virtualenv venv
        else
            echo "[!] Предупреждение: venv не создан. Рекомендуется установить: sudo apt install -y python3-venv"
            echo "[*] Продолжаем с системным интерпретатором..."
        fi
    fi
fi

# Активация виртуального окружения, если оно существует
if [ -d "venv" ] && [ -f "venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source venv/bin/activate
    RUN_PYTHON="python3"
    echo "[+] Виртуальное окружение venv успешно активировано."
else
    RUN_PYTHON="$PYTHON_CMD"
fi

# 3. Установка зависимостей
if [ ! -f "venv/.installed_ok" ]; then
    echo "[*] Проверка и установка библиотек (requirements.txt)..."
    $RUN_PYTHON -m pip install --upgrade pip --quiet 2>/dev/null || true
    if [ -f "requirements.txt" ]; then
        if $RUN_PYTHON -m pip install -r requirements.txt; then
            touch "venv/.installed_ok" 2>/dev/null || true
            echo "[+] Все зависимости успешно установлены."
        else
            echo "[!] Предупреждение: некоторые библиотеки не установились, пробуем продолжить."
        fi
    fi
fi

# 4. Создание вспомогательного скрипта run_sigurmark.sh
cat << 'EOF' > run_sigurmark.sh
#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1
if [ -d "venv" ] && [ -f "venv/bin/activate" ]; then
    # shellcheck disable=SC1091
    source venv/bin/activate
fi
python3 app.py
EOF
chmod +x run_sigurmark.sh

# 5. Создание ярлыка SigurMark.desktop
RUN_SCRIPT="$APP_DIR/run_sigurmark.sh"
ICON_TARGET="$APP_DIR/icon.png"

DESKTOP_ENTRY="[Desktop Entry]
Version=2.0
Type=Application
Name=SigurMark
Comment=Система интеллектуальной разметки и маркировки данных (СигурТех)
Exec=/bin/bash -c "$RUN_SCRIPT"
Icon=$ICON_TARGET
Terminal=false
Categories=Utility;Graphics;Science;
"

TARGET_DIRS=()

# Системное меню приложений
APP_MENU_DIR="$HOME/.local/share/applications"
if [ ! -d "$APP_MENU_DIR" ]; then
    mkdir -p "$APP_MENU_DIR" 2>/dev/null || true
fi
if [ -d "$APP_MENU_DIR" ]; then
    TARGET_DIRS+=("$APP_MENU_DIR")
fi

# Рабочий стол (на английском и русском)
if [ -d "$HOME/Desktop" ]; then
    TARGET_DIRS+=("$HOME/Desktop")
fi
if [ -d "$HOME/Рабочий стол" ]; then
    TARGET_DIRS+=("$HOME/Рабочий стол")
fi

for dir in "${TARGET_DIRS[@]}"; do
    TARGET_FILE="$dir/SigurMark.desktop"
    echo "$DESKTOP_ENTRY" > "$TARGET_FILE"
    chmod +x "$TARGET_FILE"
    if command -v gio &>/dev/null; then
        gio set "$TARGET_FILE" metadata::trusted true 2>/dev/null || true
    fi
    echo "[+] Ярлык создан: $TARGET_FILE"
done

# 6. Запуск приложения
echo ""
echo "=================================================================="
echo "    Запуск SigurMark..."
echo "    Веб-интерфейс доступен по адресу: http://127.0.0.1:5000"
echo "=================================================================="
echo ""

$RUN_PYTHON app.py

EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
    echo ""
    echo "[!] Приложение завершилось с кодом $EXIT_CODE."
    read -p "Нажмите Enter для выхода..."
fi
