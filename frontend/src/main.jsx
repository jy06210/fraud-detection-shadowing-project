import React, { useState } from 'react';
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
          <div className="action">
            <h3>Recommended action</h3>
            <p>{result.recommended_action}</p>
          </div>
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
      const response = await fetch(`${API_URL}/explain`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(response.status === 422
          ? validationMessage(body)
          : `The API could not complete the assessment (HTTP ${response.status}). Check the backend terminal and try again.`);
      } else if (
        typeof body?.probability === 'number' && typeof body.flagged === 'boolean'
        && typeof body.summary === 'string' && Array.isArray(body.key_contributing_factors)
        && typeof body.recommended_action === 'string'
      ) {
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
          <h1>Analyze a transaction</h1>
          <p>Score a card transaction and see which factors influenced the model’s prediction.</p>
        </header>
        <div className="workspace-grid">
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
