"""QR code generation wrapper (refuses unverified non-HTTPS URLs by default)."""

from __future__ import annotations

import io
from urllib.parse import urlparse


class QRDependencyError(RuntimeError):
    """Raised when optional qrcode library is not installed."""


def validate_qr_target_url(url: str, *, allow_http_local: bool = False) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme == "https" and parsed.netloc:
        return url.strip()
    if allow_http_local and parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "localhost"}:
        return url.strip()
    raise ValueError(
        f"QR codes require a verified https:// URL (got {url!r}). "
        "Generate printable QR codes only after verifying the final public URL."
    )


def generate_qr_png(url: str, *, allow_http_local: bool = False) -> bytes:
    """Generate a real scannable PNG QR code via the optional `qrcode[pil]` package."""
    safe_url = validate_qr_target_url(url, allow_http_local=allow_http_local)
    try:
        import qrcode  # type: ignore[import-not-found]
    except ImportError as exc:
        raise QRDependencyError(
            "Optional package 'qrcode[pil]' is not installed. Install it via: uv pip install '.[generator]'"
        ) from exc

    img = qrcode.make(safe_url)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
