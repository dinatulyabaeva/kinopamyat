import {YANDEX_SUBSCRIPTION_ENDPOINT, YANDEX_USAGE_ENDPOINT} from '../model/yandex.mjs';

const endpoints = [
  ['usage', new URL('models', YANDEX_USAGE_ENDPOINT).href],
  ['subscription', new URL('models', YANDEX_SUBSCRIPTION_ENDPOINT).href]
];

async function probe(mode, url, fetchImpl) {
  const start = Date.now();
  const signal = AbortSignal.timeout(12000);
  let httpStatus = null;
  let outcome;
  try {
    const response = await fetchImpl(url, {method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal});
    httpStatus = response.status;
    outcome = 'http_response';
    await response.body?.cancel().catch(() => {});
  } catch (error) {
    const timedOut = signal.aborted || error?.name === 'TimeoutError' || error?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT';
    outcome = timedOut ? 'timeout' : 'no_http_response';
  }
  return {mode, url, outcome, httpStatus, elapsedMs: Date.now() - start};
}

export function createAiStudioHealth(source, fetchImpl) {
  let inFlight;
  let latest;
  let expiresAt = 0;
  async function measure() {
    const checkedAt = new Date().toISOString();
    const results = await Promise.all(endpoints.map(([mode, url]) => probe(mode, url, fetchImpl)));
    latest = {source, checkedAt, check: 'unauthenticated_http_reachability', results};
    expiresAt = Date.now() + 60000;
    return latest;
  }
  return async function handle(request) {
    if (request.method !== 'GET') return new Response(null, {status: 405, headers: {allow: 'GET'}});
    if (Date.now() >= expiresAt && !inFlight) {
      inFlight = measure().finally(() => { inFlight = undefined; });
    }
    return Response.json(await (inFlight ?? latest), {headers: {'cache-control': 'no-store'}});
  };
}
