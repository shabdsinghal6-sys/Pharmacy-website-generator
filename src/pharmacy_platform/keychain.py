"""macOS Keychain helper for storing local deployment credentials securely.

Never writes secrets to disk, logs, or source control.
"""

from __future__ import annotations

import subprocess

SERVICE_NAME = "pharmacy-web-gen"


class KeychainError(RuntimeError):
    """Raised when macOS Keychain interaction fails."""


def get_secret(account: str, service: str = SERVICE_NAME) -> str | None:
    """Read a secret from macOS Keychain, returning None if not found."""
    proc = subprocess.run(
        ["security", "find-generic-password", "-s", service, "-a", account, "-w"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode == 0:
        return proc.stdout.strip()
    if proc.returncode == 44:  # errSecItemNotFound
        return None
    raise KeychainError(f"Keychain lookup failed (exit {proc.returncode})")


def set_secret(account: str, value: str, service: str = SERVICE_NAME) -> None:
    """Store or update a secret in macOS Keychain."""
    if not account.strip() or not value:
        raise ValueError("Account and secret value must be non-empty")
    proc = subprocess.run(
        ["security", "add-generic-password", "-U", "-s", service, "-a", account, "-w", value],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise KeychainError(f"Keychain store failed (exit {proc.returncode})")


def delete_secret(account: str, service: str = SERVICE_NAME) -> bool:
    """Delete a secret from macOS Keychain. Returns True if removed."""
    proc = subprocess.run(
        ["security", "delete-generic-password", "-s", service, "-a", account],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode == 0:
        return True
    if proc.returncode == 44:
        return False
    raise KeychainError(f"Keychain delete failed (exit {proc.returncode})")
