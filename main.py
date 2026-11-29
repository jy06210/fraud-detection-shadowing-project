"""Local HTTP API for the saved credit card fraud pipeline."""

import csv
from contextlib import asynccontextmanager
from io import StringIO
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from fraud_explanations import render_assessment
from fraud_prediction import FLAG_THRESHOLD, FraudPredictor


class Transaction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amt: Annotated[float, Field(strict=True, ge=0, allow_inf_nan=False)]
    hour: Annotated[int, Field(strict=True, ge=0, le=23)]
    distance_km: Annotated[float, Field(strict=True, ge=0, allow_inf_nan=False)]
    category: Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]*$")]
    day_of_week: Literal[
        "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"
    ]
    age_band: Annotated[str, Field(
        description="One of Under 20, 20-29, 30-39, 40-49, 50-59, 60-69, 70-79, 80+."
    )]


class Prediction(BaseModel):
    probability: Annotated[float, Field(ge=0, le=1)]
    flagged: bool


class BatchPrediction(Prediction):
    row: int
    transaction: Transaction


class BatchRowError(BaseModel):
    row: int
    error: str


class ContributingFactor(BaseModel):
    label: str
    description: str


class Assessment(Prediction):
    summary: str
    key_contributing_factors: list[ContributingFactor]
    recommended_action: str
    assessment: str
    used_fallback: bool


@asynccontextmanager
async def lifespan(app: FastAPI):
    predictor = FraudPredictor()
    if predictor.features != list(Transaction.model_fields):
        raise RuntimeError("The API schema does not match the saved model features.")
    app.state.predictor = predictor
    yield


app = FastAPI(title="Credit Card Fraud Detection", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(?:localhost|127\.0\.0\.1)(?::[0-9]+)?",
    allow_methods=["POST"],
    allow_headers=["Content-Type"],
)


def get_predictor(request: Request) -> FraudPredictor:
    return request.app.state.predictor


def validated_inputs(transaction: Transaction, predictor: FraudPredictor) -> dict:
    if transaction.age_band not in predictor.age_bands:
        raise HTTPException(status_code=422, detail="age_band must be a band from the saved model.")
    return transaction.model_dump()


@app.post("/predict", response_model=Prediction)
def predict(transaction: Transaction, predictor: Annotated[FraudPredictor, Depends(get_predictor)]):
    probability = predictor.predict(validated_inputs(transaction, predictor))
    return {"probability": probability, "flagged": probability >= FLAG_THRESHOLD}


async def read_csv(request: Request) -> str:
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > 1024 * 1024:
            raise HTTPException(status_code=413, detail="The CSV file must be 1 MB or smaller.")
        content.extend(chunk)
    try:
        return content.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=422, detail="Save the CSV as UTF-8 and try again.") from None


@app.post("/predict/batch", response_model=list[BatchPrediction | BatchRowError])
def predict_batch(
    content: Annotated[str, Depends(read_csv)],
    predictor: Annotated[FraudPredictor, Depends(get_predictor)],
):
    reader = csv.reader(StringIO(content, newline=""), strict=True)
    rows = {}
    transactions = {}
    try:
        headers = [field.strip() for field in next(reader, [])]
        required = list(Transaction.model_fields)
        if len(headers) != len(required) or set(headers) != set(required):
            raise HTTPException(
                status_code=422, detail=f"The CSV header must contain exactly: {', '.join(required)}."
            )
        while True:
            row = reader.line_num + 1
            cells = next(reader, None)
            if cells is None:
                break
            if not cells or (len(cells) == 1 and not cells[0].strip()):
                continue
            if len(rows) >= 1000:
                raise HTTPException(status_code=422, detail="Upload at most 1,000 transactions per CSV.")
            try:
                if len(cells) != len(headers):
                    raise ValueError("Expected six columns.")
                values = dict(zip(headers, (cell.strip() for cell in cells)))
                for field, convert in (("amt", float), ("hour", int), ("distance_km", float)):
                    try:
                        values[field] = convert(values[field])
                    except ValueError:
                        raise ValueError(f"{field} must be {'a whole number' if field == 'hour' else 'a number'}.") from None
                transactions[row] = validated_inputs(Transaction.model_validate(values), predictor)
                rows[row] = {"row": row, "transaction": transactions[row]}
            except ValidationError as exc:
                error = "; ".join(f"{item['loc'][0]}: {item['msg']}" for item in exc.errors())
                rows[row] = {"row": row, "error": error}
            except (HTTPException, ValueError) as exc:
                error = exc.detail if isinstance(exc, HTTPException) else str(exc)
                rows[row] = {"row": row, "error": error}
    except csv.Error:
        raise HTTPException(status_code=422, detail=f"Malformed CSV near line {reader.line_num}.") from None

    if not rows:
        raise HTTPException(status_code=422, detail="The CSV has no transaction rows.")
    if transactions:
        probabilities = predictor.predict_batch(list(transactions.values()))
        for row, probability in zip(transactions, probabilities, strict=True):
            rows[row].update(probability=probability, flagged=probability >= FLAG_THRESHOLD)
    return list(rows.values())


@app.post("/explain", response_model=Assessment)
def explain(transaction: Transaction, predictor: Annotated[FraudPredictor, Depends(get_predictor)]):
    record = predictor.explain(validated_inputs(transaction, predictor))
    return render_assessment(record)
