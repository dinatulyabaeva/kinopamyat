import {lookup as systemLookup} from 'node:dns';
import tls from 'node:tls';
import {Agent, EnvHttpProxyAgent, buildConnector} from 'undici';
import {YANDEX_SUBSCRIPTION_ENDPOINT, YANDEX_USAGE_ENDPOINT} from './yandex.mjs';

const modelHosts = new Set([YANDEX_SUBSCRIPTION_ENDPOINT, YANDEX_USAGE_ENDPOINT].map(url => new URL(url).hostname));

function renderLookup(lookup) {
  return (hostname, options, callback) => {
    if (!options.all || !modelHosts.has(hostname)) return lookup(hostname, options, callback);
    lookup(hostname, options, (error, addresses) => {
      if (error) return callback(error);
      // With one AAAA and one A, Node tries the first family for a short interval
      // and gives the last address the remaining connect budget. Try IPv6 first
      // so unavailable IPv6 advances to IPv4 without cutting a pending IPv4 dial short.
      callback(null, [...addresses].sort((a, b) => b.family - a.family));
    });
  };
}

export function createYandexFetch(env = process.env, {lookup = systemLookup} = {}) {
  // Keep TLS verification and the operator's extra CAs on direct and tunnelled connections.
  const connect = {autoSelectFamily: true, rejectUnauthorized: true};
  if (typeof tls.getCACertificates === 'function') {
    connect.ca = [...new Set([
      ...tls.getCACertificates('default'), ...tls.rootCertificates, ...tls.getCACertificates('system')
    ])];
  }
  const httpProxy = env.http_proxy ?? env.HTTP_PROXY ?? '';
  const httpsProxy = env.https_proxy ?? env.HTTPS_PROXY ?? '';
  const noProxy = env.no_proxy ?? env.NO_PROXY ?? '';
  // A custom connector is used only on direct routes, including NO_PROXY.
  // EnvHttpProxyAgent uses proxyTls and requestTls on its tunnelling routes.
  const directConnect = env.RENDER === 'true'
    ? buildConnector({...connect, lookup:renderLookup(lookup), autoSelectFamilyAttemptTimeout:3000})
    : connect;
  let dispatcher;
  if (httpProxy || httpsProxy) {
    try {
      dispatcher = new EnvHttpProxyAgent({httpProxy, httpsProxy, noProxy, connect:directConnect, requestTls:connect, proxyTls:connect});
    } catch {
      // An exception from URL parsing can include a proxy password.
      throw new Error('Проверьте адрес прокси в HTTPS_PROXY или HTTP_PROXY. Ожидается URL с http:// или https://.');
    }
  } else {
    dispatcher = new Agent({connect:directConnect});
  }
  // Only the Node planner uses this dispatcher. Each invocation forwards its one original POST.
  return (url, options) => fetch(url, {...options, dispatcher});
}
