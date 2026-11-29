import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const API_URL = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const categories = {
  entertainment: 'Entertainment',
  food_dining: 'Food and dining',
  gas_transport: 'Gas and transportation',
  grocery_net: 'Grocery · online',
  grocery_pos: 'Grocery · in store',
  health_fitness: 'Health and fitness',
  home: 'Home',
  kids_pets: 'Kids and pets',
  misc_net: 'Miscellaneous · online',
  misc_pos: 'Miscellaneous · in store',
  personal_care: 'Personal care',
  shopping_net: 'Shopping · online',
  shopping_pos: 'Shopping · in store',
  travel: 'Travel',
};
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ageBands = ['Under 20', '20-29', '30-39', '40-49', '50-59', '60-69', '70-79', '80+'];
const fieldLabels = {
  amt: 'Purchase amount',
  category: 'Merchant category',
  hour: 'Purchase hour',
  day_of_week: 'Day of week',
  age_band: 'Age band',
  distance_km: 'Distance',
};
const emptyTransaction = Object.fromEntries(Object.keys(fieldLabels).map((key) => [key, '']));
const example = {
  amt: '296.83',
  category: 'grocery_pos',
  hour: '0',
  day_of_week: 'Saturday',
  age_band: '50-59',
  distance_km: '49.029918902854206',
};

function formatProbability(probability) {
  if (probability > 0 && probability < 0.0001) {
    const percent = (100 * probability).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
    return percent === '0' ? '<0.00000001%' : `${percent}%`;
  }
  if (probability >= 0.99995 && probability < 1) return '>99.99%';
  return `${(100 * probability).toFixed(2)}%`;
}

function validationMessage(body) {
  if (Array.isArray(body?.detail)) {
    return body.detail.map(({ loc, msg }) => {
      const name = fieldLabels[loc?.at(-1)];
      return name ? `${name}: ${msg}` : msg;
    }).join(' ');
  }
  return typeof body?.detail === 'string' ? body.detail : 'Check the transaction fields and try again.';
}

function SelectField({ name, placeholder, options, value, onChange }) {
  return (
    <label className="field" htmlFor={name}>
      <span>{fieldLabels[name]}</span>
      <span className="select-wrap">
        <select id={name} name={name} value={value} onChange={onChange} required>
          <option value="" disabled>{placeholder}</option>
          {options.map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </span>
    </label>
  );
}

function sameLabelOptions(list) {
  return list.map((value) => [value, value]);
}

function isAssessment(body) {
  return typeof body?.probability === 'number' && typeof body.flagged === 'boolean'
    && typeof body.summary === 'string' && Array.isArray(body.key_contributing_factors)
    && typeof body.recommended_action === 'string';
}

function requestExplanation(transaction) {
  return fetch(`${API_URL}/explain`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(transaction),
  });
}

function PatternReason({ result }) {
  return result.suspected_pattern && (
    <p className="pattern-reason">
      <strong>Suspected pattern · {result.suspected_pattern}</strong>
      <span>{result.pattern_reason}</span>
    </p>
  );
}

function Explanation({ result, flagged = result.flagged }) {
  return (
    <>
      <p className="summary">{result.summary}</p>
      <h3>Key contributing factors</h3>
      {result.key_contributing_factors.length ? (
        <ul className="factors">
          {result.key_contributing_factors.map((factor, index) => (
            <li key={index}>
              <strong>{factor.label}</strong>
              <span>{factor.description}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No contributing factors were returned.</p>}
      {flagged && (
        <div className="action">
          <h3>Recommended action</h3>
          <p>{result.recommended_action}</p>
        </div>
      )}
    </>
  );
}

function BatchRow({ prediction, hidden }) {
  const [explanation, setExplanation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { row, flagged, probability, transaction } = prediction;

  async function loadExplanation() {
    if (busy || explanation) return;
    setBusy(true);
    setError('');
    try {
      const response = await requestExplanation(transaction);
      const body = await response.json();
      if (!response.ok || !isAssessment(body)) throw new Error();
      setExplanation(body);
    } catch {
      setError('The explanation could not be loaded.');
    } finally {
      setBusy(false);
    }
  }

  if (prediction.error) {
    return <li className="batch-row batch-row-error"><strong>CSV row {row}</strong><span>{prediction.error}</span></li>;
  }
  return (
    <li className="batch-row" hidden={hidden}>
      <details onToggle={(event) => {
        if (event.currentTarget.open && !error) loadExplanation();
      }}>
        <summary>
          <strong>CSV row {row}</strong>
          <span className={`status ${flagged ? 'status-flagged' : 'status-clear'}`}>
            {flagged ? 'Flagged' : 'Not flagged'}
          </span>
          {prediction.suspected_pattern && <span className="batch-pattern">{prediction.suspected_pattern}</span>}
          <span className="batch-probability" aria-label={`Fraud probability ${formatProbability(probability)}`}>
            {formatProbability(probability)}
          </span>
        </summary>
        <div className="batch-explanation result">
          <PatternReason result={prediction} />
          {busy && <p role="status">Loading explanation…</p>}
          {error && (
            <>
              <p role="alert">{error}</p>
              <button className="example-button" type="button" onClick={loadExplanation}>Retry explanation</button>
            </>
          )}
          {explanation && <Explanation result={explanation} flagged={flagged} />}
        </div>
      </details>
    </li>
  );
}

function BatchResults({ rows }) {
  const [sort, setSort] = useState('file');
  const [filter, setFilter] = useState('all');
  const flagged = rows.filter((row) => row.flagged === true).length;
  const notFlagged = rows.filter((row) => row.flagged === false).length;
  const scored = flagged + notFlagged;
  const unscored = rows.length - scored;
  const cards = [
    ['Total transactions', rows.length],
    ['Flagged transactions', flagged],
    ['Not flagged transactions', notFlagged],
    ['Flagged transaction rate', scored ? formatProbability(flagged / scored) : '—'],
  ];
  const orderedRows = sort === 'file' ? rows : [...rows].sort((a, b) => {
    if (a.error || b.error) return Number(Boolean(a.error)) - Number(Boolean(b.error));
    return sort === 'high' ? b.probability - a.probability : a.probability - b.probability;
  });
  const matchingCount = filter === 'all' ? scored : filter === 'flagged' ? flagged : notFlagged;

  return (
    <section className="batch-results" aria-labelledby="batch-results-heading">
      <h2 id="batch-results-heading">Batch results</h2>
      <dl className="batch-stats" aria-live="polite">
        {cards.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {unscored > 0 && (
        <p className="muted">{unscored} {unscored === 1 ? 'row could' : 'rows could'} not be scored. The flagged rate uses scored transactions.</p>
      )}
      {scored > 0 && (
        <>
          <div className="batch-controls">
            <label className="field">
              <span>Sort by</span>
              <span className="select-wrap">
                <select value={sort} onChange={(event) => setSort(event.target.value)}>
                  <option value="file">CSV row order</option>
                  <option value="high">Fraud probability · highest first</option>
                  <option value="low">Fraud probability · lowest first</option>
                </select>
              </span>
            </label>
            <label className="field">
              <span>Flag status</span>
              <span className="select-wrap">
                <select value={filter} onChange={(event) => setFilter(event.target.value)}>
                  <option value="all">All statuses</option>
                  <option value="flagged">Flagged</option>
                  <option value="not-flagged">Not flagged</option>
                </select>
              </span>
            </label>
          </div>
          <p className="muted" role="status">
            {matchingCount
              ? `Showing ${matchingCount} of ${scored} scored transactions. Expand a row for its explanation.`
              : 'No scored transactions match this filter.'}
          </p>
        </>
      )}
      <ul className="batch-list">
        {orderedRows.map((row) => (
          <BatchRow key={row.row} prediction={row}
            hidden={filter !== 'all' && row.flagged !== (filter === 'flagged')} />
        ))}
      </ul>
    </section>
  );
}

const csvExample = 'data:text/csv;charset=utf-8,' + encodeURIComponent(
  `${Object.keys(example).join(',')}\n${Object.values(example).join(',')}\n`,
);

function BatchUpload({ hidden }) {
  const fileInput = useRef(null);
  const [file, setFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyFailed, setHistoryFailed] = useState(false);

  function selectFile(files) {
    setRows([]);
    setHistoryFailed(false);
    const selected = files[0];
    if (files.length !== 1 || !/\.csv$/i.test(selected.name)) {
      setFile(null);
      setError('Choose one CSV file.');
      return;
    }
    setFile(selected);
    setError('');
  }

  async function upload(event) {
    event.preventDefault();
    if (!file || busy) return;
    setRows([]);
    setHistoryFailed(false);
    setError('');
    setBusy(true);
    try {
      const response = await fetch(`${API_URL}/predict/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv' },
        body: file,
      });
      const body = await response.json().catch(() => null);
      if (response.status === 404) {
        setError(`Batch upload is unavailable at ${API_URL}. Restart the fraud detection API from the project folder and try again.`);
      } else if (!response.ok || !Array.isArray(body)) {
        setError(typeof body?.detail === 'string' ? body.detail : 'The API could not score the CSV. Try again.');
      } else {
        setRows(body);
        setHistoryFailed(response.headers.get('X-Report-History') === 'failed');
      }
    } catch {
      setError(`Could not reach the fraud detection API at ${API_URL}.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" hidden={hidden} aria-labelledby="batch-heading">
      <div className="panel-heading">
        <h2 id="batch-heading">Batch upload</h2>
        <a href={csvExample} download="transactions-example.csv">Download example CSV</a>
      </div>
      <form className="batch-form" onSubmit={upload}>
        <div className="csv-drop-zone"
          data-dragging={dragging && !busy}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
            if (!busy) setDragging(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (!busy && event.dataTransfer.files.length) selectFile(event.dataTransfer.files);
          }}>
          <button className="csv-file-button" type="button" disabled={busy}
            aria-describedby="csv-format csv-selection" onClick={() => fileInput.current.click()}>
            <span>Choose a CSV file</span>
            <span>or drag and drop it here</span>
          </button>
          <input ref={fileInput} type="file" accept=".csv,text/csv" hidden disabled={busy}
            onChange={(event) => {
              if (event.currentTarget.files.length) selectFile(event.currentTarget.files);
              event.currentTarget.value = '';
            }} />
        </div>
        <p className="csv-selection" id="csv-selection" aria-live="polite">
          {file ? `Selected file: ${file.name}` : ''}
        </p>
        <p className="muted" id="csv-format">Use the example headers. Add a transaction_date column (YYYY-MM-DD) to include transactions in monthly trends. Upload up to 1,000 transactions in a UTF-8 CSV of 1 MB or less.</p>
        <button className="submit-button" type="submit" disabled={busy || !file}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {busy ? 'Scoring transactions…' : 'Analyze CSV'}
        </button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {historyFailed && <p className="error" role="alert">Predictions are available below. Local history could not be saved, so this batch is excluded from Fraud activity. Analyze the CSV again to retry.</p>}
      {rows.length > 0 && <BatchResults rows={rows} />}
    </section>
  );
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function ActivityTable({ rows, monthly = false }) {
  return (
    <div className="activity-table">
      <table aria-label={monthly ? 'Monthly trends by pattern' : 'Suspected pattern breakdown'}>
        <thead>
          <tr>
            {monthly && <th scope="col">Month</th>}
            <th scope="col">Suspected pattern</th>
            <th scope="col">Flagged</th>
            <th scope="col">Flagged transaction value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ month, pattern, count, amount_cents }) => (
            <tr key={`${month ?? ''}-${pattern}`}>
              {monthly && <td>{month}</td>}
              <th scope="row">{pattern}</th>
              <td>{count.toLocaleString()}</td>
              <td>{usd.format(amount_cents / 100)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FraudActivity() {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    fetch(`${API_URL}/reports/fraud-activity`, { signal: request.signal })
      .then(async (response) => {
        if (response.status === 404) {
          throw new Error('This API version does not include Fraud activity. Restart the local API from the project folder, then retry.');
        }
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(typeof body?.detail === 'string' ? body.detail : '');
        }
        const body = await response.json();
        if (!request.signal.aborted) setReport(body);
      })
      .catch((failure) => {
        if (!request.signal.aborted) {
          setError(failure instanceof TypeError
            ? `Could not reach the fraud detection API at ${API_URL}.`
            : failure.message || 'Could not load local fraud activity.');
        }
      });
    return () => request.abort();
  }, [reload]);

  return (
    <section className="panel fraud-activity" aria-labelledby="fraud-activity-heading">
      <h2 id="fraud-activity-heading">Saved batch history</h2>
      {error ? (
        <div>
          <p className="error" role="alert">{error}</p>
          <button className="example-button" type="button" onClick={() => {
            setError('');
            setReload((value) => value + 1);
          }}>Retry</button>
        </div>
      ) : !report ? <p role="status">Loading fraud activity…</p> : report.batch_count === 0 ? (
        <p className="muted">Analyze a CSV to start building local report history.</p>
      ) : (
        <>
          <dl className="batch-stats activity-stats">
            <div><dt>Flagged transactions</dt><dd>{report.flagged_count.toLocaleString()}</dd></div>
            <div><dt>Flagged transaction value</dt><dd>{usd.format(report.flagged_amount_cents / 100)}</dd></div>
            <div><dt>Saved batches</dt><dd>{report.batch_count.toLocaleString()}</dd></div>
          </dl>
          <p className="muted">Flagged value is the sum of flagged purchase amounts in USD. Confirmed losses require investigation outcomes.</p>
          <h3>Most common suspected patterns</h3>
          {report.patterns.length ? <ActivityTable rows={report.patterns} /> : (
            <p className="muted">Saved batches contain no flagged transactions.</p>
          )}
          <h3>Monthly trends</h3>
          {report.monthly.length ? <ActivityTable rows={report.monthly} monthly /> : (
            <p className="muted">Monthly trends appear when saved transactions have transaction dates.</p>
          )}
          {report.undated_count > 0 && (
            <p className="muted">Undated transactions: {report.undated_count.toLocaleString()} ({report.undated_flagged_count.toLocaleString()} flagged). Monthly trends use dated transactions.</p>
          )}
        </>
      )}
    </section>
  );
}

function Assessment({ result, busy }) {
  return (
    <section className="panel assessment" aria-labelledby="assessment-heading" aria-busy={busy}>
      <div className="panel-heading">
        <h2 id="assessment-heading">Fraud Risk Assessment</h2>
        {result && (
          <span className={`status ${result.flagged ? 'status-flagged' : 'status-clear'}`}>
            {result.flagged ? 'Flagged' : 'Not flagged'}
          </span>
        )}
      </div>
      {busy ? (
        <div className="empty-state" role="status">
          <span className="spinner large" aria-hidden="true" />
          <h3>Analyzing transaction</h3>
          <p>The model is scoring the transaction and preparing the explanation.</p>
        </div>
      ) : result ? (
        <div className="result" aria-live="polite">
          <div className="probability">
            <strong>{formatProbability(result.probability)}</strong>
            <span>Predicted fraud probability</span>
          </div>
          <PatternReason result={result} />
          <Explanation result={result} />
        </div>
      ) : (
        <div className="empty-state">
          <span className="empty-icon" aria-hidden="true"><i /><i /><i /></span>
          <h3>No assessment yet</h3>
          <p>Enter the transaction details and select <strong>Analyze Transaction</strong> to see the breakdown here.</p>
        </div>
      )}
    </section>
  );
}

function App() {
  const [mode, setMode] = useState('single');
  const [transaction, setTransaction] = useState(emptyTransaction);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  function changeField(event) {
    const { name, value } = event.target;
    setTransaction((current) => ({ ...current, [name]: value }));
    setResult(null);
    setError('');
  }

  function loadExample() {
    setTransaction(example);
    setResult(null);
    setError('');
  }

  async function analyze(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setResult(null);
    setError('');
    const payload = {
      ...transaction,
      amt: Number(transaction.amt),
      hour: Number(transaction.hour),
      distance_km: Number(transaction.distance_km),
    };
    try {
      const response = await requestExplanation(payload);
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(response.status === 422
          ? validationMessage(body)
          : `The API could not complete the assessment (HTTP ${response.status}). Check the backend terminal and try again.`);
      } else if (isAssessment(body)) {
        setResult(body);
      } else {
        setError('The API returned an unexpected response. Check that the fraud detection backend is running.');
      }
    } catch {
      setError(`Could not reach the fraud detection API at ${API_URL}. Start the local FastAPI server and try again.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>Transaction Review</span>
          <span className="environment"><span aria-hidden="true" />Local workspace</span>
        </div>
      </header>
      <main className="workspace">
        <header className="page-heading">
          <h1>{mode === 'activity' ? 'Fraud activity' : mode === 'batch' ? 'Analyze transactions' : 'Analyze a transaction'}</h1>
          <p>{mode === 'activity' ? 'Review flagged transaction patterns and value across saved CSV batches.'
            : mode === 'batch' ? 'Upload a CSV to score multiple card transactions at once.'
            : 'Score a card transaction and see which factors influenced the model’s prediction.'}</p>
        </header>
        <div className="review-mode" role="group" aria-label="Review mode">
          <button className="example-button" type="button" aria-pressed={mode === 'single'} onClick={() => setMode('single')}>Single transaction</button>
          <button className="example-button" type="button" aria-pressed={mode === 'batch'} onClick={() => setMode('batch')}>Batch CSV</button>
          <button className="example-button" type="button" aria-pressed={mode === 'activity'} onClick={() => setMode('activity')}>Fraud activity</button>
        </div>
        <BatchUpload hidden={mode !== 'batch'} />
        {mode === 'activity' && <FraudActivity />}
        <div className="workspace-grid" hidden={mode !== 'single'}>
          <section className="panel" aria-labelledby="transaction-heading">
            <div className="panel-heading">
              <h2 id="transaction-heading">Transaction details</h2>
              <button type="button" className="example-button" onClick={loadExample} disabled={busy}>Load example</button>
            </div>
            <form onSubmit={analyze}>
              <fieldset disabled={busy} aria-label="Transaction details">
                <div className="form-grid">
                  <label className="field" htmlFor="amt">
                    <span>Purchase amount</span>
                    <span className="unit-field">
                      <span aria-hidden="true">$</span>
                      <input id="amt" name="amt" aria-label="Purchase amount in dollars" type="number" min="0" step="any" placeholder="0.00" required value={transaction.amt} onChange={changeField} />
                    </span>
                  </label>
                  <SelectField name="category" placeholder="Select a category" options={Object.entries(categories)} value={transaction.category} onChange={changeField} />
                  <SelectField name="hour" placeholder="Select an hour" options={Array.from({ length: 24 }, (_, hour) => [String(hour), `${String(hour).padStart(2, '0')}:00`])} value={transaction.hour} onChange={changeField} />
                  <SelectField name="day_of_week" placeholder="Select a day" options={sameLabelOptions(weekdays)} value={transaction.day_of_week} onChange={changeField} />
                  <SelectField name="age_band" placeholder="Select an age band" options={sameLabelOptions(ageBands)} value={transaction.age_band} onChange={changeField} />
                  <label className="field" htmlFor="distance_km">
                    <span>Distance</span>
                    <span className="unit-field suffix">
                      <input id="distance_km" name="distance_km" aria-label="Customer-to-merchant distance in kilometers" type="number" min="0" step="any" placeholder="0.00" required value={transaction.distance_km} onChange={changeField} />
                      <span aria-hidden="true">km</span>
                    </span>
                  </label>
                </div>
                <button className="submit-button" type="submit">
                  {busy && <span className="spinner" aria-hidden="true" />}
                  {busy ? 'Analyzing transaction…' : 'Analyze Transaction'}
                </button>
              </fieldset>
              {error && <p className="error" role="alert">{error}</p>}
            </form>
          </section>
          <Assessment result={result} busy={busy} />
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
