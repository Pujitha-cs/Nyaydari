import math
from typing import Any

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from services.legal_knowledge import CATEGORIES, load_legal_knowledge


RETRIEVAL_FIELDS = (
    "document_id",
    "title",
    "citation",
    "section",
    "source_url",
    "jurisdiction",
    "categories",
    "text",
)
_TEXT_FIELDS = tuple(field for field in RETRIEVAL_FIELDS if field != "categories")
_CATEGORY_MAP = {
    "consumer": "consumer",
    "employment": "employment",
    "rental_property": "property",
}


def _retrieval_record(record: object, index: int) -> dict[str, Any]:
    if not isinstance(record, dict):
        raise ValueError(f"Legal knowledge record {index} must be an object.")

    missing_fields = [field for field in RETRIEVAL_FIELDS if field not in record]
    if missing_fields:
        raise ValueError(
            f"Legal knowledge record {index} is missing retrieval fields: "
            + ", ".join(missing_fields)
        )

    for field in _TEXT_FIELDS:
        value = record[field]
        if not isinstance(value, str) or not value.strip():
            raise ValueError(
                f"Legal knowledge record {index}.{field} must be a non-empty string."
            )

    categories = record["categories"]
    if (
        not isinstance(categories, list)
        or not categories
        or any(
            not isinstance(category, str) or category not in CATEGORIES
            for category in categories
        )
    ):
        raise ValueError(
            f"Legal knowledge record {index}.categories must contain supported categories."
        )

    return {
        field: list(categories) if field == "categories" else record[field]
        for field in RETRIEVAL_FIELDS
    }


def retrieve_legal_knowledge(
    query: str,
    category: str | None = None,
    limit: int = 5,
    min_similarity: float = 0.12,
) -> list[dict[str, Any]]:
    """Return relevant validated records with their citation metadata."""
    if not isinstance(query, str):
        raise TypeError("query must be a string.")
    if not isinstance(limit, int) or isinstance(limit, bool):
        raise TypeError("limit must be an integer.")
    if not isinstance(min_similarity, (int, float)) or isinstance(
        min_similarity, bool
    ):
        raise TypeError("min_similarity must be a number.")
    if not math.isfinite(min_similarity) or not 0 <= min_similarity <= 1:
        raise ValueError("min_similarity must be between 0.0 and 1.0.")
    if limit <= 0 or not query.strip():
        return []

    if category is not None:
        if not isinstance(category, str) or category not in _CATEGORY_MAP:
            raise ValueError(
                "category must be one of: consumer, employment, rental_property."
            )
        knowledge_category = _CATEGORY_MAP[category]
    else:
        knowledge_category = None

    records = load_legal_knowledge()
    if not isinstance(records, list):
        raise ValueError("The legal knowledge loader must return a list of records.")

    candidates: list[dict[str, Any]] = []
    seen_chunks: set[tuple[Any, ...]] = set()

    for index, record in enumerate(records):
        chunk = _retrieval_record(record, index)
        if (
            knowledge_category is not None
            and knowledge_category not in chunk["categories"]
        ):
            continue

        identity = tuple(
            tuple(chunk[field]) if field == "categories" else chunk[field]
            for field in RETRIEVAL_FIELDS
        )
        if identity in seen_chunks:
            continue
        seen_chunks.add(identity)
        candidates.append(chunk)

    if not candidates:
        return []

    vectorizer = TfidfVectorizer()
    documents = [chunk["text"] for chunk in candidates]
    try:
        document_vectors = vectorizer.fit_transform(documents)
    except ValueError as error:
        if "empty vocabulary" in str(error).lower():
            return []
        raise

    query_vector = vectorizer.transform([query])
    if query_vector.nnz == 0:
        return []

    similarities = cosine_similarity(query_vector, document_vectors).ravel()
    ranked_indices = sorted(
        range(len(candidates)),
        key=lambda index: (-float(similarities[index]), index),
    )
    return [
        candidates[index]
        for index in ranked_indices
        if similarities[index] > 0 and similarities[index] >= min_similarity
    ][:limit]


def retrieve_context(query: str, limit: int = 5) -> list[str]:
    """Compatibility wrapper returning text-only context for existing callers."""
    return [
        chunk["text"]
        for chunk in retrieve_legal_knowledge(query=query, limit=limit)
    ]