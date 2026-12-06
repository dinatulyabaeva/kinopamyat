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
  let errorKind;
  try {
    const response = await fetchImpl(url, {method: 'GET', redirect: 'manual', signal});
    httpStatus = response.status;
    outcome = 'http_response';
    await response.body?.cancel().catch(() => {});
  } catch (error) {
    const timedOut = signal.aborted || error?.name === 'TimeoutError' || error?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT';
    outcome = timedOut ? 'timeout' : 'no_http_response';
    // The runtime may reject a RequestInit option before attempting any network I/O.
    // Return only a fixed category; raw transport messages can include proxy details.
    const message = String(error?.message ?? '');
    if (timedOut) errorKind = 'timeout';
    else if (/illegal invocation|incorrect .this./i.test(message)) errorKind = 'fetch_binding';
    else if (/not (implemented|supported)|unsupported|invalid.*(redirect|cache)/i.test(message)) errorKind = 'request_option';
    else if (/prohibit|blocked|not allowed|not permitted/i.test(message)) errorKind = 'outbound_denied';
    else if (error?.name === 'TypeError') errorKind = 'fetch_error';
    else errorKind = 'network_error';
  }
  return {mode, url, outcome, httpStatus, elapsedMs: Date.now() - start, ...(errorKind ? {errorKind} : {})};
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
