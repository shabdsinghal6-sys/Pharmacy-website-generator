"""Lightweight local security gate for pharmacy-web-gen."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "src"

SECRET_PATTERNS = (
    ("private_key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("aws_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("github_token", re.compile(r"\b(?:ghp|gho|ghs|ghr)_[A-Za-z0-9]{30,}\b")),
)
UNSAFE_CODE_PATTERNS = (
    ("innerHTML", re.compile(r"\." + r"innerHTML\b")),
    ("shell_true", re.compile(r"\bshell\s*=\s*True\b")),
    ("eval_call", re.compile(r"\beval\s*\(")),
)


def main() -> int:
    failures: list[str] = []

    for env_file in ROOT.glob(".env*"):
        if env_file.name != ".env.example":
            failures.append(f"Unexpected secret file present: {env_file.name}")

    tracked_files = subprocess.run(
        ["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, text=False, check=False
    )
    paths: list[Path] = []
    if tracked_files.returncode == 0:
        for raw_path in tracked_files.stdout.split(b"\0"):
            if raw_path:
                candidate = ROOT / raw_path.decode("utf-8")
                if candidate.is_file() and candidate.suffix.lower() in {".py", ".js", ".ts", ".sql", ".toml", ".yml", ".yaml"}:
                    paths.append(candidate)
    else:
        paths = list(SRC_DIR.rglob("*.py")) + list((ROOT / "supabase").rglob("*.sql")) + list((ROOT / "platform").rglob("*.js"))

    for path in paths:
        text = path.read_text(encoding="utf-8")
        for label, pat in SECRET_PATTERNS:
            if pat.search(text):
                failures.append(f"{path.relative_to(ROOT)}: suspected secret ({label})")
        if path.suffix == ".py":
            for label, pat in UNSAFE_CODE_PATTERNS:
                if pat.search(text):
                    failures.append(f"{path.relative_to(ROOT)}: unsafe pattern ({label})")

    proc = subprocess.run(
        [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-v"],
        cwd=ROOT,
        env={"PATH": "/usr/bin:/bin", "PYTHONPATH": str(SRC_DIR)},
        check=False,
    )
    if proc.returncode != 0:
        failures.append("Unit/security test suite failed")

    if failures:
        print("SECURITY GATE FAILED:")
        for item in failures:
            print(f" - {item}")
        return 1

    print("SECURITY GATE PASSED (static checks + tests clean).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
