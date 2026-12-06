import assert from 'node:assert/strict';
import test from 'node:test';
import {makeRouter} from '../site/router.mjs';

const healthUrl = 'https://service.example/health/ai-studio';
function worker(reachabilityFetch) {
  return makeRouter({catalog: [], hostedIdentity: true, read: async () => null, reachabilityFetch});
}

test('Worker tests only the fixed model-list addresses without caller or server credentials', async () => {
  const calls = [];
  const route = worker(async (url, options) => {
    calls.push({url, options});
    return new Response('private upstream message', {status: 401});
  });
  const request = new Request(healthUrl + '?url=https://other.example', {
    headers: {authorization: 'Basic private fixture', cookie: 'session=private'}
  });
  const response = await route(request, {LLM_API_KEY: 'secret fixture'});
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const info = await response.json();
  assert.equal(info.source, 'site-worker');
  assert.equal(info.check, 'unauthenticated_http_reachability');
  assert.ok(Number.isFinite(Date.parse(info.checkedAt)));
  assert.deepEqual(calls.map(call => call.url), [
    'https://ai.api.cloud.yandex.net/v1/models', 'https://apps.ai.api.cloud.yandex.net/v1/models'
  ]);
  for (const {options} of calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, undefined);
    assert.equal(options.cache, undefined);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.body, undefined);
    assert.equal(options.headers, undefined);
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.deepEqual(info.results.map(({mode, outcome, httpStatus}) => [mode, outcome, httpStatus]), [
    ['usage', 'http_response', 401], ['subscription', 'http_response', 401]
  ]);
  assert.doesNotMatch(JSON.stringify(info), /private|fixture/);
});

test('Worker rejects other methods and reports timeouts and network failures independently', async () => {
  let calls = 0;
  const route = worker(async (url) => {
    calls++;
    if (url.includes('//apps.')) throw new Error('private proxy URL');
    throw new DOMException('private network details', 'TimeoutError');
  });
  const blocked = await route(new Request(healthUrl, {method: 'POST', body: 'ignored'}));
  assert.equal(blocked.status, 405);
  assert.equal(blocked.headers.get('allow'), 'GET');
  assert.equal(calls, 0);
  const result = await (await route(new Request(healthUrl))).json();
  assert.deepEqual(result.results.map(({outcome, httpStatus}) => [outcome, httpStatus]), [
    ['timeout', null], ['no_http_response', null]
  ]);
  assert.deepEqual(result.results.map(probe => probe.errorKind), ['timeout', 'network_error']);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('concurrent and repeated requests share measurements until the per-instance cache expires', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const gate = Promise.withResolvers();
  const route = worker(async () => {
    calls++;
    await gate.promise;
    return new Response(null, {status: 403});
  });
  const request = () => route(new Request(healthUrl)).then(reply => reply.json());
  const pair = [request(), request()];
  assert.equal(calls, 2);
  gate.resolve();
  const [first, concurrent] = await Promise.all(pair);
  assert.deepEqual(concurrent, first);
  assert.deepEqual(await request(), first);
  assert.equal(calls, 2);
  now += 61000;
  await request();
  assert.equal(calls, 4);
});
