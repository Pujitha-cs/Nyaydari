"""Validation and loading for curated legal source records."""

from datetime import date
import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit


LEGAL_KNOWLEDGE_PATH = (
    Path(__file__).resolve().parents[1] / "data" / "legal_knowledge.json"
)
CATEGORIES = frozenset(
    {
        "property",
        "family_domestic_violence",
        "consumer",
        "cybercrime",
        "employment",
    }
)
REQUIRED_FIELDS = frozenset(
    {
        "document_id",
        "title",
        "document_type",
        "issuing_authority",
        "source_url",
        "jurisdiction",
        "categories",
        "citation",
        "section",
        "effective_from",
        "effective_to",
        "language",
        "text",
        "retrieved_at",
        "version",
    }
)
DATE_FIELDS = ("effective_from", "effective_to", "retrieved_at")
ISO_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _is_valid_date(value: object) -> bool:
    if not isinstance(value, str) or not ISO_DATE_PATTERN.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def _is_valid_source_url(value: object) -> bool:
    if (
        not isinstance(value, str)
        or not value
        or value != value.strip()
        or any(character.isspace() for character in value)
    ):
        return False
    try:
        parsed = urlsplit(value)
        port = parsed.port
        return (
            parsed.scheme in {"http", "https"}
            and bool(parsed.hostname)
            and parsed.username is None
            and parsed.password is None
            and (port is None or 1 <= port <= 65535)
        )
    except ValueError:
        return False


def validate_legal_knowledge(records: object) -> list[dict[str, Any]]:
    """Validate source records and return them, raising ValueError on invalid data."""
    if not isinstance(records, list):
        raise ValueError("Legal knowledge must be a JSON array.")

    errors: list[str] = []
    seen_document_ids: set[str] = set()

    for index, record in enumerate(records):
        prefix = f"Record {index}"
        if not isinstance(record, dict):
            errors.append(f"{prefix} must be a JSON object.")
            continue

        missing_fields = REQUIRED_FIELDS - set(record)
        extra_fields = set(record) - REQUIRED_FIELDS
        for field in sorted(missing_fields):
            errors.append(f"{prefix} is missing required field '{field}'.")
        for field in sorted(extra_fields):
            errors.append(f"{prefix} has unsupported field '{field}'.")

        for field in REQUIRED_FIELDS - set(DATE_FIELDS) - {"categories"}:
            value = record.get(field)
            if not isinstance(value, str) or not value.strip():
                errors.append(f"{prefix}.{field} must be a non-empty string.")

        document_id = record.get("document_id")
        if isinstance(document_id, str) and document_id.strip():
            if document_id in seen_document_ids:
                errors.append(f"{prefix}.document_id '{document_id}' is not unique.")
            seen_document_ids.add(document_id)

        categories = record.get("categories")
        if (
            not isinstance(categories, list)
            or not categories
            or any(
                not isinstance(category, str) or category not in CATEGORIES
                for category in categories
            )
        ):
            errors.append(
                f"{prefix}.categories must be a non-empty list of supported categories."
            )
        elif len(categories) != len(set(categories)):
            errors.append(f"{prefix}.categories must not contain duplicates.")

        if not _is_valid_source_url(record.get("source_url")):
            errors.append(
                f"{prefix}.source_url must be an absolute HTTP or HTTPS URL."
            )

        for field in DATE_FIELDS:
            value = record.get(field)
            if field.startswith("effective_") and value is None:
                continue
            if not _is_valid_date(value):
                errors.append(
                    f"{prefix}.{field} must be an ISO date (YYYY-MM-DD)"
                    + (" or null." if field.startswith("effective_") else ".")
                )

        text = record.get("text")
        if not isinstance(text, str) or not text.strip():
            errors.append(f"{prefix}.text must contain non-empty source text.")

        effective_from = record.get("effective_from")
        effective_to = record.get("effective_to")
        if (
            _is_valid_date(effective_from)
            and _is_valid_date(effective_to)
            and effective_to < effective_from
        ):
            errors.append(
                f"{prefix}.effective_to must not be earlier than effective_from."
            )

    if errors:
        raise ValueError("Invalid legal knowledge dataset:\n - " + "\n - ".join(errors))
    return records


def load_legal_knowledge(
    path: Path = LEGAL_KNOWLEDGE_PATH,
) -> list[dict[str, Any]]:
    """Load and validate the curated legal source dataset."""
    try:
        records = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError(f"Could not load legal knowledge from {path}: {error}") from error
    return validate_legal_knowledge(records)
