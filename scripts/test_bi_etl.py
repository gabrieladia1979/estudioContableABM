#!/usr/bin/env python3
"""
Suite de validación automatizada (Python unittest) para el pipeline ETL de BI,
calidad de datos, Ley 25.326 y snapshot SSOT generado en src/data/biSnapshot.json.
"""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from bi_etl_pipeline import (
    ROOT,
    build_bi_snapshot,
    classify_segment,
    is_valid_email,
    run_data_quality_checks,
)


class TestAbmBiWarehouseAndQuality(unittest.TestCase):
    def test_email_validation_blocks_corrupted_records(self) -> None:
        self.assertFalse(is_valid_email("-@gmail.com"))
        self.assertFalse(is_valid_email("usuario..doble@dominio.com"))
        self.assertFalse(is_valid_email(""))
        self.assertTrue(is_valid_email("contacto@estudiocontableabm.com.ar"))

    def test_segment_classification_covers_three_abm_audiences(self) -> None:
        self.assertEqual(classify_segment(empresa="TUCSON S.R.L."), "Sociedades y Cooperativas")
        self.assertEqual(classify_segment(rubro="profesional monotributista"), "Monotributo y Profesionales")
        self.assertEqual(classify_segment(rubro="distribuidora mayorista"), "PyMEs, Comercios e Industrias")

    def test_data_quality_flags_invalid_emails_and_public_sector(self) -> None:
        dq = run_data_quality_checks(
            local_prospects=[{"empresa": "Taller Sur", "email": "info@tallersur.com.ar"}],
            legacy_pending=[
                {"empresa": "Mal Email", "email": "-@gmail.com"},
                {"empresa": "Ente Estatal", "email": "compras@organismo.gob.ar"},
            ],
            recovered_rows=[],
            published_news=[{"id": "n1", "sources": [{"url": "https://www.arca.gob.ar/1"}]}],
            crm_rows=[],
        )
        self.assertTrue(dq["passedHardAssertions"])
        self.assertEqual(dq["counters"]["invalidEmails"], 1)
        self.assertEqual(dq["counters"]["publicSectorRestricted"], 1)

    def test_live_repository_snapshot_integrity(self) -> None:
        snapshot = build_bi_snapshot(generated_at="2026-12-14T15:00:00Z")
        self.assertTrue(snapshot["dataQuality"]["passedHardAssertions"])
        self.assertTrue(snapshot["contentAndAiReadiness"]["ragGroundingReady"])
        self.assertEqual(snapshot["ssotSummary"]["verifiedLocalAccounts"], 56)
        self.assertGreater(snapshot["ssotSummary"]["totalUniqueAccounts"], 7000)

        saved_path = ROOT / "src" / "data" / "biSnapshot.json"
        self.assertTrue(saved_path.exists())
        saved = json.loads(saved_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["ssotSummary"]["totalUniqueAccounts"], snapshot["ssotSummary"]["totalUniqueAccounts"])


if __name__ == "__main__":
    unittest.main()
