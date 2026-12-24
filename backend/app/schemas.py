from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class DocumentContext(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=255)
    documentType: str | None = Field(default=None, max_length=200)
    extractionStatus: Literal["success", "partial", "failed"]
    verificationStatus: Literal[
        "matched", "needs_review", "mismatch", "unreadable"
    ] | None = None
    textPreview: str = Field(default="", max_length=1200)
    textLength: int = Field(default=0, ge=0)
    warning: str | None = Field(default=None, max_length=1000)


class DocumentInformation(BaseModel):
    name: str
    documentType: str | None = None
    extractionStatus: Literal["success", "partial", "failed"]
    verificationStatus: Literal[
        "matched", "needs_review", "mismatch", "unreadable"
    ] | None = None
    textLength: int = Field(default=0, ge=0)
    warning: str | None = None


class LegalProvision(BaseModel):
    documentId: str
    title: str
    citation: str
    section: str
    sourceUrl: str
    jurisdiction: str
    text: str
    explanation: str = ""


class AnalyzeRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    issue: str = Field(min_length=1, max_length=5000)
    jurisdiction: str | None = Field(default=None, max_length=200)
    documents: list[DocumentContext] = Field(default_factory=list, max_length=10)

    @field_validator("jurisdiction", mode="before")
    @classmethod
    def empty_jurisdiction_is_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value


class EvidenceDocument(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    documentType: str = Field(min_length=1, max_length=200)
    extractionStatus: Literal["success", "partial", "failed"]
    verificationStatus: Literal["matched", "needs_review", "mismatch", "unreadable"]
    text: str = Field(default="", max_length=100_000)


class EvidenceRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    complaint: str = Field(min_length=1, max_length=5000)
    requiredDocuments: list[str] = Field(max_length=10)
    documents: list[EvidenceDocument] = Field(default_factory=list, max_length=10)


class AnalysisResponse(BaseModel):
    success: bool
    demo: Literal[True] = True
    originalIssue: str | None = None
    jurisdiction: str | None = None
    category: str | None = None
    confidence: float | None = None
    identifiedIssue: str | None = None
    explanation: str = ""
    caseSummary: str = ""
    legalRelevance: str = ""
    legalProvisions: list[LegalProvision] = Field(default_factory=list)
    documentInformation: list[DocumentInformation] = Field(default_factory=list)
    missingInformation: list[str] = Field(default_factory=list)
    requiredDocuments: list[str] = Field(default_factory=list)
    nextSteps: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    llmStatus: Literal[
        "generated", "not_configured", "unavailable", "invalid_response", "not_used"
    ] = "not_used"
    llmMessage: str | None = None
    disclaimer: str = (
        "NyayaDari provides general legal information, not legal advice or a verified "
        "legal assessment."
    )
    error: str | None = None


class HealthResponse(BaseModel):
    status: Literal["ok"]
