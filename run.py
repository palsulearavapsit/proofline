import os
import shutil
import subprocess
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent


def npm_command(*arguments: str) -> list[str]:
    if os.name == "nt":
        return ["cmd.exe", "/d", "/c", "npm " + " ".join(arguments)]
    return ["npm", *arguments]


def run_npm(*arguments: str) -> int:
    try:
        return subprocess.run(
            npm_command(*arguments),
            cwd=PROJECT_ROOT,
            check=False,
        ).returncode
    except OSError as error:
        print(f"Could not run npm: {error}", file=sys.stderr)
        return 1


def main() -> int:
    if shutil.which("node") is None or shutil.which("npm") is None:
        print("Node.js 22+ and npm are required to run Proofline.", file=sys.stderr)
        return 1

    if not (PROJECT_ROOT / "node_modules" / "next").is_dir():
        print("Installing project dependencies...")
        install_result = run_npm("ci")
        if install_result != 0:
            return install_result

    print("Starting Proofline at http://localhost:3000")
    return run_npm("run", "dev")


if __name__ == "__main__":
    raise SystemExit(main())
