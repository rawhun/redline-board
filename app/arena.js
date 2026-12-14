'use client';

import { useEffect, useRef, useState } from 'react';
import { AGENTS } from '../lib/agents.js';
import { Portrait } from './portraits';
import './arena.css';

const providers = {
  gateway: 'Gateway',
  bedrock: 'Bedrock',
  vertex: 'Vertex',
  foundry: 'Foundry',
};
const gatewayPresets = {
  FreeModel: 'https://freemodel.in/v1',
  'Vercel AI Gateway': 'https://ai-gateway.vercel.sh/v1',
  OpenRouter: 'https://openrouter.ai/api/v1',
  OpenAI: 'https://api.openai.com/v1',
};
const steps = { connect: 'Connect', pitch: 'Pitch', result: 'Decision' };
const tags = {
  Fact: 'fact',
  'Research/Inference': 'inference',
  Estimate: 'estimate',
  Unverified: 'unverified',
};
const idleChecks = {
  health: { message: 'Waiting to test', tone: 'idle' },
  models: { message: 'Waiting to scan', tone: 'idle' },
};
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

async function api(path, body) {
  const controller = new AbortController();
  const timer = path === 'evaluate' ? null : setTimeout(() => controller.abort(), 35_000);
  let response, data;
  try {
    response = await fetch('/api/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    data = await response.json();
  } catch {
    if (controller.signal.aborted || response?.status === 504 || response?.status === 408) {
      throw new Error('The request timed out. Wait a moment and try again.');
    }
    if (response) throw new Error('The server returned an unreadable response (HTTP ' + response.status + '). Please retry.');
    throw new Error('The server could not be reached. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok || !data) {
    throw new Error(typeof data?.error === 'string' ? data.error : 'The server could not complete the request (HTTP ' + response.status + '). Try again.');
  }
  return data;
}

function readPitch(form) {
  return Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, value.trim()]));
}

function Field({ name, label, type = 'text', required = true, placeholder, maxLength = 300, disabled, pattern, title, value, onChange, describedBy }) {
  return (
    <label className="arena-field">
      <span>{label}</span>
      <input
        name={name} type={type} required={required} placeholder={placeholder}
        autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={maxLength}
        disabled={disabled} pattern={pattern} title={title} value={value} onChange={onChange} aria-describedby={describedBy}
      />
    </label>
  );
}

function ProviderFields({ provider }) {
  const [baseUrl, setBaseUrl] = useState('');
  const [scheme, setScheme] = useState('bearer');
  const preset = Object.values(gatewayPresets).find((url) => url === baseUrl.trim().replace(/\/+$/, ''));
  switch (provider) {
    case 'bedrock':
      return <>
        <Field name="region" label="AWS Region" placeholder="us-east-1" maxLength={32} pattern="[a-z]{2,3}(?:-[a-z]+)+-[0-9]+" title="Enter a region such as us-east-1." />
        <Field name="accessKeyId" label="AWS Access Key ID" type="password" maxLength={128} pattern="[A-Z0-9]{16,128}" title="Enter your AWS access key ID using uppercase letters and numbers." />
        <Field name="secretAccessKey" label="AWS Secret Access Key" type="password" />
        <Field name="sessionToken" label="AWS Session Token (optional)" type="password" required={false} maxLength={8192} />
      </>;
    case 'vertex':
      return <>
        <Field name="project" label="Google Cloud Project ID" maxLength={30} pattern="[a-z][a-z0-9\-]{4,28}[a-z0-9]|[1-9][0-9]{5,19}" title="Enter a Google Cloud project ID or project number." />
        <Field name="location" label="Vertex Location" placeholder="us-central1" maxLength={32} pattern="global|[a-z]+(?:-[a-z]+)+[0-9]+" title="Enter a Vertex location such as us-central1 or global." />
        <Field name="accessToken" label="Google OAuth Access Token" type="password" maxLength={8192} />
      </>;
    case 'foundry':
      return <>
        <Field name="baseUrl" label="Foundry Inference Endpoint" type="url" placeholder="https://your-resource.services.ai.azure.com/openai/v1" maxLength={500} />
        <Field name="apiKey" label="Foundry API Key" type="password" maxLength={8192} />
        <Field name="deployment" label="Foundry deployment (optional)" required={false} maxLength={128} pattern="[A-Za-z0-9_.\-]*" title="Use letters, numbers, periods, underscores, or hyphens." />
      </>;
    default:
      return <>
        <label className="arena-field">
          <span>Gateway preset</span>
          <select value={preset || ''} onChange={(event) => {
            setBaseUrl(event.target.value);
            setScheme('bearer');
          }}>
            <option value="">Custom gateway</option>
            {Object.entries(gatewayPresets).map(([name, url]) => <option key={url} value={url}>{name}</option>)}
          </select>
        </label>
        <div className="arena-field-group">
          <Field name="baseUrl" label="Gateway Base URL" type="url" placeholder="https://ai-gateway.vercel.sh/v1"
            maxLength={500} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} describedBy="gateway-url-help" />
          <p className="arena-help" id="gateway-url-help">
            {preset === gatewayPresets.FreeModel
              ? <>Choose Bearer and paste just your <code>fm_…</code> key. Enable <code>inference</code> and <code>models:read</code> on the key. The public catalog can load before your key is verified.</>
              : 'Choose a preset or enter the public HTTPS base URL for your OpenAI-compatible gateway. Changing the URL clears the key.'}
          </p>
        </div>
        <label className="arena-field">
          <span>Gateway Auth Scheme</span>
          <select name="authScheme" value={scheme} onChange={(event) => setScheme(event.target.value)}>
            <option value="bearer">Authorization · Bearer</option>
            <option value="api-key">api-key</option>
            <option value="x-api-key">x-api-key</option>
            <option value="none">None</option>
          </select>
        </label>
        <Field key={baseUrl} name="apiKey" label="Gateway API Key" type="password" required={scheme !== 'none'} disabled={scheme === 'none'} maxLength={8192} />
      </>;
  }
}

function ModelOptions({ models }) {
  return models.map((model) => (
    <option key={model.id} value={model.id}>{model.name}{model.free ? ' · Free' : ''}</option>
  ));
}

function PanelModel({ catalog, model, setModel }) {
  return (
    <label className="arena-field">
      <span>Panel model</span>
      <select value={model} onChange={(event) => setModel(event.target.value)}>
        <ModelOptions models={catalog.models} />
      </select>
    </label>
  );
}

function AgentOverrides({ catalog, overrides, setOverrides }) {
  return AGENTS.map((agent) => (
    <label className="arena-field" key={agent.id}>
      <span>{agent.name} · {agent.role}</span>
      <select value={overrides[agent.id] || ''} onChange={(event) => {
        const next = { ...overrides };
        if (event.target.value) next[agent.id] = event.target.value;
        else delete next[agent.id];
        setOverrides(next);
      }}>
        <option value="">Use selected model</option>
        <ModelOptions models={catalog.models} />
      </select>
    </label>
  ));
}

function Panel({ rotation, setRotation }) {
  const front = Array.from({ length: 3 }, (_, offset) => AGENTS[(rotation + offset) % AGENTS.length]);
  function rotate(by) {
    setRotation((current) => (current + AGENTS.length + by) % AGENTS.length);
  }
  return (
    <div className="arena-panel">
      <div className="arena-panel-head">
        <div><h3>The front row</h3><p>All six agents review every pitch.</p></div>
        <div className="arena-rotators">
          <button className="arena-action arena-secondary" type="button" onClick={() => rotate(-1)} aria-label="Rotate panel left">←</button>
          <button className="arena-action arena-secondary" type="button" onClick={() => rotate(1)} aria-label="Rotate panel right">→</button>
        </div>
      </div>
      <div className="arena-seats" aria-live="polite">
        {front.map((agent) => (
          <div className="arena-seat" style={{ '--seat-color': agent.color }} key={agent.id}>
            <div className="arena-seat-art" aria-hidden="true"><Portrait id={agent.id} /></div>
            <div className="arena-seat-label"><strong>{agent.name}</strong><span>{agent.role}</span></div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Notes({ label, entries }) {
  return (
    <div className="arena-notes">
      <h4>{label}</h4>
      {entries.length ? <ul>{entries.map((entry, index) => <li key={index}>{entry}</li>)}</ul> : <p>None reported.</p>}
    </div>
  );
}

function Source({ source }) {
  if (!source) return null;
  if (URL.canParse(source)) {
    const url = new URL(source);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      return <a href={url.href} target="_blank" rel="noopener noreferrer">{url.hostname}</a>;
    }
  }
  return <small>{source}</small>;
}

function Finance({ investment, cost, earnings }) {
  return (
    <dl className="arena-finance">
      <div><dt>Hypothetical investment</dt><dd>{dollars.format(investment)}</dd></div>
      <div><dt>Estimated total cost</dt><dd>{dollars.format(cost)}</dd></div>
      <div><dt>[Estimate] 12-month smooth-case profit</dt><dd>{dollars.format(earnings)}</dd></div>
    </dl>
  );
}

function Results({ result, pitch, onPitch }) {
  const { agents, summary, researchMode } = result;
  const [saving, setSaving] = useState(false);
  const [exportError, setExportError] = useState('');

  async function download() {
    setSaving(true);
    setExportError('');
    try {
      const { exportReport } = await import('./report');
      await exportReport(result, pitch);
    } catch {
      setExportError('The PDF could not be created. Try exporting again.');
    } finally {
      setSaving(false);
    }
  }

  return <>
    <div className="arena-memo">
      <div className="arena-memo-head">
        <div>
          <p className="arena-kicker">Executive summary</p>
          <h3>{summary.investCount} Invest<span> / </span>{summary.passCount} Pass</h3>
        </div>
        <button type="button" className="arena-action" onClick={download} disabled={saving}>
          {saving ? 'Creating PDF…' : 'Export PDF'} <span aria-hidden="true">↓</span>
        </button>
      </div>
      {exportError && <p className="arena-error" role="alert">{exportError}</p>}
      <p className="arena-help">Illustrative USD. Panel cost and profit are median estimates. {researchMode === 'web' ? 'Web search results were available to the panel.' : 'Research used the pitch and model knowledge.'}</p>
      <Finance investment={summary.totalInvestment} cost={summary.estimatedTotalCost} earnings={summary.smoothCaseEarnings} />
      <div className="arena-note-grid">
        <Notes label="Pros" entries={summary.pros} />
        <Notes label="Cons" entries={summary.cons} />
        <Notes label="Flaws and risks" entries={summary.flaws} />
      </div>
    </div>
    <div className="arena-decisions">
      <div className="arena-panel-head">
        <div><h3>Agent verdicts</h3><p>Open an investor’s file to see their evidence and assumptions.</p></div>
      </div>
      {agents.map((evaluation) => {
        const agent = AGENTS.find(({ id }) => id === evaluation.id);
        return (
          <details className="arena-details arena-agent-decision" key={evaluation.id}>
            <summary>
              <span><strong>{agent.name}</strong><small>{agent.role}</small></span>
              <span className={evaluation.verdict === 'Invest' ? 'arena-invest' : ''}>{evaluation.verdict}</span>
              <span>{dollars.format(evaluation.investmentAmount)}</span>
            </summary>
            <div className="arena-agent-body">
              <p className="arena-model-name">{evaluation.model}</p>
              <h4>Research findings</h4>
              <ul className="arena-findings">
                {evaluation.research.findings.map(({ area, tag, text, source }, index) => (
                  <li key={index}>
                    {area && <b className="arena-finding-area">{area}</b>}
                    <strong className={'arena-tag arena-tag-' + tags[tag]}>[{tag}]</strong> {text}
                    {source && <> <Source source={source} /></>}
                  </li>
                ))}
              </ul>
              <Notes label="Evidence gaps" entries={evaluation.research.gaps} />
              <h4>Decision rationale</h4>
              <p>{evaluation.rationale}</p>
              <Finance investment={evaluation.investmentAmount} cost={evaluation.estimatedTotalCost} earnings={evaluation.smoothCaseEarnings} />
              <div className="arena-note-grid">
                <Notes label="Pros" entries={evaluation.pros} />
                <Notes label="Cons" entries={evaluation.cons} />
                <Notes label="Flaws and risks" entries={evaluation.flaws} />
              </div>
              <Notes label="Estimate assumptions" entries={evaluation.assumptions} />
            </div>
          </details>
        );
      })}
      <div className="arena-form-actions">
        <button className="arena-action arena-secondary" type="button" onClick={onPitch}>Revise pitch <span aria-hidden="true">↗</span></button>
      </div>
    </div>
  </>;
}

export default function Arena() {
  const heading = useRef(null);
  const credentials = useRef(null);
  const pitchForm = useRef(null);
  const previousStep = useRef('connect');
  const [step, setStep] = useState('connect');
  const [provider, setProvider] = useState('gateway');
  const [checks, setChecks] = useState(idleChecks);
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState(null);
  const [model, setModel] = useState('');
  const [overrides, setOverrides] = useState({});
  const [rotation, setRotation] = useState(0);
  const [pitch, setPitch] = useState({ pitch: '', market: '', capital: '', researchTopic: '' });
  const [result, setResult] = useState(null);
  const [pitchError, setPitchError] = useState('');

  useEffect(() => {
    if (previousStep.current !== step) heading.current.focus();
    previousStep.current = step;
  }, [step]);

  function resetConnection() {
    credentials.current = null;
    setChecks(idleChecks);
    setCatalog(null);
    setModel('');
    setOverrides({});
  }

  async function testConnection(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    delete fields.provider;
    for (const name of ['baseUrl', 'region', 'project', 'location', 'deployment']) {
      if (name in fields) fields[name] = fields[name].trim();
    }
    if (!fields.sessionToken) delete fields.sessionToken;
    if (!fields.deployment) delete fields.deployment;
    const connection = { type: provider, ...fields };
    resetConnection();
    setBusy(true);
    setChecks({
      health: { message: 'Testing connection…', tone: 'pending' },
      models: { message: 'Scanning models…', tone: 'pending' },
    });

    async function check(path, update) {
      try {
        const data = await api(path, { connection });
        const message = update(data);
        setChecks((current) => ({ ...current, [path]: { message, tone: 'success' } }));
        return data;
      } catch (error) {
        setChecks((current) => ({ ...current, [path]: { message: error.message, tone: 'error' } }));
        return null;
      }
    }

    try {
      const [health, discovered] = await Promise.all([
        check('health', ({ ok, latencyMs, verification }) => {
          if (!ok || !Number.isFinite(latencyMs)) throw new Error('The server returned an invalid connection status.');
          if (verification === 'model-access') return 'Key verified · ' + latencyMs + ' ms · Inference untested';
          return 'Connected · ' + latencyMs + ' ms';
        }),
        check('models', ({ models, suggestedModel, publicCatalog }) => {
          if (!Array.isArray(models) || !models.every((entry) => typeof entry?.id === 'string' && typeof entry.name === 'string') ||
              !models.some((entry) => entry.id === suggestedModel)) throw new Error('No usable models were found.');
          const free = models.filter((entry) => entry.free).length;
          return models.length + (publicCatalog ? ' listed · ' : ' available · ') + free + ' marked free';
        }),
      ]);
      if (health && discovered) {
        credentials.current = connection;
        setCatalog(discovered);
        setModel(discovered.suggestedModel);
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitPitch(event) {
    event.preventDefault();
    const draft = readPitch(event.currentTarget);
    setPitch(draft);
    setPitchError('');
    if (draft.pitch.length < 20) {
      setPitchError('Give the investors a little more to work with. A pitch needs at least 20 characters.');
      return;
    }
    if (!credentials.current || !model) {
      setPitchError('Test your connection before submitting a pitch.');
      return;
    }
    setBusy(true);
    try {
      const report = await api('evaluate', {
        connection: credentials.current, model, overrides,
        ...Object.fromEntries(Object.entries(draft).filter(([, value]) => value)),
      });
      setResult(report);
      setStep('result');
    } catch (error) {
      setPitchError(error.message);
    } finally {
      setBusy(false);
    }
  }

  function changeProvider(next) {
    if (provider === next) return;
    setProvider(next);
  }

  const modelReady = !!catalog && !!model;
  return (
    <section className="ink-arena" id="arena" aria-labelledby="arena-heading">
      <div className="wrap arena-wrap">
        <ol className="arena-steps" aria-label="Pitch progress">
          {Object.entries(steps).map(([id, label]) => (
            <li aria-current={step === id ? 'step' : undefined} key={id}>{label}</li>
          ))}
        </ol>
        <header className="arena-head">
          <div>
            <h2 id="arena-heading" ref={heading} tabIndex={-1}>
              {step === 'connect' ? 'Connect a model' : step === 'pitch' ? 'The pitch room' : 'The decision memo'}
            </h2>
            <p>{step === 'connect'
              ? 'Choose the provider that will power your investment panel.'
              : step === 'pitch'
                ? 'You have the floor. Tell the panel what you’re building.'
                : 'Six independent verdicts, with the assumptions behind each one.'}</p>
          </div>
          {step === 'pitch' && (
            <button type="button" className="arena-action arena-secondary" disabled={busy} onClick={() => {
              setPitch(readPitch(pitchForm.current));
              setPitchError('');
              resetConnection();
              setStep('connect');
            }}>Change connection</button>
          )}
        </header>

        {step === 'connect' && (
          <div className="arena-connect-grid">
            <form className="arena-box" method="post" action="/api/v1/health" onSubmit={testConnection} onChange={resetConnection}>
              <fieldset disabled={busy}>
                <legend>Connection Type</legend>
                <div className="arena-providers">
                  {Object.entries(providers).map(([id, name]) => (
                    <label key={id}>
                      <input type="radio" name="provider" value={id} checked={provider === id} onChange={() => changeProvider(id)} />
                      <span>{name}</span>
                    </label>
                  ))}
                </div>
                <div className="arena-fields" key={provider}>
                  <ProviderFields provider={provider} />
                </div>
                <p className="arena-help">Credentials are used for your requests in this tab and cleared when you leave or change connections.</p>
                <div className="arena-form-actions">
                  <button type="submit" className="arena-action arena-secondary">{busy ? 'Testing…' : 'Test Connection'}</button>
                </div>
              </fieldset>
            </form>

            <div className="arena-box arena-connect-status">
              <h3>Connection status</h3>
              <dl className="arena-checks" aria-live="polite">
                <div data-tone={checks.health.tone}><dt>Health and latency</dt><dd>{checks.health.message}</dd></div>
                <div data-tone={checks.models.tone}><dt>Model discovery</dt><dd>{checks.models.message}</dd></div>
              </dl>
              {modelReady && <>
                <PanelModel catalog={catalog} model={model} setModel={setModel} />
                <p className="arena-suggested"><strong>Suggested Model</strong><span>{catalog.models.find(({ id }) => id === catalog.suggestedModel).name}</span></p>
                <details className="arena-details arena-overrides">
                  <summary>Override agent models</summary>
                  <div className="arena-fields">
                    <AgentOverrides catalog={catalog} overrides={overrides} setOverrides={setOverrides} />
                  </div>
                </details>
              </>}
              <button type="button" className="arena-action arena-continue" disabled={!modelReady || busy} onClick={() => setStep('pitch')}>
                Continue <span aria-hidden="true">→</span>
              </button>
            </div>
          </div>
        )}

        {step === 'pitch' && (
          <div className="arena-pitch-grid">
            <Panel rotation={rotation} setRotation={setRotation} />
            <form className="arena-box arena-pitch-form" method="post" action="/api/v1/evaluate" ref={pitchForm} onSubmit={submitPitch}>
              <fieldset disabled={busy}>
                <legend>Your pitch</legend>
                <label className="arena-field">
                  <span>Business idea</span>
                  <textarea name="pitch" rows={5} required minLength={20} maxLength={6000} defaultValue={pitch.pitch}
                    placeholder="I’m building… My customers are… We make money when…" />
                </label>
                <details className="arena-details arena-context" open={pitch.market || pitch.capital || pitch.researchTopic ? true : undefined}>
                  <summary>Add context or a public research topic</summary>
                  <div className="arena-fields">
                    <label className="arena-field">
                      <span>Market context (optional)</span>
                      <textarea name="market" rows={2} maxLength={1200} defaultValue={pitch.market} />
                    </label>
                    <label className="arena-field">
                      <span>Capital context (optional)</span>
                      <textarea name="capital" rows={2} maxLength={500} defaultValue={pitch.capital} />
                    </label>
                    <label className="arena-field">
                      <span>Public research topic (optional)</span>
                      <input type="text" name="researchTopic" maxLength={160} defaultValue={pitch.researchTopic} aria-describedby="research-topic-help" />
                      <small className="arena-help" id="research-topic-help">Only this topic goes to the search service when search is configured.</small>
                    </label>
                  </div>
                </details>
                <details className="arena-details arena-overrides">
                  <summary>Adjust panel models</summary>
                  <div className="arena-fields">
                    <PanelModel catalog={catalog} model={model} setModel={setModel} />
                    <AgentOverrides catalog={catalog} overrides={overrides} setOverrides={setOverrides} />
                  </div>
                </details>
                {pitchError && <p className="arena-error" role="alert">{pitchError}</p>}
                <div className="arena-form-actions">
                  <button type="submit" className="arena-action">
                    {busy ? 'Reviewing pitch…' : 'Submit pitch'} <span aria-hidden="true">→</span>
                  </button>
                </div>
              </fieldset>
              <p className="arena-help" role="status" aria-live="polite">
                {busy ? 'Six agents are researching the pitch. Verdicts follow the research pass.' : 'Your pitch goes to the provider you connected.'}
              </p>
            </form>
          </div>
        )}

        {step === 'result' && (
          <Results
            result={result} pitch={pitch}
            onPitch={() => { setPitchError(''); setStep('pitch'); }}
          />
        )}
      </div>
    </section>
  );
}
