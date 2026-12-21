"""Seed a synthetic demo pharmacy for local preview (zero real data)."""

from __future__ import annotations

from pathlib import Path

from pharmacy_platform.local_store import LocalGeneratorStore
from pharmacy_platform.spreadsheet import InventoryRow, normalize_sku_key


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    store = LocalGeneratorStore(root / "private_data" / "generator.db")
    slug = "sunrise-medical-demo"
    if store.get_pharmacy(slug):
        print(f"Demo pharmacy '{slug}' already exists.")
        return 0

    store.create_pharmacy(
        slug,
        {
            "pharmacy_name": "Sunrise Medical Hall (Synthetic Demo)",
            "address": "123 Sample Market Road, Lucknow, UP",
            "drug_licence_number": "DEMO-UP-LKO-0000",
            "licence_holder_name": "Demo Licence Holder",
            "pharmacist_name": "Demo Pharmacist",
            "pharmacist_reg_number": "DEMO-REG-0000",
        },
    )
    demo_items = [
        ("Paracetamol", "500mg", "Demo Pharma", 140),
        ("Cetirizine", "10mg", "Sample Labs", 65),
        ("Amoxicillin", "250mg", "Example Biotech", 40),
        ("ORS Electrolyte Sachet", "21.8g", "CareLine Demo", 90),
        ("Ibuprofen", "400mg", "Demo Pharma", 55),
        ("Pantoprazole", "40mg", "Sample Labs", 80),
        ("Metformin", "500mg", "Example Biotech", 110),
        ("Vitamin D3", "60000 IU", "CareLine Demo", 32),
    ]
    rows = [
        InventoryRow(normalize_sku_key(n, s, m), n, s, m, q)
        for n, s, m, q in demo_items
    ]
    store.publish_inventory_atomic(slug, rows, mode="full_replacement")
    print(f"Seeded '{slug}' with {len(rows)} synthetic medicines.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
