"""Local HTTP API for the saved credit card fraud pipeline."""

import csv
import logging
import os
from contextlib import asynccontextmanager
from datetime import date
from io import StringIO
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from fraud_explanations import render_assessment
from fraud_prediction import FLAG_THRESHOLD, FraudPredictor
from fraud_reports import FileReportRepository, ReportRepository, fraud_activity, summarize_batch, suspected_pattern


logger = logging.getLogger(__name__)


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


class PatternPrediction(Prediction):
    suspected_pattern: str | None = None
    pattern_reason: str | None = None


class BatchPrediction(PatternPrediction):
    row: int
    transaction: Transaction
    transaction_date: str | None = None


class BatchRowError(BaseModel):
    row: int
    error: str


class ContributingFactor(BaseModel):
    label: str
    description: str


class Assessment(PatternPrediction):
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
    default_history = Path(__file__).resolve().parent / "report-history"
    app.state.reports = FileReportRepository(Path(os.environ.get("FRAUD_REPORT_DIR", default_history)))
    yield


app = FastAPI(title="Credit Card Fraud Detection", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(?:localhost|127\.0\.0\.1)(?::[0-9]+)?",
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
    expose_headers=["X-Report-History"],
)


def get_predictor(request: Request) -> FraudPredictor:
    return request.app.state.predictor


def get_reports(request: Request) -> ReportRepository:
    return request.app.state.reports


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


@app.post("/predict/batch", response_model=list[BatchPrediction | BatchRowError], response_model_exclude_none=True)
def predict_batch(
    response: Response,
    content: Annotated[str, Depends(read_csv)],
    predictor: Annotated[FraudPredictor, Depends(get_predictor)],
    reports: Annotated[ReportRepository, Depends(get_reports)],
):
    reader = csv.reader(StringIO(content, newline=""), strict=True)
    rows = {}
    transactions = {}
    try:
        headers = [field.strip() for field in next(reader, [])]
        required = set(Transaction.model_fields)
        if len(headers) != len(set(headers)) or set(headers) not in (required, required | {"transaction_date"}):
            raise HTTPException(
                status_code=422,
                detail=f"The CSV requires {', '.join(Transaction.model_fields)} and allows an optional transaction_date.",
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
                    raise ValueError(f"Expected {len(headers)} columns.")
                values = dict(zip(headers, (cell.strip() for cell in cells)))
                transaction_date = values.pop("transaction_date", "") or None
                if transaction_date is not None:
                    try:
                        if date.fromisoformat(transaction_date).isoformat() != transaction_date:
                            raise ValueError()
                    except ValueError:
                        raise ValueError("transaction_date must be a valid date in YYYY-MM-DD format.") from None
                for field, convert in (("amt", float), ("hour", int), ("distance_km", float)):
                    try:
                        values[field] = convert(values[field])
                    except ValueError:
                        raise ValueError(f"{field} must be {'a whole number' if field == 'hour' else 'a number'}.") from None
                transactions[row] = validated_inputs(Transaction.model_validate(values), predictor)
                rows[row] = {"row": row, "transaction": transactions[row], "transaction_date": transaction_date}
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
    response.headers["X-Report-History"] = "skipped"
    if transactions:
        probabilities = predictor.predict_batch(list(transactions.values()))
        for (row, transaction), probability in zip(transactions.items(), probabilities, strict=True):
            flagged = probability >= FLAG_THRESHOLD
            rows[row].update(probability=probability, flagged=flagged)
            if flagged:
                rows[row].update(suspected_pattern(predictor.explain(transaction)))
        try:
            reports.save_batch(summarize_batch([rows[row] for row in transactions]))
            response.headers["X-Report-History"] = "saved"
        except (OSError, ValueError):
            logger.exception("Could not save fraud report history")
            response.headers["X-Report-History"] = "failed"
    return list(rows.values())


@app.post("/explain", response_model=Assessment, response_model_exclude_none=True)
def explain(transaction: Transaction, predictor: Annotated[FraudPredictor, Depends(get_predictor)]):
    record = predictor.explain(validated_inputs(transaction, predictor))
    assessment = render_assessment(record)
    if assessment["flagged"]:
        assessment.update(suspected_pattern(record))
    return assessment


@app.get("/reports/fraud-activity")
def get_fraud_activity(
    reports: Annotated[ReportRepository, Depends(get_reports)],
    start_date: date | None = None,
    end_date: date | None = None,
    merchant_category: str | None = None,
):
    if start_date and end_date and start_date > end_date:
        raise HTTPException(status_code=422, detail="Start date must be on or before end date.")
    try:
        return fraud_activity(
            reports.list_batches(),
            start_date.isoformat() if start_date else None,
            end_date.isoformat() if end_date else None,
            merchant_category,
        )
    except (OSError, ValueError, KeyError, TypeError):
        logger.exception("Could not read fraud report history")
        raise HTTPException(status_code=503, detail="Local fraud report history could not be read.") from None
