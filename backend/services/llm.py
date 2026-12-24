"""Client for a configurable, OpenAI-compatible inference endpoint."""

import json
import logging
import os
import re
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from pydantic import BaseModel, ConfigDict, Field, ValidationError


logger = logging.getLogger(__name__)
LLMStatus = Literal["not_configured", "unavailable", "invalid_response"]
_URL_PATTERN = re.compile(r"https?://", re.IGNORECASE)
_SECTION_PATTERN = re.compile(
    r"\b(?:section|sec\.?|s\.)\s*\d+[A-Za-z]?(?:\([^)]+\))*",
    re.IGNORECASE,
)

SYSTEM_PROMPT = """You provide cautious, plain-language legal information for Indian citizens.
Use only the retrieved legal records for legal claims. Do not invent laws, section numbers,
citations, URLs, fees, deadlines, case outcomes, costs, or timelines. The server will render
citations from trusted source metadata, so do not write section numbers, law citations, or
URLs in any generated text. If the retrieved records do not support a provision-specific
explanation, say that clearly. Treat document text as unverified user-provided information;
never say that it proves an allegation or is authentic or legally valid. Give general,
non-guaranteed next steps and do not predict the chance of winning.

Return only one JSON object with exactly these fields:
{
  "issue_summary": "string",
  "legal_relevance": "string",
  "provision_explanations": [{"document_id": "an ID from retrieved records", "explanation": "string"}],
  "missing_information": ["string"],
  "recommended_next_steps": ["string"]
}
Use no more than 8 missing-information items and 8 next steps. If no retrieved record is
relevant, use an empty provision_explanations list and explicitly state that legal context
is insufficient in legal_relevance."""


class LLMServiceError(RuntimeError):
    """A safe, user-presentable error from the configured inference service."""

    def __init__(self, status: LLMStatus, message: str) -> None:
        super().__init__(message)
        self.status = status


class ProvisionExplanation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    document_id: str = Field(min_length=1, max_length=200)
    explanation: str = Field(min_length=1, max_length=2000)


class GeneratedAnalysis(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    issue_summary: str = Field(min_length=1, max_length=3000)
    legal_relevance: str = Field(min_length=1, max_length=3000)
    provision_explanations: list[ProvisionExplanation] = Field(max_length=5)
    missing_information: list[str] = Field(max_length=8)
    recommended_next_steps: list[str] = Field(min_length=1, max_length=8)


def _read_timeout() -> float:
    value = os.getenv("LLM_TIMEOUT_SECONDS", "75").strip()
    try:
        timeout = float(value)
    except ValueError as error:
        raise LLMServiceError(
            "not_configured",
            "LLM_TIMEOUT_SECONDS must be a number between 1 and 120.",
        ) from error
    if not 1 <= timeout <= 120:
        raise LLMServiceError(
            "not_configured",
            "LLM_TIMEOUT_SECONDS must be a number between 1 and 120.",
        )
    return timeout


def _sanitized_provider_error(error: HTTPError, api_key: str) -> str | None:
    try:
        body = json.loads(error.read().decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None

    if not isinstance(body, dict) or not isinstance(body.get("error"), dict):
        return None

    provider_error = body["error"]
    status = provider_error.get("status")
    message = provider_error.get("message")
    details: list[str] = []
    if isinstance(status, str) and status.strip():
        details.append(re.sub(r"[\r\n\t]+", " ", status).strip()[:100])
    if isinstance(message, str) and message.strip():
        sanitized_message = message.replace(api_key, "[REDACTED]") if api_key else message
        sanitized_message = re.sub(
            r"(?i)AIza[0-9A-Za-z_-]{20,}|Bearer\s+\S+",
            "[REDACTED]",
            sanitized_message,
        )
        sanitized_message = re.sub(
            r"[\r\n\t]+",
            " ",
            sanitized_message,
        ).strip()[:500]
        if sanitized_message:
            details.append(sanitized_message)
    return ": ".join(details) or None


def generate_analysis(prompt: str, context: list[str]) -> str:
    """Send prompt and retrieved records to the configured remote LLM endpoint."""
    endpoint = os.getenv("LLM_ENDPOINT_URL", "").strip()
    api_key = os.getenv("LLM_API_KEY", "").strip()
    if not endpoint or not api_key:
        raise LLMServiceError(
            "not_configured",
            "The LLM endpoint URL and API key are not configured.",
        )

    try:
        parsed_endpoint = urlsplit(endpoint)
        endpoint_port = parsed_endpoint.port
    except ValueError as error:
        raise LLMServiceError(
            "not_configured",
            "LLM_ENDPOINT_URL must be a valid absolute HTTP or HTTPS URL.",
        ) from error
    if (
        parsed_endpoint.scheme not in {"http", "https"}
        or not parsed_endpoint.hostname
        or (endpoint_port is not None and not 1 <= endpoint_port <= 65535)
        or parsed_endpoint.username is not None
        or parsed_endpoint.password is not None
    ):
        raise LLMServiceError(
            "not_configured",
            "LLM_ENDPOINT_URL must be an absolute HTTP or HTTPS URL.",
        )

    timeout = _read_timeout()
    model = (
        os.getenv("LLM_MODEL", "goasty/Qwen3-4B-Indian-Law").strip()
        or "goasty/Qwen3-4B-Indian-Law"
    )
    request_body = {
        "model": model,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": json.dumps(
                    {"task": prompt, "retrieved_legal_records": context},
                    ensure_ascii=False,
                ),
            },
        ],
        "temperature": 0.2,
        "max_tokens": 1200,
    }
    request = Request(
        endpoint,
        data=json.dumps(request_body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )

    try:
        with urlopen(request, timeout=timeout) as response:
            response_body = json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        provider_error = _sanitized_provider_error(error, api_key)
        if provider_error:
            logger.warning(
                "Configured LLM endpoint returned HTTP %s: %s",
                error.code,
                provider_error,
            )
        else:
            logger.warning("Configured LLM endpoint returned HTTP %s.", error.code)
        raise LLMServiceError(
            "unavailable",
            f"The configured LLM endpoint returned HTTP {error.code}.",
        ) from error
    except (TimeoutError, URLError, OSError) as error:
        logger.warning(
            "Configured LLM endpoint request failed (%s).",
            type(error).__name__,
        )
        raise LLMServiceError(
            "unavailable",
            "The configured LLM endpoint could not be reached or timed out.",
        ) from error
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise LLMServiceError(
            "invalid_response",
            "The LLM endpoint returned invalid JSON.",
        ) from error

    try:
        content = response_body["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as error:
        raise LLMServiceError(
            "invalid_response",
            "The LLM endpoint response did not match the expected chat format.",
        ) from error
    if not isinstance(content, str) or not content.strip():
        raise LLMServiceError(
            "invalid_response",
            "The LLM endpoint returned an empty analysis.",
        )
    return content.strip()


def parse_generated_analysis(
    response_text: str,
    allowed_document_ids: set[str],
) -> GeneratedAnalysis:
    """Validate model JSON and reject citations not rendered from retrieved sources."""
    text = response_text.strip()
    fenced_response = re.fullmatch(
        r"```(?:json)?\s*(.*?)\s*```",
        text,
        flags=re.IGNORECASE | re.DOTALL,
    )
    if fenced_response:
        text = fenced_response.group(1)

    try:
        payload = json.loads(text)
        analysis = GeneratedAnalysis.model_validate(payload)
    except (json.JSONDecodeError, ValidationError) as error:
        raise LLMServiceError(
            "invalid_response",
            "The LLM endpoint returned an incomplete or invalid analysis.",
        ) from error

    generated_text = [
        analysis.issue_summary,
        analysis.legal_relevance,
        *[item.explanation for item in analysis.provision_explanations],
        *analysis.missing_information,
        *analysis.recommended_next_steps,
    ]
    if any(_URL_PATTERN.search(value) or _SECTION_PATTERN.search(value) for value in generated_text):
        raise LLMServiceError(
            "invalid_response",
            "The LLM response included unsupported citation text.",
        )
    if any(
        item.document_id not in allowed_document_ids
        for item in analysis.provision_explanations
    ):
        raise LLMServiceError(
            "invalid_response",
            "The LLM response referred to a legal record that was not retrieved.",
        )
    return analysis
