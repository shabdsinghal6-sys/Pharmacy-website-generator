"""Functional and security tests for CSV/XLSX parsing, validation, and diffing."""

from __future__ import annotations

import io
import unittest
import zipfile

from pharmacy_platform.spreadsheet import (
    MAX_UPLOAD_BYTES,
    InventoryRow,
    SpreadsheetSecurityError,
    compute_inventory_diff,
    neutralize_csv_cell,
    parse_and_validate_inventory,
)


def make_xlsx(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in files.items():
            zf.writestr(name, content)
    return buf.getvalue()


class TestSpreadsheetSecurityAndDiff(unittest.TestCase):
    def test_valid_csv_and_column_mapping(self) -> None:
        raw = (
            "Item,Dose,Company,Qty\n"
            "Paracetamol,500mg,Acme Pharma,120\n"
            "Cetirizine,10mg,Beta Labs,0\n"
        ).encode("utf-8")
        res = parse_and_validate_inventory(
            filename="stock.csv",
            data=raw,
            column_mapping={
                "medicine_name": "Item",
                "strength": "Dose",
                "manufacturer": "Company",
                "quantity": "Qty",
            },
        )
        self.assertTrue(res.is_valid)
        self.assertEqual(len(res.rows), 2)
        self.assertEqual(res.rows[0].quantity, 120)
        self.assertEqual(res.rows[1].quantity, 0)

    def test_rejects_macro_and_legacy_extensions(self) -> None:
        for bad in ("stock.xlsm", "stock.xls", "stock.xlsb", "stock.txt"):
            with self.assertRaises(SpreadsheetSecurityError):
                parse_and_validate_inventory(filename=bad, data=b"abc")

    def test_csv_formula_and_xss_and_negative_qty_flagged(self) -> None:
        raw = (
            "medicine_name,strength,manufacturer,quantity\n"
            "=CMD|' /C calc'!A0,500mg,Acme,10\n"
            "<script>alert(1)</script>,10mg,Beta,5\n"
            "Aspirin,75mg,Gamma,-3\n"
            "Ibuprofen,400mg,Delta,12.5\n"
        ).encode("utf-8")
        res = parse_and_validate_inventory(filename="bad.csv", data=raw)
        self.assertFalse(res.is_valid)
        self.assertEqual(len(res.rows), 0)
        self.assertGreaterEqual(len(res.issues), 4)
        self.assertEqual(neutralize_csv_cell("=SUM(A1:A2)"), "'=SUM(A1:A2)")
        self.assertEqual(neutralize_csv_cell("Paracetamol"), "Paracetamol")

    def test_duplicate_medicine_keys_detected(self) -> None:
        raw = (
            "medicine_name,strength,manufacturer,quantity\n"
            "Paracetamol,500mg,Acme,10\n"
            " paracetamol ,500MG,ACME,20\n"
        ).encode("utf-8")
        res = parse_and_validate_inventory(filename="dup.csv", data=raw)
        self.assertFalse(res.is_valid)
        self.assertEqual(len(res.duplicates), 1)

    def test_rejects_oversized_and_null_byte_csv(self) -> None:
        with self.assertRaises(SpreadsheetSecurityError):
            parse_and_validate_inventory(filename="big.csv", data=b"a" * (MAX_UPLOAD_BYTES + 1))
        with self.assertRaises(SpreadsheetSecurityError):
            parse_and_validate_inventory(filename="bin.csv", data=b"a,b\x00,c\n")

    def test_valid_xlsx_parsing(self) -> None:
        sheet_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<sheetData>"
            '<row r="1">'
            '<c r="A1" t="s"><v>0</v></c>'
            '<c r="B1" t="s"><v>1</v></c>'
            '<c r="C1" t="s"><v>2</v></c>'
            '<c r="D1" t="s"><v>3</v></c>'
            "</row>"
            '<row r="2">'
            '<c r="A2" t="inlineStr"><is><t>Amoxicillin</t></is></c>'
            '<c r="B2" t="inlineStr"><is><t>250mg</t></is></c>'
            '<c r="C2" t="inlineStr"><is><t>HealCorp</t></is></c>'
            '<c r="D2"><v>42</v></c>'
            "</row>"
            "</sheetData></worksheet>"
        ).encode("utf-8")
        shared_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<si><t>medicine_name</t></si>"
            "<si><t>strength</t></si>"
            "<si><t>manufacturer</t></si>"
            "<si><t>quantity</t></si>"
            "</sst>"
        ).encode("utf-8")
        data = make_xlsx(
            {
                "xl/sharedStrings.xml": shared_xml,
                "xl/worksheets/sheet1.xml": sheet_xml,
            }
        )
        res = parse_and_validate_inventory(filename="stock.xlsx", data=data)
        self.assertTrue(res.is_valid)
        self.assertEqual(len(res.rows), 1)
        self.assertEqual(res.rows[0].medicine_name, "Amoxicillin")
        self.assertEqual(res.rows[0].quantity, 42)

    def test_xlsx_blocks_macro_dtd_external_and_formula(self) -> None:
        # Embedded macro binary
        with self.assertRaises(SpreadsheetSecurityError):
            parse_and_validate_inventory(
                filename="m.xlsx",
                data=make_xlsx({"xl/vbaProject.bin": b"macro", "xl/worksheets/sheet1.xml": b"<x/>"}),
            )
        # DTD / XXE entity
        with self.assertRaises(SpreadsheetSecurityError):
            parse_and_validate_inventory(
                filename="xxe.xlsx",
                data=make_xlsx(
                    {
                        "xl/worksheets/sheet1.xml": (
                            b'<!DOCTYPE foo [<!ENTITY xxe "boom">]><worksheet/>'
                        )
                    }
                ),
            )
        # External relationship
        with self.assertRaises(SpreadsheetSecurityError):
            parse_and_validate_inventory(
                filename="ext.xlsx",
                data=make_xlsx(
                    {
                        "xl/_rels/sheet1.xml.rels": (
                            b'<Relationships><Relationship Id="r1" TargetMode="External" Target="https://evil.test"/></Relationships>'
                        ),
                        "xl/worksheets/sheet1.xml": b"<worksheet><sheetData/></worksheet>",
                    }
                ),
            )
        # Formula cell
        with self.assertRaises(SpreadsheetSecurityError):
            parse_and_validate_inventory(
                filename="formula.xlsx",
                data=make_xlsx(
                    {
                        "xl/worksheets/sheet1.xml": (
                            b'<worksheet><sheetData><row r="1"><c r="A1"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>'
                        )
                    }
                ),
            )

    def test_xlsx_blocks_zip_bomb_ratio(self) -> None:
        bomb_xml = b" " * 200_000
        with self.assertRaises(SpreadsheetSecurityError):
            parse_and_validate_inventory(
                filename="bomb.xlsx",
                data=make_xlsx({"xl/worksheets/sheet1.xml": bomb_xml}),
            )

    def test_full_vs_incremental_diff_and_mass_deletion_guard(self) -> None:
        existing = [
            InventoryRow("a::1::x", "A", "1", "X", 10),
            InventoryRow("b::1::x", "B", "1", "X", 20),
            InventoryRow("c::1::x", "C", "1", "X", 30),
            InventoryRow("d::1::x", "D", "1", "X", 40),
        ]
        incoming = [
            InventoryRow("a::1::x", "A", "1", "X", 10),
            InventoryRow("b::1::x", "B", "1", "X", 25),
            InventoryRow("e::1::x", "E", "1", "X", 5),
        ]
        inc_diff = compute_inventory_diff(existing, incoming, mode="incremental")
        self.assertEqual(len(inc_diff.added), 1)
        self.assertEqual(len(inc_diff.modified), 1)
        self.assertEqual(len(inc_diff.unchanged), 1)
        self.assertEqual(len(inc_diff.removed), 0)
        self.assertFalse(inc_diff.mass_deletion_warning)

        full_diff = compute_inventory_diff(existing, incoming, mode="full_replacement")
        self.assertEqual(len(full_diff.removed), 2)  # 50% > 25% threshold
        self.assertTrue(full_diff.mass_deletion_warning)


if __name__ == "__main__":
    unittest.main()
