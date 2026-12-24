import unittest

from services.legal_knowledge import (
    CATEGORIES,
    load_legal_knowledge,
    validate_legal_knowledge,
)


class LegalKnowledgeValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.valid_record = {
            "document_id": "test-source-1",
            "title": "Source title supplied by the test",
            "document_type": "act",
            "issuing_authority": "Test authority",
            "source_url": "https://example.gov.in/source",
            "jurisdiction": "India",
            "categories": ["consumer"],
            "citation": "Test citation",
            "section": "Test section",
            "effective_from": None,
            "effective_to": None,
            "language": "en",
            "text": "Source text supplied only as a validator test fixture.",
            "retrieved_at": "2026-12-20",
            "version": "test-version",
        }

    def test_accepts_valid_record_and_all_supported_categories(self) -> None:
        record = dict(self.valid_record)
        record["categories"] = sorted(CATEGORIES)

        self.assertEqual(validate_legal_knowledge([record]), [record])

    def test_validator_accepts_an_empty_array(self) -> None:
        self.assertEqual(validate_legal_knowledge([]), [])

    def test_loads_and_validates_curated_consumer_act_records(self) -> None:
        records = load_legal_knowledge()

        self.assertEqual(len(records), 5)
        self.assertEqual(validate_legal_knowledge(records), records)
        self.assertEqual(
            {record["section"] for record in records},
            {"2(10)-(11)", "35", "36", "39", "69"},
        )
        self.assertTrue(all(record["categories"] == ["consumer"] for record in records))

    def test_rejects_missing_required_metadata(self) -> None:
        record = dict(self.valid_record)
        del record["issuing_authority"]

        with self.assertRaisesRegex(ValueError, "issuing_authority"):
            validate_legal_knowledge([record])

    def test_rejects_unsupported_category(self) -> None:
        record = dict(self.valid_record)
        record["categories"] = ["family"]

        with self.assertRaisesRegex(ValueError, "supported categories"):
            validate_legal_knowledge([record])

    def test_rejects_invalid_source_url(self) -> None:
        record = dict(self.valid_record)
        record["source_url"] = "file:///local/source"

        with self.assertRaisesRegex(ValueError, "absolute HTTP or HTTPS"):
            validate_legal_knowledge([record])

    def test_rejects_invalid_dates_and_reversed_effective_period(self) -> None:
        record = dict(self.valid_record)
        record["retrieved_at"] = "2026-02-30"
        with self.assertRaisesRegex(ValueError, "retrieved_at"):
            validate_legal_knowledge([record])

        record = dict(self.valid_record)
        record["effective_from"] = "2026-12-20"
        record["effective_to"] = "2026-01-01"
        with self.assertRaisesRegex(ValueError, "earlier than effective_from"):
            validate_legal_knowledge([record])

    def test_rejects_empty_legal_text(self) -> None:
        record = dict(self.valid_record)
        record["text"] = "  "

        with self.assertRaisesRegex(ValueError, "non-empty source text"):
            validate_legal_knowledge([record])

    def test_rejects_duplicate_document_ids(self) -> None:
        duplicate = dict(self.valid_record)

        with self.assertRaisesRegex(ValueError, "is not unique"):
            validate_legal_knowledge([self.valid_record, duplicate])

    def test_rejects_non_array_dataset(self) -> None:
        with self.assertRaisesRegex(ValueError, "JSON array"):
            validate_legal_knowledge({})


if __name__ == "__main__":
    unittest.main()
