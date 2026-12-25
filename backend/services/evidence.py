"""Deterministic, explainable evidence relevance, strength and readiness scoring."""

import re

from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS, TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

TOPICS = {
    "deposit": r"deposit|refund of advance|advance for",
    "product": r"(mobile |smart)?phones?|mobiles?|laptops?|television|fridge|refrigerator|washing machine|appliances?|product",
    "rent": r"rent(al|ed)?|lease|tenan(t|cy)|landlord",
    "repair": r"repairs?|leak\w*|damage[ds]?|mou?ld|maintenance|seepage",
    "eviction": r"evict\w*|vacat\w*",
    "wages": r"salar(y|ies)|wages?|pay ?slips?|payroll|unpaid dues",
    "job_exit": r"resign\w*|terminat\w*|dismiss\w*|relieving|notice period",
    "work_hours": r"overtime|working hours|hours worked|attendance|timesheet",
    "defect": r"defect\w*|faulty|broken|damaged|not working|stopped working",
    "refund": r"refund\w*|replace(ment|d)?|returns?",
    "delivery": r"deliver\w*|order(ed)?|shipment",
    "warranty": r"warranty|guarantee",
}
DATE = re.compile(
    r"\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|"
    r"(\d{1,2}\s+)?(jan|feb|mar|apr|may|june?|july?|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2},?\s+)?\d{4})\b",
    re.I,
)
MONEY = re.compile(r"(?:₹|\brs\.?|\binr)\s*(\d[\d,]*)|\b(\d{1,3}(?:,\d{2,3})+|\d{4,})\b", re.I)
PARTIES = re.compile(
    r"\b(landlord|tenant|lessor|lessee|employer|employee|seller|buyer|customer|company|signature|signed)\b",
    re.I,
)


def _topics(text: str) -> set[str]:
    return {name for name, pattern in TOPICS.items() if re.search(rf"\b(?:{pattern})\b", text, re.I)}


def _amounts(text: str) -> set[int]:
    found = set()
    for match in MONEY.finditer(DATE.sub(" ", text)):
        value = int((match[1] or match[2]).replace(",", ""))
        is_year = match[1] is None and 1900 <= value <= 2100
        if value >= 100 and not is_year:
            found.add(value)
    return found


def _similarity(complaint: str, text: str) -> float:
    words = text.split()
    chunks = [" ".join(words[i : i + 120]) for i in range(0, len(words), 100)]
    vectorizer = TfidfVectorizer(stop_words=list(ENGLISH_STOP_WORDS), sublinear_tf=True)
    try:
        matrix = vectorizer.fit_transform([complaint, *chunks])
    except ValueError:
        return 0.0
    return float(cosine_similarity(matrix[0], matrix[1:]).max())


def assess_document(complaint: str, document: dict) -> dict:
    text = document["text"].strip()
    result = {"name": document["name"], "documentType": document["documentType"]}
    if len(text) < 40:
        return result | {
            "relevance": "cannot_assess",
            "relevanceScore": 0,
            "strength": 0,
            "reasons": ["Too little readable text. Upload a clearer scan."],
        }

    wanted, shared_topics = _topics(complaint), _topics(complaint) & _topics(text)
    wanted_amounts = _amounts(complaint)
    shared_amounts = wanted_amounts & _amounts(text)

    parts = [(30, min(1.0, _similarity(complaint, text) / 0.25))]
    if wanted:
        parts.append((45, len(shared_topics) / len(wanted)))
    if wanted_amounts:
        parts.append((25, len(shared_amounts) / len(wanted_amounts)))
    score = round(100 * sum(w * v for w, v in parts) / sum(w for w, _ in parts))

    linked = bool(shared_topics or shared_amounts)
    relevance = (
        "relevant" if linked and score >= 55
        else "partially_relevant" if linked and score >= 25
        else "not_relevant"
    )

    reasons = []
    if shared_topics:
        reasons.append("Same subject as your complaint: " + ", ".join(sorted(shared_topics)).replace("_", " ") + ".")
    else:
        reasons.append("No subject in common with your complaint was found.")
    if shared_amounts:
        reasons.append("Amount matches your complaint: " + ", ".join(map(str, sorted(shared_amounts))) + ".")
    elif wanted_amounts:
        reasons.append("The amount in your complaint does not appear in this document.")

    status = document["verificationStatus"]
    strength = 0.4 * score + {"matched": 30, "needs_review": 12}.get(status, 0)
    for label, present in (
        ("a date", DATE.search(text)),
        ("an amount", _amounts(text)),
        ("party or signature wording", PARTIES.search(text)),
    ):
        if present:
            strength += 10
        else:
            reasons.append(f"Missing {label}.")
    if document["extractionStatus"] != "success":
        strength -= 10
        reasons.append("Text extraction was incomplete.")
    if relevance == "not_relevant":
        strength = min(strength, 15)

    return result | {
        "relevance": relevance,
        "relevanceScore": score,
        "strength": max(0, min(100, round(strength))),
        "reasons": reasons,
    }


def assess_evidence(complaint: str, required: list[str], documents: list[dict]) -> dict:
    assessed = [(assess_document(complaint, item), item) for item in documents]
    coverage = []
    for document_type in dict.fromkeys(required):
        usable = [
            result["strength"]
            for result, item in assessed
            if item["documentType"] == document_type
            and item["verificationStatus"] not in ("mismatch", "unreadable")
            and result["relevance"] in ("relevant", "partially_relevant")
        ]
        coverage.append({"documentType": document_type, "strength": max(usable, default=0)})
    readiness = round(sum(c["strength"] for c in coverage) / len(coverage)) if coverage else None
    return {
        "readiness": readiness,
        "coverage": coverage,
        "documents": [result for result, _ in assessed],
    }
