import tls from 'node:tls';
import {Agent, EnvHttpProxyAgent} from 'undici';

export function createYandexFetch(env = process.env) {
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
  let dispatcher;
  if (httpProxy || httpsProxy) {
    try {
      dispatcher = new EnvHttpProxyAgent({httpProxy, httpsProxy, noProxy, connect, requestTls: connect, proxyTls: connect});
    } catch {
      // An exception from URL parsing can include a proxy password.
      throw new Error('Проверьте адрес прокси в HTTPS_PROXY или HTTP_PROXY. Ожидается URL с http:// или https://.');
    }
  } else {
    dispatcher = new Agent({connect});
  }
  // Only the Node planner uses this dispatcher. Each invocation forwards its one original POST.
  return (url, options) => fetch(url, {...options, dispatcher});
}
