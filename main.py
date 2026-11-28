"""Local HTTP API for the saved credit card fraud pipeline."""

from contextlib import asynccontextmanager
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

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


@app.post("/explain", response_model=Assessment)
def explain(transaction: Transaction, predictor: Annotated[FraudPredictor, Depends(get_predictor)]):
    record = predictor.explain(validated_inputs(transaction, predictor))
    return render_assessment(record)
