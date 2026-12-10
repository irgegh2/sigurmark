#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SigurMark (СигурМарк) — Официальный графический установщик для Windows 10/11
Разработано компанией «СигурТех» (SigurTech).
"""

import os
import sys
import shutil
import zipfile
import threading
import subprocess
import tkinter as tk
from tkinter import ttk, filedialog, messagebox

# Включение High-DPI для кристальной четкости шрифтов на мониторах Windows 10/11
try:
    import ctypes
    from ctypes import wintypes
    ctypes.windll.shcore.SetProcessDpiAwareness(1)
except Exception:
    pass


def get_real_desktop_path():
    """Получает настоящий физический путь к Рабочему столу через Windows Shell API."""
    try:
        from ctypes import wintypes
        CSIDL_DESKTOPDIRECTORY = 0x0010
        buf = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
        ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_DESKTOPDIRECTORY, None, 0, buf)
        if buf.value and os.path.isdir(buf.value):
            return buf.value
    except Exception:
        pass
    return os.path.join(os.path.expanduser("~"), "Desktop")


def get_real_programs_path():
    """Получает настоящий путь к папке ярлыков меню Пуск через Windows Shell API."""
    try:
        from ctypes import wintypes
        CSIDL_PROGRAMS = 0x0002
        buf = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
        ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_PROGRAMS, None, 0, buf)
        if buf.value and os.path.isdir(buf.value):
            return buf.value
    except Exception:
        pass
    return os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows', 'Start Menu', 'Programs')


class SigurMarkInstallerApp:
    def __init__(self, root):
        self.root = root
        self.root.title("Установка SigurMark (СигурТех)")
        self.root.geometry("620x460")
        self.root.resizable(False, False)
        self.root.configure(bg="#0f172a")

        self._set_window_icon()
        self._center_window()

        # Поиск архива полезной нагрузки (app_payload.zip)
        self.payload_zip = self._locate_payload()

        # Папка установки по умолчанию: C:\SigurTech\SigurMark
        self.install_path_var = tk.StringVar(value=r"C:\SigurTech\SigurMark")

        # Опции установки
        self.shortcut_desktop_var = tk.BooleanVar(value=True)
        self.shortcut_start_var = tk.BooleanVar(value=True)
        self.launch_after_var = tk.BooleanVar(value=True)

        # Главный контейнер экранов
        self.main_container = tk.Frame(self.root, bg="#0f172a")
        self.main_container.pack(fill="both", expand=True, padx=24, pady=20)

        # Стилизация ttk
        self._setup_styles()

        # Показываем первый экран конфигурации
        self._show_config_screen()

    def _set_window_icon(self):
        for base in [
            getattr(sys, '_MEIPASS', ''),
            os.path.dirname(os.path.abspath(__file__)),
            os.getcwd()
        ]:
            if not base:
                continue
            ico = os.path.join(base, "icon.ico")
            if os.path.exists(ico):
                try:
                    self.root.iconbitmap(ico)
                    break
                except Exception:
                    pass

    def _center_window(self):
        self.root.update_idletasks()
        w = 620
        h = 460
        sw = self.root.winfo_screenwidth()
        sh = self.root.winfo_screenheight()
        x = max(0, (sw - w) // 2)
        y = max(0, (sh - h) // 2)
        self.root.geometry(f"{w}x{h}+{x}+{y}")

    def _locate_payload(self):
        """Находит файл app_payload.zip в PyInstaller bundle или рядом с установщиком."""
        if getattr(sys, 'frozen', False):
            base = getattr(sys, '_MEIPASS', os.path.dirname(sys.executable))
        else:
            base = os.path.dirname(os.path.abspath(__file__))

        candidate = os.path.join(base, "app_payload.zip")
        if os.path.exists(candidate):
            return candidate

        alt = os.path.join(os.path.dirname(os.path.abspath(sys.argv[0])), "app_payload.zip")
        if os.path.exists(alt):
            return alt

        return candidate

    def _setup_styles(self):
        self.style = ttk.Style()
        self.style.theme_use('clam')
        
        self.style.configure(
            "Sigur.Horizontal.TProgressbar",
            troughcolor="#1e293b",
            background="#2563eb",
            darkcolor="#1d4ed8",
            lightcolor="#38bdf8",
            bordercolor="#334155",
            thickness=14
        )

    def _clear_container(self):
        for widget in self.main_container.winfo_children():
            widget.destroy()

    # --- Экран 1: Настройки установки ---
    def _show_config_screen(self):
        self._clear_container()

        # 1. Шапка с бейджем и заголовком
        header_frame = tk.Frame(self.main_container, bg="#0f172a")
        header_frame.pack(fill="x", pady=(0, 16))

        badge_row = tk.Frame(header_frame, bg="#0f172a")
        badge_row.pack(anchor="w", pady=(0, 4))

        title_badge = tk.Label(
            badge_row, text="SigurMark",
            bg="#2563eb", fg="#ffffff",
            font=("Segoe UI", 9, "bold"), padx=8, pady=2
        )
        title_badge.pack(side="left")

        company_badge = tk.Label(
            badge_row, text="СигурТех (SigurTech)",
            bg="#1e293b", fg="#38bdf8",
            font=("Segoe UI", 9, "bold"), padx=8, pady=2
        )
        company_badge.pack(side="left", padx=(8, 0))

        title_lbl = tk.Label(
            header_frame, text="Мастер установки SigurMark",
            bg="#0f172a", fg="#f8fafc",
            font=("Segoe UI", 16, "bold"), pady=4
        )
        title_lbl.pack(anchor="w")

        desc_lbl = tk.Label(
            header_frame,
            text="Система интеллектуальной разметки и маркировки данных.\n"
                 "Разработано компанией «СигурТех» (SigurTech).",
            bg="#0f172a", fg="#94a3b8",
            font=("Segoe UI", 9), justify="left"
        )
        desc_lbl.pack(anchor="w")

        # 2. Карточка выбора папки
        card = tk.Frame(self.main_container, bg="#1e293b", padx=16, pady=16, highlightthickness=1, highlightbackground="#334155")
        card.pack(fill="x", pady=(0, 16))

        path_title = tk.Label(
            card, text="Папка установки программы:",
            bg="#1e293b", fg="#f8fafc",
            font=("Segoe UI", 10, "bold")
        )
        path_title.pack(anchor="w", pady=(0, 6))

        path_row = tk.Frame(card, bg="#1e293b")
        path_row.pack(fill="x", pady=(0, 12))

        path_entry = tk.Entry(
            path_row, textvariable=self.install_path_var,
            bg="#0f172a", fg="#f8fafc", insertbackground="#ffffff",
            font=("Segoe UI", 9), relief="flat", highlightthickness=1, highlightbackground="#475569"
        )
        path_entry.pack(side="left", fill="x", expand=True, ipady=5, padx=(0, 8))

        browse_btn = tk.Button(
            path_row, text="Обзор...",
            command=self._on_browse_path,
            bg="#334155", fg="#f8fafc", activebackground="#475569", activeforeground="#ffffff",
            font=("Segoe UI", 9), relief="flat", padx=12, pady=3, cursor="hand2"
        )
        browse_btn.pack(side="right")

        # 3. Чекбоксы создания ярлыков
        chk1 = tk.Checkbutton(
            card, text="Создать ярлык на Рабочем столе (SigurMark.lnk)",
            variable=self.shortcut_desktop_var,
            bg="#1e293b", fg="#e2e8f0", selectcolor="#0f172a", activebackground="#1e293b", activeforeground="#ffffff",
            font=("Segoe UI", 9), relief="flat"
        )
        chk1.pack(anchor="w", pady=2)

        chk2 = tk.Checkbutton(
            card, text="Создать ярлык в меню Пуск",
            variable=self.shortcut_start_var,
            bg="#1e293b", fg="#e2e8f0", selectcolor="#0f172a", activebackground="#1e293b", activeforeground="#ffffff",
            font=("Segoe UI", 9), relief="flat"
        )
        chk2.pack(anchor="w", pady=2)

        chk3 = tk.Checkbutton(
            card, text="Запустить SigurMark сразу после завершения установки",
            variable=self.launch_after_var,
            bg="#1e293b", fg="#e2e8f0", selectcolor="#0f172a", activebackground="#1e293b", activeforeground="#ffffff",
            font=("Segoe UI", 9), relief="flat"
        )
        chk3.pack(anchor="w", pady=2)

        # 4. Панель кнопок
        bottom_bar = tk.Frame(self.main_container, bg="#0f172a")
        bottom_bar.pack(fill="x", side="bottom")

        cancel_btn = tk.Button(
            bottom_bar, text="Отмена",
            command=self.root.quit,
            bg="#1e293b", fg="#94a3b8", activebackground="#334155", activeforeground="#ffffff",
            font=("Segoe UI", 10), relief="flat", padx=16, pady=6, cursor="hand2"
        )
        cancel_btn.pack(side="left")

        install_btn = tk.Button(
            bottom_bar, text="Установить",
            command=self._start_installation,
            bg="#2563eb", fg="#ffffff", activebackground="#1d4ed8", activeforeground="#ffffff",
            font=("Segoe UI", 10, "bold"), relief="flat", padx=24, pady=6, cursor="hand2"
        )
        install_btn.pack(side="right")

    def _on_browse_path(self):
        chosen = filedialog.askdirectory(
            title="Выберите папку для установки SigurMark",
            initialdir=os.path.dirname(self.install_path_var.get())
        )
        if chosen:
            if not chosen.lower().endswith("sigurmark"):
                chosen = os.path.join(chosen, "SigurMark")
            self.install_path_var.set(chosen)

    # --- Экран 2: Индикатор прогресса ---
    def _show_progress_screen(self):
        self._clear_container()

        header_frame = tk.Frame(self.main_container, bg="#0f172a")
        header_frame.pack(fill="x", pady=(20, 20))

        title_lbl = tk.Label(
            header_frame, text="Установка SigurMark...",
            bg="#0f172a", fg="#f8fafc",
            font=("Segoe UI", 15, "bold")
        )
        title_lbl.pack(anchor="w")

        desc_lbl = tk.Label(
            header_frame, text="Пожалуйста, подождите. Распаковка файлов программы...",
            bg="#0f172a", fg="#94a3b8",
            font=("Segoe UI", 9)
        )
        desc_lbl.pack(anchor="w", pady=(4, 0))

        card = tk.Frame(self.main_container, bg="#1e293b", padx=20, pady=24, highlightthickness=1, highlightbackground="#334155")
        card.pack(fill="x", pady=10)

        self.status_lbl = tk.Label(
            card, text="Подготовка к установке...",
            bg="#1e293b", fg="#e2e8f0",
            font=("Segoe UI", 10, "bold"), anchor="w"
        )
        self.status_lbl.pack(fill="x", pady=(0, 6))

        self.detail_lbl = tk.Label(
            card, text="Инициализация архива...",
            bg="#1e293b", fg="#94a3b8",
            font=("Segoe UI", 8), anchor="w"
        )
        self.detail_lbl.pack(fill="x", pady=(0, 12))

        self.progress_bar = ttk.Progressbar(
            card, style="Sigur.Horizontal.TProgressbar",
            orient="horizontal", mode="determinate", maximum=100
        )
        self.progress_bar.pack(fill="x", ipady=2)

        self.progress_percent_lbl = tk.Label(
            card, text="0%",
            bg="#1e293b", fg="#38bdf8",
            font=("Segoe UI", 9, "bold"), anchor="e"
        )
        self.progress_percent_lbl.pack(fill="x", pady=(6, 0))

    # --- Экран 3: Завершение установки ---
    def _show_finish_screen(self, target_dir):
        self._clear_container()

        header_frame = tk.Frame(self.main_container, bg="#0f172a")
        header_frame.pack(fill="x", pady=(15, 15))

        success_badge = tk.Label(
            header_frame, text="✓ УСПЕШНО",
            bg="#10b981", fg="#ffffff",
            font=("Segoe UI", 9, "bold"), padx=8, pady=3
        )
        success_badge.pack(anchor="w")

        title_lbl = tk.Label(
            header_frame, text="Установка успешно завершена!",
            bg="#0f172a", fg="#f8fafc",
            font=("Segoe UI", 16, "bold"), pady=4
        )
        title_lbl.pack(anchor="w")

        card = tk.Frame(self.main_container, bg="#1e293b", padx=20, pady=20, highlightthickness=1, highlightbackground="#334155")
        card.pack(fill="x", pady=(0, 20))

        info_lbl1 = tk.Label(
            card, text="Программа SigurMark готова к работе на вашем компьютере.",
            bg="#1e293b", fg="#f8fafc",
            font=("Segoe UI", 10, "bold"), justify="left"
        )
        info_lbl1.pack(anchor="w", pady=(0, 8))

        info_lbl2 = tk.Label(
            card,
            text=f"Папка установки:\n{target_dir}\n\n"
                 "• Для запуска используйте созданный ярлык или файл SigurMark.exe\n"
                 "• Для удаления программы запустите Uninstall.bat в папке установки\n"
                 "• Разработано компанией «СигурТех» (SigurTech)",
            bg="#1e293b", fg="#94a3b8",
            font=("Segoe UI", 9), justify="left"
        )
        info_lbl2.pack(anchor="w")

        bottom_bar = tk.Frame(self.main_container, bg="#0f172a")
        bottom_bar.pack(fill="x", side="bottom")

        finish_btn = tk.Button(
            bottom_bar, text="Готово",
            command=lambda: self._on_finish(target_dir),
            bg="#2563eb", fg="#ffffff", activebackground="#1d4ed8", activeforeground="#ffffff",
            font=("Segoe UI", 10, "bold"), relief="flat", padx=30, pady=7, cursor="hand2"
        )
        finish_btn.pack(side="right")

    # --- Логика установки в фоновом потоке ---
    def _start_installation(self):
        target_dir = os.path.abspath(self.install_path_var.get().strip())
        if not target_dir:
            messagebox.showerror("Ошибка", "Укажите корректный путь для установки программы.")
            return

        if not os.path.exists(self.payload_zip):
            messagebox.showerror(
                "Ошибка дистрибутива",
                f"Не найден архив с файлами программы:\n{self.payload_zip}\n\n"
                "Убедитесь, что установщик запущен из полного комплекта поставки."
            )
            return

        self._show_progress_screen()

        worker = threading.Thread(target=self._installation_worker, args=(target_dir,), daemon=True)
        worker.start()

    def _installation_worker(self, target_dir):
        try:
            os.makedirs(target_dir, exist_ok=True)

            # 1. Открытие архива payload.zip
            with zipfile.ZipFile(self.payload_zip, 'r') as zf:
                file_list = zf.infolist()
                total_files = len(file_list)

                self._update_progress(5, "Распаковка дистрибутива...", f"Всего файлов: {total_files}")

                for idx, item in enumerate(file_list, 1):
                    zf.extract(item, target_dir)

                    if idx % 5 == 0 or idx == total_files:
                        pct = 5 + int((idx / total_files) * 80)
                        fname = os.path.basename(item.filename) or item.filename
                        self._update_progress(pct, f"Распаковка файлов ({idx}/{total_files})...", fname)

            # 2. Создание ярлыков
            self._update_progress(88, "Создание ярлыков...", "Настройка ярлыка SigurMark.lnk на Рабочем столе...")
            self._create_shortcuts(target_dir)

            # 3. Создание деинсталлятора Uninstall.bat
            self._update_progress(94, "Создание скрипта удаления...", "Генерация Uninstall.bat...")
            self._create_uninstaller(target_dir)

            # 4. Финализация
            self._update_progress(100, "Установка завершена!", "Все компоненты SigurMark успешно установлены.")
            self.root.after(400, lambda: self._show_finish_screen(target_dir))

        except Exception as e:
            self.root.after(0, lambda: messagebox.showerror(
                "Ошибка при установке",
                f"Произошла ошибка во время установки:\n{e}"
            ))
            self.root.after(0, self._show_config_screen)

    def _update_progress(self, percent, status_text, detail_text):
        def _apply():
            self.progress_bar['value'] = percent
            self.progress_percent_lbl.config(text=f"{percent}%")
            self.status_lbl.config(text=status_text)
            self.detail_lbl.config(text=detail_text)
        self.root.after(0, _apply)

    def _create_shortcuts(self, target_dir):
        """Создает ярлыки SigurMark.lnk через UTF-16 VBScript и Windows Shell API."""
        exe_path = os.path.join(target_dir, "SigurMark.exe")
        if not os.path.exists(exe_path):
            # Fallback check
            for f in os.listdir(target_dir):
                if f.lower().endswith(".exe") and "setup" not in f.lower():
                    exe_path = os.path.join(target_dir, f)
                    break

        icon_path = os.path.join(target_dir, "icon.ico")
        if not os.path.exists(icon_path):
            icon_path = exe_path

        locations = []
        if self.shortcut_desktop_var.get():
            desktop_dir = get_real_desktop_path()
            if os.path.exists(desktop_dir):
                locations.append(desktop_dir)

        if self.shortcut_start_var.get():
            start_dir = get_real_programs_path()
            if os.path.exists(start_dir):
                locations.append(start_dir)

        vbs_path = os.path.join(target_dir, "create_shortcut.vbs")

        for loc_dir in locations:
            # Удаляем старые ярлыки
            for old_name in ["SigurMark.lnk", "SODO 2.0.lnk", "СОДО 2.0.lnk", "РЎРћР”Рћ 2.0.lnk"]:
                old_p = os.path.join(loc_dir, old_name)
                if os.path.exists(old_p):
                    try:
                        os.remove(old_p)
                    except Exception:
                        pass

            shortcut_path = os.path.join(loc_dir, "SigurMark.lnk")
            vbs_content = f'''Set oWS = WScript.CreateObject("WScript.Shell")
sLinkFile = "{shortcut_path}"
Set oLink = oWS.CreateShortcut(sLinkFile)
oLink.TargetPath = "{exe_path}"
oLink.WorkingDirectory = "{target_dir}"
oLink.Description = "SigurMark — Система разметки данных (СигурТех)"
oLink.IconLocation = "{icon_path}, 0"
oLink.Save
'''
            try:
                with open(vbs_path, "w", encoding="utf-16") as f:
                    f.write(vbs_content)
                subprocess.run(["wscript.exe", "//B", "//Nologo", vbs_path], check=True)
            except Exception as se:
                print(f"[!] Shortcut warning: {se}")
            finally:
                if os.path.exists(vbs_path):
                    try:
                        os.remove(vbs_path)
                    except Exception:
                        pass

    def _create_uninstaller(self, target_dir):
        """Создает Uninstall.bat для чистого удаления программы и всех ярлыков."""
        uninstaller_path = os.path.join(target_dir, "Uninstall.bat")
        content = f"""@echo off
chcp 65001 >nul
title Удаление SigurMark (СигурТех)
echo ====================================================
echo   Удаление SigurMark (СигурТех)
echo ====================================================
echo.
echo [1/3] Завершение запущенных процессов SigurMark...
taskkill /F /IM SigurMark.exe /T >nul 2>&1
taskkill /F /IM SODO.exe /T >nul 2>&1
timeout /t 1 /nobreak >nul

echo [2/3] Удаление ярлыков программы...
del /f /q "%USERPROFILE%\\Desktop\\SigurMark.lnk" >nul 2>&1
del /f /q "%USERPROFILE%\\Desktop\\SODO 2.0.lnk" >nul 2>&1
del /f /q "%USERPROFILE%\\Desktop\\СОДО 2.0.lnk" >nul 2>&1
del /f /q "%USERPROFILE%\\OneDrive\\Desktop\\SigurMark.lnk" >nul 2>&1
del /f /q "%USERPROFILE%\\OneDrive\\Рабочий стол\\SigurMark.lnk" >nul 2>&1
del /f /q "%USERPROFILE%\\Рабочий стол\\SigurMark.lnk" >nul 2>&1
del /f /q "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\SigurMark.lnk" >nul 2>&1
del /f /q "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\SODO 2.0.lnk" >nul 2>&1

echo [3/3] Полное удаление файлов SigurMark...
cd /d "%TEMP%"
rd /s /q "{target_dir}" >nul 2>&1

echo.
echo ====================================================
echo   [OK] SigurMark успешно удален с вашего компьютера.
echo ====================================================
echo.
pause
"""
        with open(uninstaller_path, "w", encoding="utf-8") as f:
            f.write(content)

        run_bat = os.path.join(target_dir, "run_sigurmark.bat")
        with open(run_bat, "w", encoding="utf-8") as f:
            f.write("@echo off\nstart \"\" \"%~dp0SigurMark.exe\"\n")

    def _on_finish(self, target_dir):
        if self.launch_after_var.get():
            exe_path = os.path.join(target_dir, "SigurMark.exe")
            if os.path.exists(exe_path):
                try:
                    subprocess.Popen([exe_path], cwd=target_dir)
                except Exception as e:
                    print(f"[!] Launch error: {e}")

        self.root.destroy()


def main():
    root = tk.Tk()
    app = SigurMarkInstallerApp(root)
    root.mainloop()


if __name__ == '__main__':
    main()
