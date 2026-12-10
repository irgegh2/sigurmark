@echo off
chcp 65001 >nul
set "ROOT=%~dp0..\.."
if exist "%ROOT%\dist\SigurMark\SigurMark.exe" (
    start "" "%ROOT%\dist\SigurMark\SigurMark.exe"
    exit /b 0
)
if not exist "%ROOT%\venv\Scripts\python.exe" (
    py -3.12 -m venv "%ROOT%\venv" || exit /b 1
)
set "PYTHON=%ROOT%\venv\Scripts\python.exe"
set "LOCK=%ROOT%\requirements\runtime.txt"
set "STAMP=%ROOT%\venv\.sigurmark-runtime"
"%PYTHON%" -c "import sys; sys.exit(sys.version_info[:2] != (3, 12))" || (
    echo SigurMark requires Python 3.12.
    exit /b 1
)
"%PYTHON%" -c "import hashlib, pathlib, sys; p=pathlib.Path(sys.argv[2]); sys.exit(not p.is_file() or p.read_text().strip() != hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())" "%LOCK%" "%STAMP%"
if errorlevel 1 (
    "%PYTHON%" -m pip install -r "%LOCK%" || exit /b 1
    "%PYTHON%" -c "import hashlib, pathlib, sys; pathlib.Path(sys.argv[2]).write_text(hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())" "%LOCK%" "%STAMP%" || exit /b 1
)
"%ROOT%\venv\Scripts\python.exe" "%ROOT%\app.py" %*
