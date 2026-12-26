"""Input validation helpers for pharmacy profiles and permitted image uploads."""

from __future__ import annotations

import re
from dataclasses import dataclass

SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$")
MAX_PHOTO_BYTES = 2 * 1024 * 1024  # 2 MB
HTML_TAG_RE = re.compile(r"<[^>]+>")


@dataclass(frozen=True)
class ValidationOutcome:
    valid: bool
    errors: list[str]


def validate_pharmacy_slug(slug: str) -> ValidationOutcome:
    normalized = slug.strip().lower()
    if not SLUG_RE.fullmatch(normalized):
        return ValidationOutcome(
            False,
            ["Slug must be 3-63 chars, lowercase letters/digits/hyphens, starting and ending with letter/digit."],
        )
    if normalized in {"www", "admin", "api", "dashboard", "founder", "static", "auth", "login"}:
        return ValidationOutcome(False, [f"Slug {normalized!r} is reserved."])
    return ValidationOutcome(True, [])


def validate_public_profile(profile: dict[str, object]) -> ValidationOutcome:
    errors: list[str] = []
    for field in ("pharmacy_name", "address"):
        val = profile.get(field)
        if not isinstance(val, str) or not val.strip():
            errors.append(f"{field} is required.")
        elif len(val.strip()) > 300:
            errors.append(f"{field} exceeds 300 characters.")
        elif HTML_TAG_RE.search(val):
            errors.append(f"{field} must not contain HTML tags.")

    for opt_field in (
        "drug_licence_number",
        "licence_valid_from",
        "licence_valid_until",
        "licence_holder_name",
        "pharmacist_name",
        "pharmacist_qualification",
        "pharmacist_reg_number",
        "pharmacist_duty_hours",
        "pharmacist_photo_url",
    ):
        val = profile.get(opt_field)
        if val is None or val == "":
            continue
        if not isinstance(val, str):
            errors.append(f"{opt_field} must be text.")
        elif len(val.strip()) > 200:
            errors.append(f"{opt_field} exceeds 200 characters.")
        elif HTML_TAG_RE.search(val):
            errors.append(f"{opt_field} must not contain HTML tags.")
        elif opt_field == "pharmacist_photo_url" and not val.strip().lower().startswith("https://"):
            errors.append("pharmacist_photo_url must use https://.")

    return ValidationOutcome(len(errors) == 0, errors)


def validate_image_upload(filename: str, data: bytes) -> ValidationOutcome:
    """Validate permitted photo uploads strictly by magic bytes and size."""
    errors: list[str] = []
    if not data:
        return ValidationOutcome(False, ["Image file is empty."])
    if len(data) > MAX_PHOTO_BYTES:
        errors.append(f"Image exceeds max size of {MAX_PHOTO_BYTES} bytes.")

    lower = filename.lower()
    is_jpeg = data.startswith(b"\xff\xd8\xff")
    is_png = data.startswith(b"\x89PNG\r\n\x1a\n")
    is_webp = len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"

    if lower.endswith((".jpg", ".jpeg")) and is_jpeg:
        pass
    elif lower.endswith(".png") and is_png:
        pass
    elif lower.endswith(".webp") and is_webp:
        pass
    else:
        errors.append("Only verified JPEG, PNG, or WebP images matching file extension are allowed.")

    return ValidationOutcome(len(errors) == 0, errors)
