"""Validation tests for pharmacy slugs, profiles, and image uploads."""

from __future__ import annotations

import unittest

from pharmacy_platform.validators import (
    MAX_PHOTO_BYTES,
    validate_image_upload,
    validate_pharmacy_slug,
    validate_public_profile,
)


class TestValidators(unittest.TestCase):
    def test_slug_rules(self) -> None:
        self.assertTrue(validate_pharmacy_slug("gupta-medical-hall").valid)
        self.assertFalse(validate_pharmacy_slug("admin").valid)
        self.assertFalse(validate_pharmacy_slug("../etc").valid)
        self.assertFalse(validate_pharmacy_slug("A_B").valid)

    def test_public_profile_validation(self) -> None:
        self.assertTrue(
            validate_public_profile({"pharmacy_name": "Sunrise Medical", "address": "Lucknow"}).valid
        )
        self.assertFalse(
            validate_public_profile({"pharmacy_name": "<b>Bad</b>", "address": "Lucknow"}).valid
        )
        self.assertFalse(validate_public_profile({"pharmacy_name": ""}).valid)

    def test_image_magic_bytes(self) -> None:
        self.assertTrue(validate_image_upload("photo.png", b"\x89PNG\r\n\x1a\n1234").valid)
        self.assertTrue(validate_image_upload("photo.jpg", b"\xff\xd8\xff\xe01234").valid)
        self.assertFalse(validate_image_upload("fake.png", b"<svg></svg>").valid)
        self.assertFalse(validate_image_upload("huge.png", b"\x89PNG\r\n\x1a\n" + b"0" * MAX_PHOTO_BYTES).valid)


if __name__ == "__main__":
    unittest.main()
