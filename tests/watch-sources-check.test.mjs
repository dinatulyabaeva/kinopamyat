import test from 'node:test';
import assert from 'node:assert/strict';
import {auditOffers} from '../scripts/check-watch-sources.mjs';

const offer = {cardId:'w01', provider:'RUTUBE', checkedAt:'2026-11-01',
  url:'https://rutube.ru/video/demo/', source:'https://www.mosfilm.ru/cinema/films/demo/'};

test('default maintenance check is offline; UTC age and calendar validation leave facts untouched', async () => {
  const offers = [offer, ...['2026-10-30','2026-11-32','2026-02-29','2026-12-02',null].map(checkedAt => ({...offer, checkedAt}))];
  const before = structuredClone(offers);
  const report = await auditOffers(offers, {asOf:'2026-12-01', fetchImpl:() => assert.fail('offline')});
  assert.deepEqual(offers, before);
  assert.equal(report.checkedUrls, 0);
  assert.equal(report.rows[0].ageDays, 30);
  assert.equal(report.rows[0].review, 'within_window');
  assert.deepEqual(report.rows.slice(1).map(r => r.issues), [
    ['outdated'], ['invalid_date'], ['invalid_date'], ['invalid_date'], ['invalid_date']
  ]);
});

test('online maintenance checks each allowed URL once, refuses redirected targets and accepts a partial GET', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push([url,options.method]);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal instanceof AbortSignal);
    if (url === offer.source) return new Response(null, {status:302, headers:{location:'https://example.org/redirected'}});
    if (options.method === 'HEAD') return new Response(null, {status:405});
    assert.equal(options.headers.Range, 'bytes=0-0');
    return new Response('x', {status:206});
  };
  const report = await auditOffers([offer, offer], {asOf:'2026-11-15', online:true, fetchImpl});
  assert.equal(report.checkedUrls, 2);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([url]) => [offer.url,offer.source].includes(url)));
  assert.deepEqual(report.http[offer.url], {state:'reachable',status:206});
  assert.deepEqual(report.rows[0].issues, ['page_redirect']);
  assert.equal(report.needsReview, 2);
});

test('only allowlisted tool-owned HTTPS sources can be contacted; provider must match playback URL', async () => {
  const fetchImpl = async url => { assert.equal(url,offer.source); throw new TypeError('offline'); };
  const result = await auditOffers([
    {...offer, url:'http://rutube.ru/video/demo/', source:'https://example.org/unlisted'},
    {...offer, url:offer.source},
    {...offer, provider:'unknown',source:offer.source}
  ], {asOf:'2026-11-15', online:true, fetchImpl});
  assert.equal(result.checkedUrls, 1);
  assert.deepEqual(result.rows[0].issues, ['invalid_platform_url','invalid_source_url']);
  assert.deepEqual(result.rows[1].issues, ['invalid_platform_url','page_network_error']);
  assert.deepEqual(result.http[offer.source], {state:'network_error'});
});

test('temporary throttling and a timeout queue the affected publication for a manual check', async () => {
  const fetchImpl = async url => {
    if (url === offer.source) throw new DOMException('Deadline', 'TimeoutError');
    return new Response(null, {status:429});
  };
  const result = await auditOffers([offer], {asOf:'2026-11-15', online:true, fetchImpl});
  assert.deepEqual(result.http[offer.url], {state:'http_error', status:429});
  assert.deepEqual(result.http[offer.source], {state:'timeout'});
  assert.deepEqual(result.rows[0].issues, ['page_http_error','page_timeout']);
});
