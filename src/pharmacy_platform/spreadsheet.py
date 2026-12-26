"""Hardened CSV and XLSX spreadsheet validation, parsing, and diff engine.

Security controls:
- Rejects macro-enabled files (.xlsm, vbaProject.bin).
- Enforces strict compressed size, uncompressed size, zip-entry count, and ratio limits.
- Rejects XML DTD / ENTITY declarations and external OOXML relationships.
- Enforces row-count, encoding, and integer quantity bounds (0..1_000_000, rejects bools/floats).
- Neutralizes CSV formula injection (=, +, -, @, tab, CR) on export and rejects raw HTML/script payloads.
- Detects duplicate and ambiguous medicine matching keys.
- Computes deterministic full-replacement and incremental diffs with mass-deletion guard.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

MAX_UPLOAD_BYTES = 5 * 1024 * 1024       # 5 MB compressed/raw upload cap
MAX_XLSX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
MAX_XLSX_ENTRIES = 50
MAX_XLSX_COMPRESSION_RATIO = 100.0
MAX_ROWS = 20_000
MAX_QUANTITY = 1_000_000
MASS_DELETION_RATIO = 0.25

REQUIRED_FIELDS = ("medicine_name", "strength", "manufacturer", "quantity")
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
HTML_TAG_RE = re.compile(r"<\s*/?\s*(?:script|iframe|object|embed|svg|img|style|link|meta|a)\b", re.IGNORECASE)
NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
CELL_REF_COL_RE = re.compile(r"^([A-Z]+)")
DTD_OR_ENTITY_RE = re.compile(rb"<!(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)

ALLOWED_EXTENSIONS = frozenset({".csv", ".xlsx"})
BLOCKED_EXTENSIONS = frozenset({".xlsm", ".xlsb", ".xltm", ".xls"})


class SpreadsheetSecurityError(ValueError):
    """Raised when an uploaded spreadsheet violates safety or format constraints."""


@dataclass(frozen=True)
class InventoryRow:
    sku_key: str
    medicine_name: str
    strength: str
    manufacturer: str
    quantity: int


@dataclass(frozen=True)
class RowIssue:
    row_number: int
    field: str
    message: str


@dataclass
class ParseResult:
    headers: list[str]
    rows: list[InventoryRow]
    issues: list[RowIssue] = field(default_factory=list)
    duplicates: list[str] = field(default_factory=list)

    @property
    def is_valid(self) -> bool:
        return not self.issues and not self.duplicates


@dataclass(frozen=True)
class InventoryDiff:
    mode: str
    added: list[InventoryRow]
    modified: list[tuple[InventoryRow, InventoryRow]]  # (old, new)
    unchanged: list[InventoryRow]
    removed: list[InventoryRow]
    mass_deletion_warning: bool


def normalize_sku_key(medicine_name: str, strength: str, manufacturer: str) -> str:
    """Create a deterministic normalized matching key."""
    parts = [
        NON_ALNUM_RE.sub("-", medicine_name.strip().lower()).strip("-"),
        NON_ALNUM_RE.sub("-", strength.strip().lower()).strip("-"),
        NON_ALNUM_RE.sub("-", manufacturer.strip().lower()).strip("-"),
    ]
    return "::".join(parts)


def neutralize_csv_cell(value: str) -> str:
    """Neutralize spreadsheet formula injection for safe CSV export."""
    if value and value[0] in FORMULA_PREFIXES:
        return "'" + value
    return value


def _validate_extension(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext in BLOCKED_EXTENSIONS:
        raise SpreadsheetSecurityError(
            f"Unsupported or macro-enabled spreadsheet format {ext!r}. Use .xlsx or .csv."
        )
    if ext not in ALLOWED_EXTENSIONS:
        raise SpreadsheetSecurityError(f"Unsupported file extension {ext!r}. Use .xlsx or .csv.")
    return ext


def _check_text_field(value: Any, row_number: int, field_name: str) -> tuple[str | None, RowIssue | None]:
    if value is None:
        return None, RowIssue(row_number, field_name, "Missing required value")
    text = str(value).strip()
    if not text:
        return None, RowIssue(row_number, field_name, "Must not be empty")
    if len(text) > 200:
        return None, RowIssue(row_number, field_name, "Exceeds maximum length (200 chars)")
    if "\x00" in text:
        return None, RowIssue(row_number, field_name, "Contains null byte")
    if HTML_TAG_RE.search(text):
        return None, RowIssue(row_number, field_name, "Contains disallowed HTML/script tag")
    if text[0] in FORMULA_PREFIXES:
        return None, RowIssue(row_number, field_name, "Starts with disallowed formula prefix character")
    return text, None


def _check_quantity(value: Any, row_number: int) -> tuple[int | None, RowIssue | None]:
    if isinstance(value, bool):
        return None, RowIssue(row_number, "quantity", "Boolean value is not a valid quantity")
    if isinstance(value, int):
        qty = value
    elif isinstance(value, str):
        stripped = value.strip()
        if not stripped or not re.fullmatch(r"-?\d+", stripped):
            return None, RowIssue(row_number, "quantity", f"Invalid integer quantity: {stripped!r}")
        qty = int(stripped)
    else:
        return None, RowIssue(row_number, "quantity", f"Invalid quantity type: {type(value).__name__}")

    if qty < 0:
        return None, RowIssue(row_number, "quantity", "Quantity cannot be negative")
    if qty > MAX_QUANTITY:
        return None, RowIssue(row_number, "quantity", f"Quantity exceeds max limit ({MAX_QUANTITY})")
    return qty, None


def _read_csv_matrix(data: bytes) -> list[list[str]]:
    if len(data) > MAX_UPLOAD_BYTES:
        raise SpreadsheetSecurityError(f"File exceeds {MAX_UPLOAD_BYTES} bytes limit")
    if b"\x00" in data:
        raise SpreadsheetSecurityError("Binary null bytes detected in CSV upload")
    try:
        decoded = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise SpreadsheetSecurityError("CSV must be valid UTF-8 text") from exc

    reader = csv.reader(io.StringIO(decoded, newline=""))
    matrix: list[list[str]] = []
    for idx, row in enumerate(reader, start=1):
        if idx > MAX_ROWS + 1:
            raise SpreadsheetSecurityError(f"Spreadsheet exceeds maximum row count ({MAX_ROWS})")
        matrix.append(row)
    return matrix


def _col_letters_to_index(col_letters: str) -> int:
    idx = 0
    for ch in col_letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def _safe_parse_xml(raw: bytes, entry_name: str) -> ET.Element:
    if DTD_OR_ENTITY_RE.search(raw):
        raise SpreadsheetSecurityError(f"Disallowed XML DTD/ENTITY declaration in {entry_name}")
    try:
        return ET.fromstring(raw)
    except ET.ParseError as exc:
        raise SpreadsheetSecurityError(f"Malformed XML inside XLSX ({entry_name}): {exc}") from exc


def _read_xlsx_matrix(data: bytes) -> list[list[str]]:
    if len(data) > MAX_UPLOAD_BYTES:
        raise SpreadsheetSecurityError(f"File exceeds {MAX_UPLOAD_BYTES} bytes limit")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data), mode="r")
    except zipfile.BadZipFile as exc:
        raise SpreadsheetSecurityError("Malformed or corrupted .xlsx archive") from exc

    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_XLSX_ENTRIES:
            raise SpreadsheetSecurityError(f"XLSX archive has too many entries ({len(infos)})")

        total_uncompressed = 0
        names: set[str] = set()
        for info in infos:
            lower_name = info.filename.lower()
            if ".." in info.filename or info.filename.startswith("/"):
                raise SpreadsheetSecurityError(f"Unsafe zip entry path: {info.filename!r}")
            if "vbaproject" in lower_name or lower_name.endswith(".bin"):
                raise SpreadsheetSecurityError("Macro-enabled content detected inside .xlsx archive")
            if info.file_size < 0 or info.compress_size < 0:
                raise SpreadsheetSecurityError("Invalid zip member sizes")
            total_uncompressed += info.file_size
            if total_uncompressed > MAX_XLSX_UNCOMPRESSED_BYTES:
                raise SpreadsheetSecurityError("XLSX uncompressed size exceeds safety limit (possible zip bomb)")
            if info.compress_size > 0 and (info.file_size / info.compress_size) > MAX_XLSX_COMPRESSION_RATIO:
                raise SpreadsheetSecurityError("XLSX compression ratio exceeds safety limit (possible zip bomb)")
            names.add(info.filename)

        # Reject external relationships (SSRF / external data links)
        for rel_name in names:
            if rel_name.endswith(".rels"):
                rel_bytes = zf.read(rel_name)
                root = _safe_parse_xml(rel_bytes, rel_name)
                for elem in root.iter():
                    if elem.attrib.get("TargetMode", "").lower() == "external":
                        raise SpreadsheetSecurityError(f"External relationship disallowed in {rel_name}")

        if "xl/worksheets/sheet1.xml" not in names:
            raise SpreadsheetSecurityError("XLSX is missing xl/worksheets/sheet1.xml")

        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = _safe_parse_xml(zf.read("xl/sharedStrings.xml"), "xl/sharedStrings.xml")
            for si in ss_root:
                if si.tag.endswith("si"):
                    parts = [el.text or "" for el in si.iter() if el.tag.endswith("}t") or el.tag == "t"]
                    shared_strings.append("".join(parts))

        sheet_root = _safe_parse_xml(zf.read("xl/worksheets/sheet1.xml"), "xl/worksheets/sheet1.xml")
        matrix: list[list[str]] = []
        for row_elem in sheet_root.iter():
            if not (row_elem.tag.endswith("}row") or row_elem.tag == "row"):
                continue
            if len(matrix) >= MAX_ROWS + 1:
                raise SpreadsheetSecurityError(f"Spreadsheet exceeds maximum row count ({MAX_ROWS})")

            cells: dict[int, str] = {}
            max_col = -1
            for cell in row_elem:
                if not (cell.tag.endswith("}c") or cell.tag == "c"):
                    continue
                ref = cell.attrib.get("r", "")
                m = CELL_REF_COL_RE.match(ref)
                col_idx = _col_letters_to_index(m.group(1)) if m else (max_col + 1)
                max_col = max(max_col, col_idx)

                ctype = cell.attrib.get("t", "")
                val_text = ""
                for child in cell:
                    if child.tag.endswith("}v") or child.tag == "v":
                        raw_v = child.text or ""
                        if ctype == "s":
                            try:
                                val_text = shared_strings[int(raw_v)]
                            except (ValueError, IndexError) as exc:
                                raise SpreadsheetSecurityError("Invalid shared string reference in XLSX") from exc
                        else:
                            val_text = raw_v
                    elif child.tag.endswith("}is") or child.tag == "is":
                        parts = [el.text or "" for el in child.iter() if el.tag.endswith("}t") or el.tag == "t"]
                        val_text = "".join(parts)
                    elif child.tag.endswith("}f") or child.tag == "f":
                        # Never execute formulas; reject formula cells explicitly in strict mode
                        raise SpreadsheetSecurityError("Spreadsheet formulas are not permitted; export values only")
                cells[col_idx] = val_text

            if max_col >= 0:
                matrix.append([cells.get(i, "") for i in range(max_col + 1)])
            else:
                matrix.append([])
        return matrix


def parse_and_validate_inventory(
    *,
    filename: str,
    data: bytes,
    column_mapping: dict[str, str] | None = None,
) -> ParseResult:
    """Validate and parse uploaded CSV or XLSX bytes into normalized InventoryRow objects."""
    if not data:
        raise SpreadsheetSecurityError("Uploaded file is empty")
    ext = _validate_extension(filename)
    matrix = _read_csv_matrix(data) if ext == ".csv" else _read_xlsx_matrix(data)
    if not matrix:
        raise SpreadsheetSecurityError("Spreadsheet contains no header row")

    headers = [h.strip() for h in matrix[0]]
    header_index = {h: idx for idx, h in enumerate(headers) if h}
    mapping = column_mapping or {field: field for field in REQUIRED_FIELDS}

    missing_cols = [
        f"{field} (mapped to {mapping.get(field)!r})"
        for field in REQUIRED_FIELDS
        if mapping.get(field) not in header_index
    ]
    if missing_cols:
        raise SpreadsheetSecurityError(f"Missing required mapped columns: {', '.join(missing_cols)}")

    rows: list[InventoryRow] = []
    issues: list[RowIssue] = []
    seen_keys: dict[str, int] = {}
    duplicates: list[str] = []

    for row_num, raw_row in enumerate(matrix[1:], start=2):
        # Skip completely empty trailing rows
        if not any(cell.strip() for cell in raw_row):
            continue

        def get_cell(field_name: str, row: list[str] = raw_row) -> str:
            idx = header_index[mapping[field_name]]
            return row[idx] if idx < len(row) else ""

        med_name, err1 = _check_text_field(get_cell("medicine_name"), row_num, "medicine_name")
        strength, err2 = _check_text_field(get_cell("strength"), row_num, "strength")
        manufacturer, err3 = _check_text_field(get_cell("manufacturer"), row_num, "manufacturer")
        qty, err4 = _check_quantity(get_cell("quantity"), row_num)

        for err in (err1, err2, err3, err4):
            if err is not None:
                issues.append(err)

        if None in (med_name, strength, manufacturer, qty):
            continue

        sku_key = normalize_sku_key(med_name, strength, manufacturer)
        if sku_key in seen_keys:
            duplicates.append(
                f"Duplicate medicine key '{sku_key}' on rows {seen_keys[sku_key]} and {row_num}"
            )
            continue
        seen_keys[sku_key] = row_num
        rows.append(
            InventoryRow(
                sku_key=sku_key,
                medicine_name=med_name,
                strength=strength,
                manufacturer=manufacturer,
                quantity=qty,
            )
        )

    return ParseResult(headers=headers, rows=rows, issues=issues, duplicates=duplicates)


def compute_inventory_diff(
    existing: list[InventoryRow],
    incoming: list[InventoryRow],
    *,
    mode: str,
) -> InventoryDiff:
    """Compute a deterministic diff for full_replacement or incremental updates."""
    if mode not in ("full_replacement", "incremental"):
        raise ValueError(f"Unsupported inventory update mode: {mode!r}")

    existing_map = {r.sku_key: r for r in existing}
    incoming_map = {r.sku_key: r for r in incoming}

    added: list[InventoryRow] = []
    modified: list[tuple[InventoryRow, InventoryRow]] = []
    unchanged: list[InventoryRow] = []
    removed: list[InventoryRow] = []

    for key in sorted(incoming_map):
        inc = incoming_map[key]
        if key not in existing_map:
            added.append(inc)
        else:
            old = existing_map[key]
            if (
                old.quantity != inc.quantity
                or old.medicine_name != inc.medicine_name
                or old.strength != inc.strength
                or old.manufacturer != inc.manufacturer
            ):
                modified.append((old, inc))
            else:
                unchanged.append(inc)

    if mode == "full_replacement":
        for key in sorted(existing_map):
            if key not in incoming_map:
                removed.append(existing_map[key])

    mass_deletion_warning = (
        mode == "full_replacement"
        and len(existing_map) > 0
        and (len(removed) / len(existing_map)) > MASS_DELETION_RATIO
    )

    return InventoryDiff(
        mode=mode,
        added=added,
        modified=modified,
        unchanged=unchanged,
        removed=removed,
        mass_deletion_warning=mass_deletion_warning,
    )
