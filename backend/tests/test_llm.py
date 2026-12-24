import json
import os
from io import BytesIO
import unittest
from urllib.error import HTTPError, URLError
from unittest.mock import patch

from services.llm import (
    LLMServiceError,
    generate_analysis,
    parse_generated_analysis,
)


class LLMClientTests(unittest.TestCase):
    def setUp(self) -> None:
        self.environment = patch.dict(
            os.environ,
            {
                "LLM_ENDPOINT_URL": "https://colab.example.test/v1/chat/completions",
                "LLM_API_KEY": "test-key-not-for-logs",
                "LLM_MODEL": "goasty/Qwen3-4B-Indian-Law",
            },
            clear=True,
        )
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def test_sends_authenticated_openai_compatible_request(self) -> None:
        provider_response = BytesIO(
            json.dumps(
                {
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": '{"issue_summary":"A consumer reports a product issue."}',
                            }
                        }
                    ]
                }
            ).encode("utf-8")
        )
        with patch("services.llm.urlopen", return_value=provider_response) as urlopen:
            response = generate_analysis("Summarize this issue.", ["retrieved record"])

        request = urlopen.call_args.args[0]
        request_body = json.loads(request.data)
        self.assertEqual(response, '{"issue_summary":"A consumer reports a product issue."}')
        self.assertEqual(
            request.full_url,
            "https://colab.example.test/v1/chat/completions",
        )
        self.assertEqual(request.get_header("Authorization"), "Bearer test-key-not-for-logs")
        self.assertEqual(request_body["model"], "goasty/Qwen3-4B-Indian-Law")
        self.assertEqual(request_body["messages"][1]["role"], "user")
        self.assertIn("retrieved record", request_body["messages"][1]["content"])
        self.assertNotIn("test-key-not-for-logs", json.dumps(request_body))
        self.assertGreater(urlopen.call_args.kwargs["timeout"], 0)

    def test_sends_gemini_openai_compatible_request_and_parses_mocked_response(
        self,
    ) -> None:
        analysis = {
            "issue_summary": "A consumer reports a defective product.",
            "legal_relevance": "The retrieved record may relate to this issue.",
            "provision_explanations": [
                {
                    "document_id": "record-35",
                    "explanation": "The retrieved record describes complaint options.",
                }
            ],
            "missing_information": ["When did the purchase occur?"],
            "recommended_next_steps": ["Keep the order and payment records."],
        }
        with patch.dict(
            os.environ,
            {
                "LLM_ENDPOINT_URL": (
                    "https://generativelanguage.googleapis.com/v1beta/openai/"
                    "chat/completions"
                ),
                "LLM_API_KEY": "mock-gemini-api-key",
                "LLM_MODEL": "gemini-3.8-flash",
            },
        ):
            provider_response = BytesIO(
                json.dumps(
                    {
                        "choices": [
                            {
                                "message": {
                                    "role": "assistant",
                                    "content": json.dumps(analysis),
                                }
                            }
                        ]
                    }
                ).encode("utf-8")
            )
            with patch(
                "services.llm.urlopen",
                return_value=provider_response,
            ) as urlopen:
                response = generate_analysis(
                    "Summarize this issue.",
                    ['{"document_id":"record-35","text":"retrieved record"}'],
                )

        request = urlopen.call_args.args[0]
        request_body = json.loads(request.data)
        validated = parse_generated_analysis(response, {"record-35"})
        self.assertEqual(
            request.full_url,
            "https://generativelanguage.googleapis.com/v1beta/openai/"
            "chat/completions",
        )
        self.assertEqual(
            request.get_header("Authorization"),
            "Bearer mock-gemini-api-key",
        )
        self.assertEqual(request_body["model"], "gemini-3.8-flash")
        self.assertEqual(
            [message["role"] for message in request_body["messages"]],
            ["system", "user"],
        )
        self.assertEqual(request_body["temperature"], 0.2)
        self.assertEqual(request_body["max_tokens"], 1200)
        self.assertEqual(validated.issue_summary, analysis["issue_summary"])
        self.assertEqual(
            validated.provision_explanations[0].document_id,
            "record-35",
        )

    def test_timeout_is_reported_as_unavailable(self) -> None:
        with patch("services.llm.urlopen", side_effect=TimeoutError()):
            with self.assertRaises(LLMServiceError) as raised:
                generate_analysis("Prompt", [])

        self.assertEqual(raised.exception.status, "unavailable")

    def test_http_error_logs_sanitized_gemini_error_details(self) -> None:
        provider_response = BytesIO(
            json.dumps(
                {
                    "error": {
                        "code": 403,
                        "status": "PERMISSION_DENIED",
                        "message": "API key test-key-not-for-logs was rejected.",
                    }
                }
            ).encode("utf-8")
        )
        http_error = HTTPError(
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            403,
            "Forbidden",
            None,
            provider_response,
        )

        with self.assertLogs("services.llm", level="WARNING") as captured:
            with patch("services.llm.urlopen", side_effect=http_error):
                with self.assertRaises(LLMServiceError) as raised:
                    generate_analysis("Prompt", [])

        self.assertEqual(raised.exception.status, "unavailable")
        self.assertIn("HTTP 403", captured.output[0])
        self.assertIn("PERMISSION_DENIED", captured.output[0])
        self.assertIn("[REDACTED]", captured.output[0])
        self.assertNotIn("test-key-not-for-logs", captured.output[0])

    def test_unreachable_endpoint_is_reported_as_unavailable(self) -> None:
        with patch(
            "services.llm.urlopen",
            side_effect=URLError("connection refused"),
        ):
            with self.assertRaises(LLMServiceError) as raised:
                generate_analysis("Prompt", [])

        self.assertEqual(raised.exception.status, "unavailable")

    def test_invalid_provider_payload_is_reported(self) -> None:
        with patch("services.llm.urlopen", return_value=BytesIO(b"{}")):
            with self.assertRaises(LLMServiceError) as raised:
                generate_analysis("Prompt", [])

        self.assertEqual(raised.exception.status, "invalid_response")

    def test_missing_endpoint_or_key_is_reported_without_request(self) -> None:
        with patch.dict(
            os.environ,
            {"LLM_ENDPOINT_URL": "", "LLM_API_KEY": ""},
        ), patch("services.llm.urlopen") as urlopen:
            with self.assertRaises(LLMServiceError) as raised:
                generate_analysis("Prompt", [])

        self.assertEqual(raised.exception.status, "not_configured")
        urlopen.assert_not_called()


class LLMResponseValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.valid_response = {
            "issue_summary": "A consumer reports receiving a defective product.",
            "legal_relevance": "The retrieved record may relate to this issue but does not prove a violation.",
            "provision_explanations": [
                {
                    "document_id": "record-35",
                    "explanation": "The retrieved provision describes how a complaint may be filed.",
                }
            ],
            "missing_information": ["When did the purchase occur?"],
            "recommended_next_steps": ["Keep the order and payment records."],
        }

    def test_parses_valid_output_and_only_accepts_retrieved_record_ids(self) -> None:
        result = parse_generated_analysis(
            json.dumps(self.valid_response),
            {"record-35"},
        )

        self.assertEqual(result.issue_summary, self.valid_response["issue_summary"])
        self.assertEqual(result.provision_explanations[0].document_id, "record-35")

    def test_incomplete_response_is_rejected(self) -> None:
        with self.assertRaises(LLMServiceError) as raised:
            parse_generated_analysis('{"issue_summary":"A complaint."}', {"record-35"})

        self.assertEqual(raised.exception.status, "invalid_response")

    def test_model_cannot_add_a_section_citation_or_url(self) -> None:
        self.valid_response["legal_relevance"] = "See section 900 for this issue."
        with self.assertRaises(LLMServiceError):
            parse_generated_analysis(json.dumps(self.valid_response), {"record-35"})

    def test_model_cannot_cite_a_record_that_was_not_retrieved(self) -> None:
        with self.assertRaises(LLMServiceError):
            parse_generated_analysis(json.dumps(self.valid_response), set())


if __name__ == "__main__":
    unittest.main()
