"""Desktop window, command-line options and lifecycle."""

import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

from .server import create_server
from .storage import write_json


def find_free_port(start_port=8765):
    for port in range(start_port, start_port + 50):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(('127.0.0.1', port))
                return port
        except OSError:
            continue
    return start_port

def main():
    import argparse
    parser = argparse.ArgumentParser(description="SigurMark — Система интеллектуальной разметки и маркировки данных (СигурТех)")
    parser.add_argument('--port', type=int, default=None, help="TCP порт сервера")
    parser.add_argument('--browser', action='store_true', help="Открыть в браузере")
    parser.add_argument('--no-gui', action='store_true', help="Headless режим")
    parser.add_argument('--data-dir', type=Path, help="Отдельный каталог настроек и данных")
    args = parser.parse_args()

    port = args.port if args.port is not None else find_free_port(8765)
    try:
        server = create_server(port, args.data_dir)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Не удалось запустить SigurMark. {error}\n")
    app_url = f"http://127.0.0.1:{server.server_port}/index.html"
    print(f"[*] SigurMark Server 2.0 (СигурТех) started at {app_url}")
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    if args.no_gui:
        print(f"[*] SigurMark запущен в фоновом режиме: {app_url}")
        try:
            server_thread.join()
        except KeyboardInterrupt:
            return

    use_webview = not args.browser
    if use_webview:
        try:
            import webview
            print("[*] Запуск нативного окна SigurMark (Desktop View)...")
            window = webview.create_window(
                title="SigurMark — Система разметки данных | СигурТех",
                url=app_url,
                width=1440,
                height=920,
                min_size=(1024, 700),
                background_color='#0c1017'
            )

            def choose_storage_directory(initial):
                dialog_type = webview.FileDialog.FOLDER if hasattr(webview, 'FileDialog') else webview.FOLDER_DIALOG
                directory = initial if isinstance(initial, str) and os.path.isdir(initial) else str(Path.home())
                selection = window.create_file_dialog(dialog_type, directory=directory)
                return selection[0] if selection else None

            def export_project_drafts(draft_ids):
                dialog_type = webview.FileDialog.SAVE if hasattr(webview, 'FileDialog') else webview.SAVE_DIALOG
                selection = window.create_file_dialog(dialog_type, save_filename='sigurmark-drafts.json')
                if not selection:
                    return False
                filename = selection if isinstance(selection, str) else selection[0]
                target = server.storage.export_destination(filename)
                drafts = [draft for draft in server.drafts.load() if draft['id'] in draft_ids]
                write_json(target, drafts)
                return True

            close_allowed = threading.Event()
            close_pending = threading.Event()

            def finish_close(saved):
                close_pending.clear()
                if saved is True:
                    close_allowed.set()
                    window.destroy()

            def save_before_close():
                try:
                    script = 'window.sodoApp?.finishProjectBeforeClose() ?? Promise.resolve(true)'
                    window.evaluate_js(script, callback=finish_close)
                except Exception as error:
                    print(f"[!] Не удалось выполнить сохранение перед закрытием: {error}")
                    close_pending.clear()

            def on_closing():
                if close_allowed.is_set() or not window.events.loaded.is_set():
                    return True
                if not close_pending.is_set():
                    close_pending.set()
                    threading.Thread(target=save_before_close, daemon=True).start()
                return False

            window.expose(choose_storage_directory, export_project_drafts)
            window.events.closing += on_closing
            webview.start(debug=False)
            return
        except Exception as e:
            print(f"[!] PyWebView недоступен ({e}), переключение на браузер...")

    print(f"[*] Открытие интерфейса в браузере: {app_url}")
    webbrowser.open(app_url)

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\n[*] Завершение работы SigurMark...")
