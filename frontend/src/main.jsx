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
  const fileButton = useRef(null);
  const [file, setFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyFailed, setHistoryFailed] = useState(false);

  function removeFile() {
    setFile(null);
    setRows([]);
    setError('');
    setHistoryFailed(false);
    fileButton.current.focus();
  }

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
    <section className="panel batch-panel" hidden={hidden} aria-labelledby="batch-heading">
      <div className="panel-heading">
        <h2 id="batch-heading">Batch upload</h2>
        <a href={csvExample} download="transactions-example.csv">Download example CSV</a>
      </div>
      <form className="batch-form" onSubmit={upload}>
        <div className="csv-drop-zone"
          data-dragging={dragging && !busy}
          data-selected={Boolean(file)}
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
          <div className="csv-selection" id="csv-selection" role="status">
            {file && (
              <>
                <span className="csv-check" aria-hidden="true">✓</span>
                <div>
                  <span>CSV selected</span>
                  <strong>{file.name}</strong>
                </div>
              </>
            )}
          </div>
          <div className="csv-file-actions">
            <button ref={fileButton} className="csv-file-button" type="button" disabled={busy}
              aria-describedby={file ? 'csv-selection' : 'csv-format'} onClick={() => fileInput.current.click()}>
              <span>{file ? 'Replace file' : 'Choose a CSV file'}</span>
              {!file && <span>or drag and drop it here</span>}
            </button>
            {file && <button className="csv-remove" type="button" disabled={busy} onClick={removeFile}>Remove file</button>}
          </div>
          <input ref={fileInput} type="file" accept=".csv,text/csv" hidden disabled={busy}
            onChange={(event) => {
              if (event.currentTarget.files.length) selectFile(event.currentTarget.files);
              event.currentTarget.value = '';
            }} />
        </div>
        <div className="batch-form-footer">
          <p className="muted" id="csv-format">Use the example headers. Add a transaction_date column (YYYY-MM-DD) to include transactions in monthly trends. Upload up to 1,000 transactions in a UTF-8 CSV of 1 MB or less.</p>
          <button className="submit-button" type="submit" disabled={busy || !file}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {busy ? 'Scoring transactions…' : 'Analyze CSV'}
          </button>
        </div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {historyFailed && <p className="error" role="alert">Predictions are available below. Local history could not be saved, so this batch is excluded from Fraud activity. Analyze the CSV again to retry.</p>}
      {rows.length > 0 && <BatchResults rows={rows} />}
    </section>
  );
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const patternLabels = {
  Amount: 'Amount-related risk',
  'Merchant category': 'Merchant-related risk',
  Timing: 'Timing-related risk',
  Distance: 'Geographic risk',
};
const patternLabel = (pattern) => patternLabels[pattern] || pattern;
const merchantLabel = (merchant) => Object.hasOwn(categories, merchant) ? categories[merchant] : merchant.replaceAll('_', ' ');
const exposure = (cents) => usd.format(cents / 100);
const rate = (count, total) => total ? percent.format(count / total) : '—';
const hourLabel = (hour) => `${String(hour).padStart(2, '0')}:00`;

function ActivityTable({ rows, label, columns, rowKey, highlight = false }) {
  return (
    <div className="activity-table">
      <table aria-label={label}>
        <thead>
          <tr>
            {columns.map(([heading]) => <th key={heading} scope="col">{heading}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row)} className={highlight && index === 0 ? 'leading-pattern' : undefined}>
              {columns.map(([heading, render], column) => column === 0
                ? <th key={heading} scope="row">{highlight && <i className="pattern-dot" aria-hidden="true" />}{render(row)}</th>
                : <td key={heading}>{render(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const flaggedColumn = ['Flagged', (row) => row.count.toLocaleString()];
const exposureColumn = ['Potential exposure', (row) => exposure(row.amount_cents)];
const groupColumns = [
  ['Transactions', (row) => row.total?.toLocaleString() ?? '—'],
  flaggedColumn,
  ['Flagged rate', (row) => rate(row.count, row.total)],
  exposureColumn,
];

function PatternChart({ patterns }) {
  if (!patterns.length) return <p className="muted">No flagged transactions to display.</p>;
  return (
    <ul className="pattern-chart" aria-label="Flagged transactions by pattern">
      {patterns.map(({ pattern, count }, index) => (
        <li key={pattern}>
          <div className="pattern-column">
            <div className={index === 0 ? 'pattern-bar strongest' : 'pattern-bar'}
              style={{ height: `${100 * count / patterns[0].count}%` }}>
              <span>{count.toLocaleString()}</span>
            </div>
          </div>
          <span className="pattern-label">{patternLabel(pattern)}</span>
        </li>
      ))}
    </ul>
  );
}

function HourChart({ hours }) {
  if (!hours.some(({ total }) => total > 0)) return <p className="muted">No hourly data for this selection.</p>;
  return (
    <div className="hour-chart">
      <ul aria-label="Flagged rate by transaction hour">
        {hours.map(({ hour, count, total }) => {
          const label = `${hourLabel(hour)} · ${total ? `${rate(count, total)} flagged (${count} of ${total})` : 'No transactions'}`;
          return (
            <li key={hour} title={label} tabIndex={0} aria-label={label}>
              <div className="hour-track" aria-hidden="true">
                {total > 0 && <span style={{ height: `${100 * count / total}%` }} />}
              </div>
              <span aria-hidden="true">{String(hour).padStart(2, '0')}</span>
              <span className="hour-tooltip" aria-hidden="true">{label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ActivityInsights({ report }) {
  const present = (row) => row.count > 0;
  const highest = (rows, value) => rows.filter(present).reduce(
    (best, row) => !best || value(row) > value(best) ? row : best, null,
  );
  const common = report.patterns[0];
  const patternExposure = highest(report.patterns, (row) => row.amount_cents);
  const merchantExposure = highest(report.merchants, (row) => row.amount_cents);
  const merchantRate = highest(report.merchants, (row) => row.count / row.total);
  const hourRate = highest(report.hours, (row) => row.count / row.total);
  const monthIndex = (month) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5));
  const changes = report.monthly_totals.flatMap((current, index, months) => {
    const prior = months[index - 1];
    if (!prior || prior.total < 30 || current.total < 30 || monthIndex(current.month) - monthIndex(prior.month) !== 1) return [];
    const difference = current.count / current.total - prior.count / prior.total;
    return Math.abs(difference) >= 0.05 - Number.EPSILON ? [{ current, prior, difference }] : [];
  });
  const largest = changes.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference))[0];
  const insights = [
    common && `${patternLabel(common.pattern)} was the most common pattern (${common.count.toLocaleString()} flagged, ${rate(common.count, report.flagged_count)} of all flags).`,
    merchantRate && `${merchantLabel(merchantRate.merchant)} had the highest merchant flagged rate (${rate(merchantRate.count, merchantRate.total)}, ${merchantRate.count} of ${merchantRate.total}).`,
    patternExposure && `${patternLabel(patternExposure.pattern)} had the greatest exposure among patterns (${exposure(patternExposure.amount_cents)}).`,
    merchantExposure && `${merchantLabel(merchantExposure.merchant)} had the greatest exposure among merchant categories (${exposure(merchantExposure.amount_cents)}).`,
    hourRate && `${hourLabel(hourRate.hour)} had the highest hourly flagged rate (${rate(hourRate.count, hourRate.total)}, ${hourRate.count} of ${hourRate.total}).`,
    largest && `From ${largest.prior.month} to ${largest.current.month}, the flagged rate ${largest.difference > 0 ? 'rose' : 'fell'} by ${(Math.abs(largest.difference) * 100).toFixed(1)} percentage points.`,
  ].filter(Boolean);
  return insights.length ? <ul className="activity-insights">{insights.map((insight) => <li key={insight}>{insight}</li>)}</ul>
    : <p className="muted">Key insights appear when the selection contains flagged transactions.</p>;
}

const emptyFilters = { start_date: '', end_date: '', merchant_category: '' };

function FraudActivity() {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [filters, setFilters] = useState(emptyFilters);
  const [loading, setLoading] = useState(true);
  const invalidRange = Boolean(filters.start_date && filters.end_date && filters.start_date > filters.end_date);
  const filtered = Object.values(filters).some(Boolean);

  useEffect(() => {
    if (invalidRange) return;
    const request = new AbortController();
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
    fetch(`${API_URL}/reports/fraud-activity?${query}`, { signal: request.signal })
      .then(async (response) => {
        if (response.status === 404) {
          throw new Error('This API version does not include Fraud activity. Restart the local API from the project folder, then retry.');
        }
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(typeof body?.detail === 'string' ? body.detail : '');
        }
        const body = await response.json();
        if (!Array.isArray(body.hours)) {
          throw new Error('Restart the local API to load the latest dashboard metrics.');
        }
        if (!request.signal.aborted) setReport(body);
      })
      .catch((failure) => {
        if (!request.signal.aborted) {
          setError(failure instanceof TypeError
            ? `Could not reach the fraud detection API at ${API_URL}.`
            : failure.message || 'Could not load local fraud activity.');
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [filters, invalidRange, reload]);

  function updateFilters(next) {
    setError('');
    setLoading(true);
    setFilters(next);
  }

  return (
    <section className="fraud-activity" aria-label="Saved batch history">
      <div className="panel activity-filters" role="group" aria-label="Filter fraud activity">
        <label className="field">Start date<input type="date" value={filters.start_date}
          max={filters.end_date || undefined} onChange={(event) => updateFilters({ ...filters, start_date: event.target.value })} /></label>
        <label className="field">End date<input type="date" value={filters.end_date}
          min={filters.start_date || undefined} onChange={(event) => updateFilters({ ...filters, end_date: event.target.value })} /></label>
        <label className="field">Merchant category<span className="select-wrap">
          <select value={filters.merchant_category}
            onChange={(event) => updateFilters({ ...filters, merchant_category: event.target.value })}>
            <option value="">All categories</option>
            {report?.available_merchants.map((merchant) => <option key={merchant} value={merchant}>{merchantLabel(merchant)}</option>)}
          </select>
        </span></label>
        {filtered && <button type="button" className="example-button" onClick={() => updateFilters(emptyFilters)}>Clear filters</button>}
      </div>
      {invalidRange ? <p className="error" role="alert">Start date must be on or before end date.</p> : error ? (
        <div className="panel activity-state">
          <p className="error" role="alert">{error}</p>
          <button className="example-button" type="button" onClick={() => {
            setError('');
            setLoading(true);
            setReload((value) => value + 1);
          }}>Retry</button>
        </div>
      ) : loading || !report ? <p className="panel" role="status">Loading fraud activity…</p> : (
        <div className="activity-grid">
          <div className="activity-exposure">
            <section className="panel activity-hero">
              <h2>Potential financial exposure</h2>
              <strong>{exposure(report.flagged_amount_cents)}</strong>
              <p>Sum of flagged purchases in USD</p>
            </section>
            <p className="muted exposure-note">Confirmed losses require investigation outcomes.</p>
          </div>
          <section className="panel activity-stat">
            <h2>Total transactions</h2>
            <strong>{report.total_transactions?.toLocaleString() ?? '—'}</strong>
          </section>
          <section className="panel activity-stat">
            <h2>Flagged transactions</h2>
            <strong>{report.flagged_count.toLocaleString()}</strong>
          </section>
          <section className="panel activity-stat">
            <h2>Flagged transaction rate</h2>
            <strong>{rate(report.flagged_count, report.total_transactions)}</strong>
          </section>
          <div className="activity-coverage">
            <p className="muted">{report.batch_count.toLocaleString()} {report.batch_count === 1 ? 'saved batch' : 'saved batches'}{filtered ? ' match this selection' : ''}.</p>
            {(filters.start_date || filters.end_date) && <p className="muted">Date filters exclude undated transactions.</p>}
            {report.legacy_batch_count > 0 && <p className="muted">
              {filtered ? 'Older batch summaries are excluded when filters are active.' : 'Older batches contribute the totals they recorded. Merchant, channel, and hourly analytics use batches with detailed data.'}
              {' '}Re-upload the original CSVs to add missing totals and filter details without double-counting.
            </p>}
          </div>
          <section className="panel activity-chart">
            <h2>Most common suspected patterns</h2>
            <p className="muted">Flagged transactions by pattern</p>
            <PatternChart patterns={report.patterns} />
          </section>
          <section className="panel activity-breakdown">
            <h2>Pattern breakdown</h2>
            <p className="muted">Flagged value by suspected pattern</p>
            {report.patterns.length ? <ActivityTable rows={report.patterns} label="Suspected pattern breakdown" rowKey={(row) => row.pattern} highlight
              columns={[[ 'Suspected pattern', (row) => patternLabel(row.pattern)], flaggedColumn,
                ['Share of flags', (row) => rate(row.count, report.flagged_count)], exposureColumn]} /> : (
              <p className="muted">No patterns to display.</p>
            )}
          </section>
          <section className="panel activity-merchants">
            <h2>Merchant category breakdown</h2>
            {report.merchants.length ? <ActivityTable rows={report.merchants} label="Merchant category breakdown"
              rowKey={(row) => row.merchant} columns={[[ 'Merchant category', (row) => merchantLabel(row.merchant)], ...groupColumns]} />
              : <p className="muted">No merchant data for this selection.</p>}
          </section>
          <section className="panel activity-channels">
            <h2>Online versus in-store</h2>
            <ActivityTable rows={report.channels} label="Transaction channel breakdown"
              rowKey={(row) => row.channel} columns={[[ 'Channel', (row) => row.channel], ...groupColumns]} />
            {report.channels.some((row) => row.channel === 'Unspecified') && <p className="muted">Unspecified categories lack an online or in-store designation.</p>}
          </section>
          <section className="panel activity-wide">
            <h2>Flagged transaction rate by hour</h2>
            <p className="muted">Percent of transactions flagged within each hour, on a 0–100% scale.</p>
            <HourChart hours={report.hours} />
          </section>
          <section className="panel activity-trends">
            <span className="trend-icon" aria-hidden="true">↗</span>
            <div>
              <h2>Monthly trends</h2>
              {report.monthly_totals.length ? (
                <>
                  <ActivityTable rows={report.monthly_totals} label="Monthly trends" rowKey={(row) => row.month}
                    columns={[[ 'Month', (row) => row.month], ...groupColumns]} />
                  <details className="monthly-patterns">
                    <summary>Monthly breakdown by suspected pattern</summary>
                    <ActivityTable rows={report.monthly} label="Monthly trends by suspected pattern" rowKey={(row) => `${row.month}-${row.pattern}`}
                      columns={[[ 'Month', (row) => row.month], ['Suspected pattern', (row) => patternLabel(row.pattern)], flaggedColumn, exposureColumn]} />
                  </details>
                </>
              ) : (
                <p className="muted">Monthly trends appear when saved transactions have transaction dates.</p>
              )}
              {report.undated_count > 0 && (
                <p className="muted">Undated transactions: {report.undated_count.toLocaleString()} ({report.undated_flagged_count.toLocaleString()} flagged).</p>
              )}
            </div>
          </section>
          <section className="panel activity-wide">
            <h2>Key insights</h2>
            <ActivityInsights report={report} />
          </section>
        </div>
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

const reviewModes = [
  ['single', 'Single', 'transaction', 'M3 10h18M7 15h3M6 6h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z'],
  ['batch', 'Batch', 'CSV', 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6'],
  ['activity', 'Fraud', 'activity', 'M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6zM12 8v5M12 16v.01'],
];

function App() {
  const [mode, setMode] = useState('activity');
  const [, title, subtitle] = reviewModes.find(([key]) => key === mode);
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
    <div className="monitor-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand"><span className="brand-mark" aria-hidden="true" />Fraud Monitor</span>
          <span className="environment"><span aria-hidden="true" />Local workspace</span>
        </div>
      </header>
      <div className="monitor-layout">
        <nav className="review-mode" aria-label="Review mode">
          {reviewModes.map(([key, first, second, icon]) => (
            <button type="button" key={key} aria-label={`${first} ${second}`} aria-pressed={mode === key}
              onClick={() => setMode(key)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>
              <span aria-hidden="true">{first} {second}</span>
            </button>
          ))}
        </nav>
      <main className="workspace">
        <header className="page-heading">
          <h1>{title} <span>{subtitle}</span></h1>
          <p>{mode === 'activity' ? 'Review flagged transaction patterns and value across saved CSV batches.'
            : mode === 'batch' ? 'Upload a CSV to score multiple card transactions at once.'
            : 'Score a card transaction and see which factors influenced the model’s prediction.'}</p>
        </header>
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
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
