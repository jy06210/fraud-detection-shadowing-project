# Local fraud detection API

The API loads the saved age-band XGBoost pipeline from `models/xgboost_age_band.pkl` once at startup. Keep the existing artifact in that location. The API uses the saved preprocessing and flags transactions with a fraud probability of **0.4 or higher**.

## Install and start

From the project root in PowerShell, use the existing Python 3.13 environment or create one with `py -3.13 -m venv .venv`.

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-api.txt
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
```

For Gemma wording, start the local Ollama app and make sure `gemma3:4b` is installed. Run `ollama pull gemma3:4b` if needed. `/explain` can still return a SHAP assessment with Python fallback wording if Ollama is unavailable or its draft fails validation. The API accepts CORS requests from HTTP localhost and 127.0.0.1 origins, including local frontend development ports.

## Try both endpoints

Open [Swagger UI](http://127.0.0.1:8000/docs), expand **POST /predict** or **POST /explain**, choose **Try it out**, paste this Notebook 09 example, and choose **Execute**.

```json
{
  "amt": 296.83,
  "hour": 0,
  "distance_km": 49.029918902854206,
  "category": "grocery_pos",
  "day_of_week": "Saturday",
  "age_band": "50-59"
}
```

- `POST /predict` returns `probability` on the 0–1 scale and `flagged`. For this transaction, expect `0.999579131603241` and `true`.
- `POST /explain` returns those same fields plus `summary`, `key_contributing_factors`, `recommended_action`, a Markdown `assessment`, and a `used_fallback` indicator. The indicator is true when Python replaces some or all of the Ollama wording. The recommendation follows the model's flag status.
- Invalid requests return HTTP 422. Use a whole-number hour from 0 to 23, finite nonnegative amount and distance, the model's category code and weekday spelling, and one of the saved model's age bands.

The age band is used for scoring and internal SHAP calculations. The API excludes it from the displayed assessment and both Ollama requests.

## Run the React frontend

1. Start the FastAPI server as shown above. Start Ollama with `gemma3:4b` available if you want Gemma-generated wording.
2. Open a second PowerShell terminal at the project root. With Node.js 22.12 or newer, run:

   ```powershell
   cd frontend
   npm install
   npm run dev
   ```

3. Open [Transaction Review](http://127.0.0.1:5173) or use the local URL printed by Vite. Enter all six fields or choose **Load example**, then select **Analyze Transaction**. The example should return **Flagged** with a displayed probability of **99.96%**.

The frontend sends the six fields to `POST /explain` at `http://127.0.0.1:8000`. If the backend is running on a different local port, set `VITE_API_URL` in `frontend/.env.local` and restart Vite.

## Batch review

Select **Batch CSV**, drop a file onto the upload area or choose one with the file picker, and select **Analyze CSV**. Each result shows its CSV row number, fraud classification, and fraud probability. Expand a result to load its natural-language explanation. Rows with invalid values show an error alongside the scored rows.

Download the example CSV from the batch screen or use these headers in any order. Save the file as UTF-8 with up to 1,000 transactions and at most 1 MB.

```csv
amt,category,hour,day_of_week,age_band,distance_km
296.83,grocery_pos,0,Saturday,50-59,49.029918902854206
```

API clients can send the raw CSV to `POST /predict/batch` with `Content-Type: text/csv`. The response lists predictions and row errors in file order. A successful row includes the normalized transaction fields for a subsequent `POST /explain`.

## Local fraud activity

Flagged transactions show a suspected pattern based on the strongest reportable factor that increased the model's score. Expand a CSV result for the reason and full explanation. Similar patterns can arise across different kinds of confirmed fraud.

Add an optional `transaction_date` column in `YYYY-MM-DD` format to include transactions in **Fraud activity** monthly trends. Blank dates still contribute to overall counts and flagged value. Flagged value is the sum of flagged purchase amounts in USD. Use investigation outcomes to establish confirmed losses.

Successful CSV batches automatically save aggregate summaries in `report-history/`. Set `FRAUD_REPORT_DIR` before starting the API to use a different directory. Equivalent uploads with the same scored rows and dates count once. When combining distinct uploads, keep their underlying transactions distinct to avoid double counting.

`GET /reports/fraud-activity` returns the saved breakdown and monthly trends. `POST /predict/batch` returns history status in `X-Report-History` (`saved`, `skipped`, or `failed`). A failed save leaves predictions available.

Fraud activity filters apply to transaction dates (inclusive) and merchant categories. Rates use all scored transactions within each group. Categories ending in `_net` and `_pos` are shown as online and in-store, respectively. Older report files retain the totals they recorded. Reanalyzing an equivalent original CSV upgrades those summaries in place with the data needed for the new breakdowns and filters.
