"""Suspected fraud patterns and local reporting history."""

import hashlib
import json
import os
from collections import Counter, defaultdict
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
        transaction = row["transaction"]
        pattern = row["suspected_pattern"] if row["flagged"] else None
        key = (row["transaction_date"], transaction["category"], transaction["hour"], pattern)
        counts[key] += 1
        if row["flagged"]:
            values[key] += amount_in_cents(transaction["amt"])
    return {
        "version": 2,
        "batch_id": batch_id,
        "segments": [
            {"date": date, "merchant": merchant, "hour": hour, "pattern": pattern,
             "count": count, "amount_cents": values[date, merchant, hour, pattern]}
            for (date, merchant, hour, pattern), count in counts.items()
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
            with destination.open(encoding="utf-8") as file:
                if json.load(file).get("version") == batch["version"]:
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
            if batch.get("version") not in (1, 2):
                raise ValueError(f"Unsupported history format in {path.name}")
            yield batch


def metrics():
    return {"total": 0, "count": 0, "amount_cents": 0}


def add_metrics(target, total, count, amount):
    target["total"] += total
    target["count"] += count
    target["amount_cents"] += amount


def channel_for(merchant):
    if merchant.endswith("_net"):
        return "Online"
    if merchant.endswith("_pos"):
        return "In-store"
    return "Unspecified"


def fraud_activity(batches, start_date=None, end_date=None, merchant_category=None):
    patterns, monthly, monthly_patterns = (defaultdict(metrics) for _ in range(3))
    merchants, channels, hours = (defaultdict(metrics) for _ in range(3))
    available_merchants, legacy_months = set(), set()
    summary, undated = metrics(), metrics()
    batch_count = legacy_count = 0
    incomplete_total = False
    filtered = bool(start_date or end_date or merchant_category)

    for batch in batches:
        if batch["version"] == 1:
            legacy_count += 1
            if filtered:
                continue
            batch_count += 1
            undated["total"] += batch["undated_count"]
            summary["total"] += batch["undated_count"]
            incomplete_total |= bool(batch["months"])
            legacy_months.update(batch["months"])
            for month in batch["months"]:
                monthly[month]
            for group in batch["groups"]:
                pattern, month = group["pattern"], group["month"]
                count, amount = group["count"], group["amount_cents"]
                add_metrics(summary, 0, count, amount)
                add_metrics(patterns[pattern], 0, count, amount)
                if month:
                    add_metrics(monthly[month], 0, count, amount)
                    add_metrics(monthly_patterns[month, pattern], 0, count, amount)
                else:
                    add_metrics(undated, 0, count, amount)
            continue

        matched = False
        for segment in batch["segments"]:
            date, merchant = segment["date"], segment["merchant"]
            available_merchants.add(merchant)
            if merchant_category and merchant != merchant_category:
                continue
            if (start_date or end_date) and (
                not date or (start_date and date < start_date) or (end_date and date > end_date)
            ):
                continue
            matched = True
            pattern, total = segment["pattern"], segment["count"]
            count, amount = total if pattern else 0, segment["amount_cents"]
            period = monthly[date[:7]] if date else undated
            for target in (summary, period, merchants[merchant], channels[channel_for(merchant)], hours[segment["hour"]]):
                add_metrics(target, total, count, amount)
            if pattern:
                add_metrics(patterns[pattern], 0, count, amount)
                if date:
                    add_metrics(monthly_patterns[date[:7], pattern], 0, count, amount)
        batch_count += matched

    return {
        "batch_count": batch_count,
        "legacy_batch_count": legacy_count,
        "total_transactions": None if incomplete_total else summary["total"],
        "flagged_count": summary["count"],
        "flagged_amount_cents": summary["amount_cents"],
        "undated_count": undated["total"],
        "undated_flagged_count": undated["count"],
        "available_merchants": sorted(available_merchants),
        "merchants": [{"merchant": key, **merchants[key]} for key in sorted(merchants)],
        "channels": [{"channel": key, **channels[key]} for key in ("Online", "In-store", "Unspecified")
                     if key != "Unspecified" or key in channels],
        "hours": [{"hour": key, **hours[key]} for key in range(24)],
        "patterns": [
            {"pattern": pattern, **patterns[pattern]}
            for pattern in sorted(patterns, key=lambda pattern: (-patterns[pattern]["count"], pattern))
        ],
        "monthly_totals": [
            {"month": month, **monthly[month], "total": None if month in legacy_months else monthly[month]["total"]}
            for month in sorted(monthly)
        ],
        "monthly": [
            {"month": month, "pattern": pattern, **monthly_patterns[month, pattern]}
            for month in sorted(monthly)
            for pattern in sorted(patterns) or ["All patterns"]
        ],
    }
