import unittest
from unittest.mock import patch

from services.rag import retrieve_context, retrieve_legal_knowledge


class TfidfRetrievalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.consumer_record = self.make_record(
            "synthetic-consumer-1",
            "consumer",
            "Synthetic test fixture: consumer purchase refund defective appliance.",
        )
        self.employment_record = self.make_record(
            "synthetic-employment-1",
            "employment",
            "Synthetic test fixture: employment wages and unpaid salary.",
        )
        self.property_record = self.make_record(
            "synthetic-property-1",
            "property",
            "Synthetic test fixture: rental deposit and lease repair.",
        )

    @staticmethod
    def make_record(document_id: str, category: str, text: str) -> dict[str, object]:
        return {
            "document_id": document_id,
            "title": f"Synthetic test fixture: {category} document",
            "document_type": "synthetic test fixture",
            "issuing_authority": "Synthetic test fixture, not an authority",
            "source_url": f"https://example.test/{document_id}",
            "jurisdiction": "Synthetic test fixture jurisdiction",
            "categories": [category],
            "citation": "Synthetic test fixture citation, not a legal citation",
            "section": "Synthetic test fixture section",
            "effective_from": None,
            "effective_to": None,
            "language": "en",
            "text": text,
            "retrieved_at": "2026-12-20",
            "version": "Synthetic test fixture",
        }

    def test_relevant_record_remains_available_at_default_threshold(self) -> None:
        records = [
            self.consumer_record,
            self.employment_record,
            self.property_record,
        ]
        with patch("services.rag.load_legal_knowledge", return_value=records):
            results = retrieve_legal_knowledge(
                "defective appliance refund",
                category="consumer",
            )

        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["document_id"], "synthetic-consumer-1")
        self.assertEqual(
            set(results[0]),
            {
                "document_id",
                "title",
                "citation",
                "section",
                "source_url",
                "jurisdiction",
                "categories",
                "text",
            },
        )
        self.assertEqual(results[0]["categories"], ["consumer"])

    def test_unrelated_low_similarity_record_is_filtered_by_default(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[self.consumer_record],
        ):
            results = retrieve_legal_knowledge("astronomical terminology")

        self.assertEqual(results, [])

    def test_min_similarity_can_be_adjusted(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[self.consumer_record],
        ):
            results = retrieve_legal_knowledge(
                "unrelated test query",
                min_similarity=0.01,
            )

        self.assertEqual(
            [record["document_id"] for record in results],
            ["synthetic-consumer-1"],
        )

    def test_rental_property_filter_maps_to_property_category(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[self.property_record, self.consumer_record],
        ):
            results = retrieve_legal_knowledge(
                "rental deposit lease",
                category="rental_property",
            )

        self.assertEqual(
            [record["document_id"] for record in results],
            ["synthetic-property-1"],
        )

    def test_no_matching_category_returns_empty_list(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[self.employment_record],
        ):
            self.assertEqual(
                retrieve_legal_knowledge("unpaid salary", category="consumer"),
                [],
            )

    def test_empty_knowledge_base_returns_empty_list(self) -> None:
        with patch("services.rag.load_legal_knowledge", return_value=[]):
            self.assertEqual(retrieve_legal_knowledge("refund"), [])

    def test_empty_query_returns_empty_without_loading_dataset(self) -> None:
        with patch("services.rag.load_legal_knowledge") as load:
            self.assertEqual(retrieve_legal_knowledge("  \t\n"), [])

        load.assert_not_called()

    def test_out_of_corpus_query_terms_return_no_results(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[self.consumer_record],
        ):
            self.assertEqual(
                retrieve_legal_knowledge("unrelated astronomical terminology"),
                [],
            )

    def test_non_indexable_text_returns_empty_list(self) -> None:
        record = self.make_record("synthetic-punctuation", "consumer", "!!! ???")
        with patch("services.rag.load_legal_knowledge", return_value=[record]):
            self.assertEqual(retrieve_legal_knowledge("refund"), [])

    def test_duplicate_chunks_are_returned_once(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[self.consumer_record, dict(self.consumer_record)],
        ):
            results = retrieve_legal_knowledge("defective refund")

        self.assertEqual(len(results), 1)

    def test_malformed_record_raises_clear_error(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[{"text": "Synthetic incomplete fixture"}],
        ):
            with self.assertRaisesRegex(ValueError, "missing retrieval fields"):
                retrieve_legal_knowledge("fixture")

    def test_loader_validation_error_is_not_silently_swallowed(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            side_effect=ValueError("Invalid legal knowledge dataset"),
        ):
            with self.assertRaisesRegex(ValueError, "Invalid legal knowledge"):
                retrieve_legal_knowledge("refund")

    def test_existing_context_interface_returns_text(self) -> None:
        with patch(
            "services.rag.load_legal_knowledge",
            return_value=[self.consumer_record],
        ):
            results = retrieve_context("defective refund", limit=1)

        self.assertEqual(results, [self.consumer_record["text"]])

    def test_invalid_category_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "category must be one of"):
            retrieve_legal_knowledge("complaint", category="cybercrime")

    def test_consumer_queries_retrieve_the_relevant_act_sections(self) -> None:
        queries = [
            (
                "defect quality quantity product goods defective",
                "consumer-protection-act-2019-section-2-defect-deficiency",
            ),
            (
                "deficiency service performance negligence loss injury",
                "consumer-protection-act-2019-section-2-defect-deficiency",
            ),
            (
                "complaint filed consumer electronically District Commission "
                "recognised association",
                "consumer-protection-act-2019-section-35-complaint-filing",
            ),
            (
                "proceedings District Commission admit reject complaint hearing "
                "opportunity admissibility decided twenty-one days",
                "consumer-protection-act-2019-section-36-district-proceedings",
            ),
            (
                "District Commission order remove defect replace goods return price "
                "compensation punitive damages costs",
                "consumer-protection-act-2019-section-39-findings-reliefs",
            ),
            (
                "limitation period complaint within two years cause action "
                "sufficient cause condoning delay",
                "consumer-protection-act-2019-section-69-limitation",
            ),
        ]

        for query, expected_document_id in queries:
            with self.subTest(query=query):
                results = retrieve_legal_knowledge(query, category="consumer")
                document_ids = [record["document_id"] for record in results]
                self.assertEqual(document_ids[0], expected_document_id)

    def test_unrelated_query_does_not_retrieve_consumer_law_records(self) -> None:
        self.assertEqual(
            retrieve_legal_knowledge(
                "astronomy telescope photosynthesis",
                category="consumer",
            ),
            [],
        )

    def test_real_consumer_retrieval_preserves_citation_and_source_url(self) -> None:
        results = retrieve_legal_knowledge(
            "complaint filed consumer electronically District Commission "
            "recognised association",
            category="consumer",
        )
        section_35 = next(
            record
            for record in results
            if record["document_id"]
            == "consumer-protection-act-2019-section-35-complaint-filing"
        )

        self.assertEqual(
            section_35["citation"],
            "Consumer Protection Act, 2019 (Act No. 35 of 2019), section 35",
        )
        self.assertEqual(
            section_35["source_url"],
            "https://indiacode.gov.in/handle/123456789/538611",
        )


if __name__ == "__main__":
    unittest.main()
