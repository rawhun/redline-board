import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { Readable } from 'node:stream';
import { POST as evaluate } from '../app/api/v1/evaluate/route.js';
import { GET as serviceHealth, POST as connectionHealth } from '../app/api/v1/health/route.js';
import { POST as models } from '../app/api/v1/models/route.js';
import { handle } from '../lib/http.js';
import { z } from 'zod';

const connection = { type: 'gateway', baseUrl: 'https://api.openai.com/v1', authScheme: 'bearer', apiKey: 'test-credential' };
const originalPitch = 'I am building scheduling software for independent repair shops.';
const areas = ['Claims', 'Business domain', 'Market mechanics', 'Feasibility', 'Unit economics', 'Failure risks'];
const post = (body) => new Request('http://localhost/api/v1/test', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const output = (value) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });

function research() {
  return {
    findings: areas.map((area, index) => ({ area, tag: index < 2 ? 'Fact' : 'Estimate', text: `A ${area} assessment.`, sourceId: index === 0 ? 1 : null })),
    gaps: ['Interview five repair-shop owners.'],
  };
}

test('validates bodies and reports liveness, latency, and a free recommendation', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { id: 'paid', pricing: { input: '0.0005', output: '0.001' } },
    { id: 'free', pricing: { prompt: '0', completion: '0' } },
    { id: 'unknown' },
  ] }));
  assert.deepEqual(await serviceHealth().json(), { ok: true, version: 'v1' });
  const healthy = await connectionHealth(post({ connection }));
  assert.equal(healthy.headers.get('cache-control'), 'no-store');
  assert.equal((await healthy.json()).ok, true);
  const result = await models(post({ connection }));
  assert.equal(result.status, 200);
  const available = await result.json();
  assert.equal(available.suggestedModel, 'free');
  assert.equal(available.models.find(({ id }) => id === 'unknown').free, null);
  assert.equal((await models(post({ connection: { ...connection, apiKey: '' } }))).status, 400);
  assert.equal((await models(post({ value: 'x'.repeat(33_000) }))).status, 413);
  assert.equal((await models(new Request('http://localhost', { method: 'POST', body: '{}' }))).status, 415);
  assert.equal((await evaluate(post({ connection, model: 'free', pitch: 'too short' }))).status, 400);
});

test('closes a stalled request body at the handler deadline', async () => {
  let cancelled = false;
  const incoming = new Request('http://localhost', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, duplex: 'half',
    body: new ReadableStream({ start() {}, cancel() { cancelled = true; } }),
  });
  const keepAlive = setInterval(() => {}, 250);
  try {
    const result = await handle(incoming, z.object({}), () => assert.fail('should never run'), 30);
    assert.equal(result.status, 504);
    assert.equal(cancelled, true);
  } finally {
    clearInterval(keepAlive);
  }
});

test('finishes every parallel research pass before any verdict and checks evidence provenance', async (t) => {
  const savedKey = process.env.BRAVE_SEARCH_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'test-search';
  t.after(() => {
    if (savedKey === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = savedKey;
  });
  let completed = 0;
  let active = 0;
  let highWater = 0;
  let decisions = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://api.search.brave.com')) {
      assert.equal(new URL(url).searchParams.get('q'), 'repair shop scheduling');
      assert.ok(!String(url).includes(originalPitch));
      return Response.json({ web: { results: [{ url: 'https://example.org/research', title: 'Repair shop survey', description: 'Appointment market overview.' }] } });
    }
    if (!options.body) return Response.json({ data: [] });
    assert.equal(options.headers.authorization, 'Bearer test-credential');
    const body = JSON.parse(options.body);
    assert.ok(!JSON.stringify(body).includes('test-credential'));
    const [system, data] = body.messages;
    if (system.content.includes('Research pass only')) {
      active++;
      highWater = Math.max(highWater, active);
      if (system.content.includes('Mira Vale')) assert.equal(body.model, 'override');
      assert.equal(JSON.parse(data.content).evidence.length, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      completed++;
      return output(research());
    }
    assert.equal(completed, 6);
    const { findings } = JSON.parse(data.content).research;
    assert.equal(findings[0].tag, 'Fact');
    assert.deepEqual([findings[1].tag, findings[1].source], ['Research/Inference', 'https://example.org/research']);
    assert.equal(findings[2].tag, 'Unverified');
    const index = decisions++;
    return output({
      verdict: index < 2 ? 'Invest' : 'Pass', investmentAmount: index < 2 ? 25_000 : 0,
      estimatedTotalCost: index * 1000, smoothCaseEarnings: index * 1000 - 3000,
      rationale: 'Demand is plausible but the sales cycle needs evidence.',
      assumptions: ['Six shops in the pilot.'], pros: ['A specific buyer.'], cons: ['Manual onboarding.'], flaws: ['No price test.'],
    });
  });
  const result = await evaluate(post({
    connection, model: 'default', overrides: { mira: 'override' }, pitch: originalPitch,
    researchTopic: 'repair shop scheduling',
  }));
  const report = await result.json();
  assert.equal(result.status, 200, JSON.stringify(report));
  assert.equal(highWater, 6);
  assert.equal(report.agents.length, 6);
  assert.equal(report.researchMode, 'web');
  assert.deepEqual(report.summary, {
    pros: ['A specific buyer.'], cons: ['Manual onboarding.'], flaws: ['No price test.'],
    investCount: 2, passCount: 4, totalInvestment: 50_000, estimatedTotalCost: 2500, smoothCaseEarnings: -500,
  });
});

test('fails closed when one research pass returns malformed data', async (t) => {
  let verdictCalls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const [{ content }] = JSON.parse(options.body).messages;
    if (!content.includes('Research pass only')) verdictCalls++;
    return output(content.includes('Ren Ito') ? { credential: 'never echo this' } : research());
  });
  const result = await evaluate(post({ connection, model: 'default', pitch: originalPitch }));
  assert.equal(result.status, 502);
  assert.match((await result.json()).error, /Ren Ito research pass/);
  assert.equal(verdictCalls, 0);
});

test('limits FreeModel to three active calls and preserves the research barrier', async (t) => {
  let active = 0;
  let highWater = 0;
  let researchCompleted = 0;
  let verdictCompleted = 0;
  t.mock.method(https, 'request', (_url, _options, callback) => {
    const request = new EventEmitter();
    request.end = (input) => {
      const { messages } = JSON.parse(input);
      const isResearch = messages[0].content.includes('Research pass only');
      if (!isResearch) assert.equal(researchCompleted, 6);
      active++;
      highWater = Math.max(active, highWater);
      setTimeout(async () => {
        active--;
        if (isResearch) researchCompleted++;
        else verdictCompleted++;
        const data = isResearch ? research() : {
          verdict: 'Pass', investmentAmount: 0, estimatedTotalCost: 4000, smoothCaseEarnings: 1250,
          rationale: 'Price and demand need verification.',
          assumptions: ['Two repair shops.'], pros: ['A reachable buyer.'],
          cons: ['High onboarding effort.'], flaws: ['No retention evidence.'],
        };
        const response = Readable.from([Buffer.from(await output(data).text())]);
        response.statusCode = 200;
        callback(response);
      }, 10);
    };
    return request;
  });
  const result = await evaluate(post({
    connection: { ...connection, baseUrl: 'https://freemodel.in/v1', apiKey: 'fm_fixture_key_for_tests' },
    model: 'gpt-6-luna', pitch: originalPitch,
  }));
  assert.equal(result.status, 200, JSON.stringify(await result.json()));
  assert.equal(highWater, 3);
  assert.equal(verdictCompleted, 6);
});
