import unittest

from app.api.routes import assess_uploaded_evidence
from app.schemas import EvidenceRequest
from services.evidence import assess_evidence

COMPLAINT = "My landlord has not returned my security deposit of Rs 50,000 after I vacated the flat."
TYPE = "Rental or lease agreement"


def document(text, status="matched"):
    return {"name": "a.pdf", "documentType": TYPE, "extractionStatus": "success",
            "verificationStatus": status, "text": text}


GOOD = document("Rental agreement dated 01/04/2025 between landlord Ravi and tenant Sita. "
                "Security deposit of Rs. 50,000 is refundable when the tenant vacates. Signed.")
BAD = document("Hospital medical report dated 02/05/2025. Patient diagnosed with viral fever. "
               "Doctor prescribed rest and medicines for five days.")


class EvidenceTests(unittest.TestCase):
    def test_related_document_is_strong(self):
        result = assess_evidence(COMPLAINT, [TYPE], [GOOD])
        self.assertEqual(result["documents"][0]["relevance"], "relevant")
        self.assertGreaterEqual(result["readiness"], 70)

    def test_unrelated_document_adds_nothing(self):
        result = assess_evidence(COMPLAINT, [TYPE], [BAD])
        self.assertEqual(result["documents"][0]["relevance"], "not_relevant")
        self.assertEqual(result["readiness"], 0)

    def test_missing_types_lower_readiness(self):
        one = assess_evidence(COMPLAINT, [TYPE], [GOOD])["readiness"]
        two = assess_evidence(COMPLAINT, [TYPE, "Other"], [GOOD])["readiness"]
        self.assertLess(two, one)

    def test_short_text_and_mismatch_do_not_count(self):
        short = assess_evidence(COMPLAINT, [TYPE], [document("rent")])
        self.assertEqual(short["documents"][0]["relevance"], "cannot_assess")
        wrong = assess_evidence(COMPLAINT, [TYPE], [document(GOOD["text"], "mismatch")])
        self.assertEqual(wrong["readiness"], 0)

    def test_product_invoice_matches_phone_complaint(self):
        complaint = "The mobile phone I bought stopped working and the seller refuses to refund me."
        invoice = document("Tax invoice dated 05/06/2025. Seller ABC Mobiles. Customer Sita. "
                           "Samsung smartphone, total Rs 18,999. One year warranty.")
        result = assess_evidence(complaint, [TYPE], [invoice])["documents"][0]
        self.assertNotEqual(result["relevance"], "not_relevant")

    def test_route_handler(self):
        payload = EvidenceRequest(complaint=COMPLAINT, requiredDocuments=[TYPE], documents=[GOOD])
        self.assertGreater(assess_uploaded_evidence(payload)["readiness"], 0)
