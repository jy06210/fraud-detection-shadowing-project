"""Suspected fraud patterns and local reporting history."""

import hashlib
import json
import os
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP, localcontext
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Protocol

from fraud_explanations import describe_feature


PATTERN_FEATURES = (
    ("Amount", ("numeric__amt",)),
    ("Timing", ("numeric__hour", "categorical__day_of_week_")),
    ("Distance", ("numeric__distance_km",)),
    ("Merchant category", ("categorical__category_",)),
)


def suspected_pattern(record):
    candidates = [
        (pattern, item)
        for pattern, features in PATTERN_FEATURES
        for item in record["feature_contributions"]
        if item["shap_value"] > 0 and any(
            item["feature"].startswith(feature) if feature.endswith("_")
            else item["feature"] == feature
            for feature in features
        )
    ]
    if not candidates:
        return {
            "suspected_pattern": "Unclassified",
            "pattern_reason": "No reportable model factor increased the predicted fraud risk.",
        }
    pattern, item = max(candidates, key=lambda candidate: candidate[1]["shap_value"])
    feature = describe_feature(item["feature"], record["transaction_features"])
    return {
        "suspected_pattern": pattern,
        "pattern_reason": f"The model assigned its strongest reportable risk increase to {feature}.",
    }


def amount_in_cents(amount):
    value = Decimal(str(amount))
    with localcontext() as context:
        context.prec = max(28, value.adjusted() + 4)
        return int((value * 100).to_integral_value(rounding=ROUND_HALF_UP))


def summarize_batch(predictions):
    # Sort canonical rows so file order does not affect identity. Keep repeated rows.
    canonical = sorted(
        json.dumps([row["transaction"], row["transaction_date"]], sort_keys=True, separators=(",", ":"))
        for row in predictions
    )
    batch_id = hashlib.sha256(json.dumps(canonical).encode()).hexdigest()
    counts, values = Counter(), Counter()
    for row in predictions:
        if row["flagged"]:
            date = row["transaction_date"]
            key = (date[:7] if date else None, row["suspected_pattern"])
            counts[key] += 1
            values[key] += amount_in_cents(row["transaction"]["amt"])
    return {
        "version": 1,
        "batch_id": batch_id,
        "undated_count": sum(row["transaction_date"] is None for row in predictions),
        "months": sorted({row["transaction_date"][:7] for row in predictions if row["transaction_date"]}),
        "groups": [
            {"month": month, "pattern": pattern, "count": count, "amount_cents": values[month, pattern]}
            for (month, pattern), count in counts.items()
        ],
    }


class ReportRepository(Protocol):
    def save_batch(self, batch): ...

    def list_batches(self): ...


class FileReportRepository:
    def __init__(self, directory: Path):
        self.directory = directory

    def save_batch(self, batch):
        self.directory.mkdir(parents=True, exist_ok=True)
        destination = self.directory / f"{batch['batch_id']}.json"
        if destination.exists():
            return
        temporary_path = None
        try:
            with NamedTemporaryFile(
                mode="w", encoding="utf-8", suffix=".tmp", dir=self.directory, delete=False
            ) as temporary:
                temporary_path = Path(temporary.name)
                json.dump(batch, temporary)
            os.replace(temporary_path, destination)
        finally:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)

    def list_batches(self):
        for path in self.directory.glob("*.json"):
            with path.open(encoding="utf-8") as file:
                batch = json.load(file)
            if batch.get("version") != 1:
                raise ValueError(f"Unsupported history format in {path.name}")
            yield batch


def fraud_activity(batches):
    counts, amounts = Counter(), Counter()
    monthly_counts, monthly_amounts = Counter(), Counter()
    months = set()
    batch_count = undated_count = undated_flagged_count = 0
    for batch in batches:
        batch_count += 1
        undated_count += batch["undated_count"]
        months.update(batch["months"])
        for group in batch["groups"]:
            pattern, month = group["pattern"], group["month"]
            counts[pattern] += group["count"]
            amounts[pattern] += group["amount_cents"]
            if month is None:
                undated_flagged_count += group["count"]
            else:
                monthly_counts[month, pattern] += group["count"]
                monthly_amounts[month, pattern] += group["amount_cents"]
    return {
        "batch_count": batch_count,
        "flagged_count": sum(counts.values()),
        "flagged_amount_cents": sum(amounts.values()),
        "undated_count": undated_count,
        "undated_flagged_count": undated_flagged_count,
        "patterns": [
            {"pattern": pattern, "count": counts[pattern], "amount_cents": amounts[pattern]}
            for pattern in sorted(counts, key=lambda pattern: (-counts[pattern], pattern))
        ],
        "monthly": [
            {"month": month, "pattern": pattern, "count": monthly_counts[month, pattern],
             "amount_cents": monthly_amounts[month, pattern]}
            for month in sorted(months)
            for pattern in sorted(counts) or ["All patterns"]
        ],
    }
