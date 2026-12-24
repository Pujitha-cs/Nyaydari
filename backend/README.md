# NyayaDari backend

## Install and run (Windows PowerShell)

From the project root:

```powershell
cd backend
py -3.10 -m venv venv
.\venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
python -m uvicorn main:app --reload
```

The API is available at `http://127.0.0.1:8000`. Interactive API documentation is at
`http://127.0.0.1:8000/docs`.

`GET /health` returns the service status. `POST /analyze` accepts JSON with a required
`issue` string (up to 5,000 characters) and an optional `jurisdiction` string (up to 200
characters). It uses the saved complaint classifier to return a preliminary category,
general suggested documents, and category-specific procedural next steps. An uncertain
prediction returns no category-specific checklist or next steps and asks for more detail.

`FRONTEND_ORIGINS` in `.env` is a comma-separated list of allowed browser origins. The
example enables the common local Next.js addresses.

## Qwen-assisted analysis

`POST /analyze` classifies the issue, retrieves matching curated records from
`data/legal_knowledge.json`, and sends the issue, retrieved records, and at most ten
document text previews (up to 1,200 characters each) to the configured inference endpoint.
Only retrieved record metadata is used for legal citations and source links. If the endpoint
is missing, unavailable, times out, or returns invalid output, the API still returns the
classification, retrieved source records, and general next steps with an explicit fallback
status.

Set these variables in `backend/.env`; keep the API key out of frontend environment files:

```text
LLM_ENDPOINT_URL=https://<your-reachable-colab-host>/v1/chat/completions
LLM_API_KEY=<same-private-key-configured-in-colab>
LLM_MODEL=goasty/Qwen3-4B-Indian-Law
LLM_TIMEOUT_SECONDS=75
```

The endpoint contract is an authenticated, non-streaming OpenAI-compatible chat-completion
request: a JSON body containing `model`, `messages`, `temperature`, and `max_tokens`, with
`Authorization: Bearer <LLM_API_KEY>`. It must return
`{"choices":[{"message":{"content":"<model response text>"}}]}`. The model response text
must be the JSON object described in `services/llm.py`; its document IDs must come from the
retrieved records. The API rejects incomplete output, unrecognized record IDs, and
section citations or URLs emitted by the model.

If the model is already loaded in a Colab notebook as `model` and `tokenizer`, this minimal
cell serves that model on port 8000. Set `NYAYDARI_LLM_API_KEY` through Colab's secret
management before running it. Expose port 8000 using the tunnel of your choice, then set
`LLM_ENDPOINT_URL` to the actual tunnel URL followed by `/v1/chat/completions`; no public
tunnel URL is provided by this project.

```python
import hmac
import os
import threading

import torch
import uvicorn
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

expected_key = os.environ.get("NYAYDARI_LLM_API_KEY")
if not expected_key:
    raise RuntimeError("Set NYAYDARI_LLM_API_KEY using Colab secret management.")

app = FastAPI()


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    model: str
    messages: list[ChatMessage]
    temperature: float = 0.2
    max_tokens: int = 1200


@app.post("/v1/chat/completions")
def chat_completion(
    request: ChatRequest,
    authorization: str | None = Header(default=None),
):
    supplied_key = (authorization or "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(supplied_key, expected_key):
        raise HTTPException(status_code=401, detail="Invalid API key.")

    messages = [message.dict() for message in request.messages]
    input_ids = tokenizer.apply_chat_template(
        messages,
        tokenize=True,
        add_generation_prompt=True,
        enable_thinking=False,
        return_tensors="pt",
    ).to(model.device)
    with torch.inference_mode():
        output = model.generate(
            input_ids,
            max_new_tokens=min(max(request.max_tokens, 1), 1200),
            do_sample=False,
        )
    content = tokenizer.decode(
        output[0, input_ids.shape[-1]:],
        skip_special_tokens=True,
    )
    return {"choices": [{"message": {"role": "assistant", "content": content}}]}


threading.Thread(
    target=lambda: uvicorn.run(app, host="0.0.0.0", port=8000, log_level="warning"),
    daemon=True,
).start()
```

The Colab process and tunnel must remain running during the demonstration. The model is not
downloaded or loaded by the local backend. Do not send information that users do not want
transmitted to the configured inference host.

## Complaint classifier (baseline ML)

The standalone classifier uses scikit-learn TF-IDF unigram/bigram features and logistic
regression to predict `employment`, `rental_property`, or `consumer`. It is not an LLM,
does not provide legal advice, and is used by the `/analyze` API route.

`data/legal_complaints.csv` contains **synthetic** examples across the three supported
categories. They are created only for model development and do not describe real people,
legal outcomes, or legal provisions. The current dataset has 152 examples (51 employment,
51 rental/property, and 50 consumer). These examples are small and synthetic; they do not
represent the language or diversity of real complaints.

From the `backend` directory, install the declared dependencies and train/evaluate:

```powershell
python -m pip install -r requirements.txt
python scripts/train_classifier.py
```

Training validates the CSV and duplicate complaint text, then uses a reproducible
stratified 80:20 train/test split. TF-IDF and Logistic Regression are fitted using only
the training portion. A 5-fold stratified cross-validation on that training portion
selects an uncertainty threshold to maximize accepted coverage while meeting a target
selective precision of 0.95 on its out-of-fold predictions. The held-out test portion is
not used for threshold selection. The threshold is stored with the saved pipeline at
`models/issue_classifier.joblib`; metrics, per-category results, confusion matrix, and
training-only rejection statistics are written to
`reports/classifier_evaluation.json`.

The threshold is a cautious prototype setting, not a legally validated confidence
boundary. Logistic Regression's maximum class probability is treated only as a model
score; it is not calibrated and does not guarantee correctness. Validation and test
metrics are preliminary because they come from a small synthetic dataset and may reflect
its wording patterns. They do not estimate real-world legal classification accuracy.

Run the unit tests after training:

```powershell
python -m unittest discover -s tests -v
```

To try a complaint from the backend directory after training:

```powershell
python -c "from services.classifier import classify_issue; print(classify_issue('My employer has not paid my salary for two months.'))"
```

The result contains the predicted category (or `None` when the saved model score is below
the training-selected threshold) and the maximum class probability as an uncalibrated
model score. An uncertain API result intentionally contains no category-specific
documents or next steps. The model must be trained before prediction; a missing model or
threshold raises an error. Keep model artifacts from trusted sources because loading
joblib files can execute code.
