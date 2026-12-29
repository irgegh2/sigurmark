"""Install the locked build dependencies with CPU-only PyTorch on Windows and Linux."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
CPU_INDEX = 'https://download.pytorch.org/whl/cpu'
PINS = {
    'linux': ('a09987c95ec4cffdb6df798d3d641558110a334cfccce22f2f046d83142bc260',
              'a6bab91c40d469a656d361b8ec60ebdfd86c515ad47b2cd5037d17db30414d75'),
    'win32': ('738cd9237bf63443a5e5f9652e5115f7b0510b089636a43d4011e9fccede714f',
              '7fa995dff29396950418ced2f21c9bfee8b7b71e9e324a18a4b0489be762dd07'),
}


def cpu_requirements():
    include = True
    for line in (ROOT / 'requirements' / 'build.txt').read_text(encoding='utf-8').splitlines():
        if line and not line.startswith((' ', '#')):
            name = line.split('==', 1)[0]
            is_gpu = name.startswith(('cuda-', 'nvidia-')) and name != 'nvidia-ml-py'
            include = not is_gpu and name not in {'torch', 'torchvision', 'triton'}
        if include:
            yield line

    hashes = PINS[sys.platform]
    for requirement, digest in zip(('torch==2.14.0+cpu', 'torchvision==0.29.0+cpu'), hashes):
        yield f'{requirement} --hash=sha256:{digest}'


def main():
    if sys.platform not in PINS:
        sys.exit('This script requires an x86-64 Linux or Windows build host.')
    with TemporaryDirectory() as work:
        requirements = Path(work) / 'requirements.txt'
        requirements.write_text('\n'.join(cpu_requirements()) + '\n', encoding='utf-8')
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--no-cache-dir',
                        '--extra-index-url', CPU_INDEX, '-r', str(requirements)], check=True)


if __name__ == '__main__':
    main()
