"""Load the saved pipeline and compute transaction scores and TreeSHAP records."""

from pathlib import Path
from threading import Lock

import joblib
import numpy as np
import pandas as pd
import shap
from scipy.special import expit


FLAG_THRESHOLD = 0.4
MODEL_PATH = Path(__file__).resolve().parent / "models" / "xgboost_age_band.pkl"


class FraudPredictor:
    def __init__(self, model_path=MODEL_PATH):
        bundle = joblib.load(model_path)
        self.pipeline = bundle["pipeline"]
        self.features = list(bundle["features"])
        self.age_bands = tuple(bundle["age_bands"])
        self.preprocessor, self.model = (step for _, step in self.pipeline.steps)
        self.feature_names = self.preprocessor.get_feature_names_out().tolist()
        self.explainer = shap.TreeExplainer(
            self.model,
            model_output="raw",
            feature_perturbation="tree_path_dependent",
            feature_names=self.feature_names,
        )
        self._inference_lock = Lock()

    def predict(self, transaction):
        return self.predict_batch([transaction])[0]

    def predict_batch(self, transactions):
        inputs = pd.DataFrame(transactions, columns=self.features)
        with self._inference_lock:
            return self.pipeline.predict_proba(inputs)[:, 1].tolist()

    def explain(self, transaction):
        inputs = pd.DataFrame([transaction], columns=self.features)
        with self._inference_lock:
            probability = float(self.pipeline.predict_proba(inputs)[0, 1])
            encoded = self.preprocessor.transform(inputs)
            explanation = self.explainer(encoded)
            (model_margin,) = self.model.predict(encoded, output_margin=True)

        if explanation.values.shape != (1, self.model.n_features_in_) or (
            explanation.feature_names != self.feature_names
        ):
            raise RuntimeError("SHAP output does not match the model's encoded features.")
        (contributions,) = explanation.values
        (base_value,) = explanation.base_values
        reconstructed_margin = base_value + contributions.sum()
        if not (
            np.isclose(reconstructed_margin, model_margin, rtol=0, atol=1e-4)
            and np.isclose(expit(reconstructed_margin), probability, rtol=0, atol=1e-5)
        ):
            raise RuntimeError("SHAP values did not reconstruct the model prediction.")

        feature_order = np.argsort(-np.abs(contributions), kind="stable")
        return {
            "transaction_features": transaction,
            "predicted_fraud_probability": probability,
            "contribution_unit": "log_odds",
            "base_value_log_odds": float(base_value),
            "model_margin_log_odds": float(model_margin),
            "feature_contributions": [
                {
                    "feature": self.feature_names[index],
                    "shap_value": float(contributions[index]),
                    "direction": (
                        "increases" if contributions[index] > 0
                        else "decreases" if contributions[index] < 0
                        else "neutral"
                    ),
                }
                for index in feature_order
            ],
        }
