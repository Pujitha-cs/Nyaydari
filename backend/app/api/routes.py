import asyncio
import json
from typing import Literal

from fastapi import APIRouter, HTTPException

from app.schemas import (
    AnalyzeRequest,
    AnalysisResponse,
    DocumentInformation,
    EvidenceRequest,
    LegalProvision,
)
from services.classifier import classify_issue
from services.evidence import assess_evidence
from services.llm import (
    GeneratedAnalysis,
    LLMServiceError,
    generate_analysis,
    parse_generated_analysis,
)
from services.rag import retrieve_legal_knowledge

router = APIRouter()
LLMResponseStatus = Literal[
    "generated", "not_configured", "unavailable", "invalid_response", "not_used"
]

DOCUMENT_RECOMMENDATIONS = {
    "employment": [
        "Employment agreement or offer letter",
        "Recent payslips or wage records",
        "Work-related notices or communications",
        "Records of hours worked or attendance",
    ],
    "rental_property": [
        "Rental or lease agreement",
        "Rent and security-deposit payment records",
        "Written communications with the landlord or property manager",
        "Repair requests, notices, or property-condition records",
    ],
    "consumer": [
        "Receipt, invoice, or order confirmation",
        "Warranty or service terms",
        "Written communications with the seller or service provider",
        "Photos or records documenting the product or service issue",
    ],
}

CATEGORY_NEXT_STEPS = {
    "employment": [
        "Gather your employment agreement, wage records, and any messages about the payment or resignation.",
        "Write down the dates worked, payments received, and attempts to resolve the issue.",
        "Consider asking the employer or payroll team for a written explanation, and consult a qualified professional or official support service.",
    ],
    "rental_property": [
        "Gather the rental agreement, rent and deposit records, and move-in or move-out communications.",
        "Keep dated photographs, repair requests, notices, and written messages relevant to the tenancy.",
        "Consider asking the landlord or property manager for a written response, and consult a qualified local professional or support service.",
    ],
    "consumer": [
        "Keep the receipt or order confirmation, product or service details, and payment records.",
        "Save your written communications with the seller or service provider and note the steps already taken.",
        "Consider sending a clear written request to the provider and consulting a qualified professional or official consumer-support service.",
    ],
}

LLM_STATUS_MESSAGES = {
    "not_configured": (
        "The AI service is not configured. Retrieved legal sources and general guidance are shown "
        "without an AI-generated explanation."
    ),
    "unavailable": (
        "The AI service could not complete the request. Retrieved legal sources and "
        "general guidance are shown without an AI-generated explanation."
    ),
    "invalid_response": (
        "The AI service returned an incomplete or unsupported response. Retrieved legal "
        "sources and general guidance are shown without that response."
    ),
}


def _document_information(payload: AnalyzeRequest) -> list[DocumentInformation]:
    return [
        DocumentInformation(
            name=document.name,
            documentType=document.documentType,
            extractionStatus=document.extractionStatus,
            verificationStatus=document.verificationStatus,
            textLength=document.textLength,
            warning=document.warning,
        )
        for document in payload.documents
    ]


def _legal_provisions(
    records: list[dict[str, object]],
    generated: GeneratedAnalysis | None,
) -> list[LegalProvision]:
    explanations = (
        {
            item.document_id: item.explanation
            for item in generated.provision_explanations
        }
        if generated
        else {}
    )
    return [
        LegalProvision(
            documentId=str(record["document_id"]),
            title=str(record["title"]),
            citation=str(record["citation"]),
            section=str(record["section"]),
            sourceUrl=str(record["source_url"]),
            jurisdiction=str(record["jurisdiction"]),
            text=str(record["text"]),
            explanation=explanations.get(str(record["document_id"]), ""),
        )
        for record in records
    ]


def _limitations(
    payload: AnalyzeRequest, has_retrieved_records: bool
) -> list[str]:
    limitations = [
        "This is general information, not legal advice or a verified legal assessment.",
        "No likelihood of success, case duration, or legal cost is predicted.",
    ]
    if not has_retrieved_records:
        limitations.append(
            "No verified legal provisions were retrieved, so provision-specific analysis "
            "is unavailable."
        )
    if payload.documents:
        limitations.append(
            "Uploaded-document text is user-provided and may contain extraction or OCR "
            "errors; authenticity and legal validity are not verified."
        )
    return limitations


def _llm_prompt(payload: AnalyzeRequest, category: str) -> str:
    prompt_content = {
        "task": (
            "Summarize the issue, explain the limited relevance of retrieved provisions, "
            "identify useful missing information, and give ordered, general next steps."
        ),
        "issue": payload.issue,
        "predicted_category": category,
        "jurisdiction": payload.jurisdiction,
        "documents": [
            document.model_dump() for document in payload.documents
        ],
    }
    return json.dumps(prompt_content, ensure_ascii=False)


@router.post("/analyze", response_model=AnalysisResponse, tags=["analysis"])
async def analyze_issue(payload: AnalyzeRequest) -> AnalysisResponse:
    try:
        classification = classify_issue(payload.issue)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail=(
                "The complaint classifier model is unavailable. "
                "Train it with `python scripts/train_classifier.py`."
            ),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="The complaint classifier could not complete the analysis.",
        ) from exc

    category = classification.category
    if category not in DOCUMENT_RECOMMENDATIONS:
        explanation = (
            "The classifier marked this result as uncertain. No category-specific "
            "documents or next steps are provided. Add more details and try again."
        )
        return AnalysisResponse(
            success=True,
            originalIssue=payload.issue,
            jurisdiction=payload.jurisdiction,
            category=None,
            confidence=classification.confidence,
            identifiedIssue=(
                "The complaint could not be categorized reliably. Please provide more "
                "details about what happened, who was involved, and the relevant documents."
            ),
            explanation=explanation,
            caseSummary=explanation,
            legalRelevance=(
                "No verified legal provisions were retrieved because the issue category "
                "is uncertain."
            ),
            documentInformation=_document_information(payload),
            missingInformation=[
                "Add details about what happened, who was involved, and relevant dates."
            ],
            limitations=_limitations(payload, has_retrieved_records=False),
            llmStatus="not_used",
            llmMessage=(
                "The AI service was not called because the issue category could not be identified "
                "reliably."
            ),
            disclaimer=(
                "NyayaDari provides preliminary legal information, not professional legal "
                "advice. Consult a qualified legal professional about your situation."
            ),
        )

    records = retrieve_legal_knowledge(payload.issue, category=category)
    generated: GeneratedAnalysis | None = None
    llm_status: LLMResponseStatus = "not_used"
    llm_message = (
        "No verified legal provisions were retrieved, so the AI service was not asked to provide "
        "a provision-specific explanation."
    )

    if records:
        context = [
            json.dumps(record, ensure_ascii=False)
            for record in records
        ]
        try:
            response_text = await asyncio.to_thread(
                generate_analysis,
                _llm_prompt(payload, category),
                context,
            )
            generated = parse_generated_analysis(
                response_text,
                {str(record["document_id"]) for record in records},
            )
            llm_status = "generated"
            llm_message = (
                "AI-generated explanations are shown separately from the retrieved "
                "source records. Citations and URLs come from the retrieved records."
            )
        except LLMServiceError as error:
            llm_status = error.status
            llm_message = LLM_STATUS_MESSAGES[error.status]

    case_summary = (
        generated.issue_summary
        if generated
        else (
            f"AI-generated summary unavailable. The classifier grouped this complaint "
            f"under {category.replace('_', ' ')}."
        )
    )
    legal_relevance = (
        generated.legal_relevance
        if generated
        else (
            "AI-generated legal relevance explanation unavailable. Review the retrieved "
            "source text below; it does not establish that a violation occurred."
            if records
            else (
                "No verified legal provisions were retrieved for this issue, so a "
                "provision-specific explanation is unavailable."
            )
        )
    )

    return AnalysisResponse(
        success=True,
        originalIssue=payload.issue,
        jurisdiction=payload.jurisdiction,
        category=category,
        confidence=classification.confidence,
        identifiedIssue=f"Predicted complaint category: {category}.",
        caseSummary=case_summary,
        legalRelevance=legal_relevance,
        legalProvisions=_legal_provisions(records, generated),
        documentInformation=_document_information(payload),
        missingInformation=(
            generated.missing_information
            if generated
            else ["An AI-assisted review of missing information is unavailable."]
        ),
        requiredDocuments=DOCUMENT_RECOMMENDATIONS[category],
        nextSteps=(
            generated.recommended_next_steps
            if generated
            else CATEGORY_NEXT_STEPS[category]
        ),
        explanation=(
            "A machine-learning classifier predicted this category. Retrieved legal "
            "records are provided as source material, and any AI explanation is "
            "preliminary. Suggested documents are general examples, not mandatory "
            "requirements."
        ),
        limitations=_limitations(payload, has_retrieved_records=bool(records)),
        llmStatus=llm_status,
        llmMessage=llm_message,
        disclaimer=(
            "NyayaDari provides general legal information, not legal advice or a verified "
            "legal assessment. Consult a qualified legal professional about your situation."
        ),
    )


@router.post("/assess-evidence", tags=["evidence"])
def assess_uploaded_evidence(payload: EvidenceRequest) -> dict:
    return assess_evidence(
        payload.complaint,
        payload.requiredDocuments,
        [document.model_dump() for document in payload.documents],
    )
