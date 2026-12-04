import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {createYandexFetch} from '../model/yandex-transport.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('Yandex HTTPS transport uses its configured proxy and never forwards the model key to CONNECT', async t => {
  const proxy = createServer();
  const connects = [];
  proxy.on('connect', (request, socket) => {
    connects.push({host: request.url, auth: request.headers.authorization});
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
  const address = await listen(t, proxy);
  for (const env of [{HTTPS_PROXY: address}, {HTTP_PROXY: address}]) {
    const send = createYandexFetch(env);
    await assert.rejects(send('https://ai.api.cloud.yandex.net/v1/responses', {
      method: 'POST', headers: {Authorization: 'Api-Key test-only'}, body: '{}', signal: AbortSignal.timeout(3000)
    }));
  }
  assert.deepEqual(connects, Array.from({length: 2}, () => ({host: 'ai.api.cloud.yandex.net:443', auth: undefined})));
});

test('NO_PROXY sends the original body directly and returns the upstream status', async t => {
  const posts = [];
  const origin = await listen(t, createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    posts.push([req.method, req.url, body]);
    res.writeHead(401).end('test response');
  }));
  const send = createYandexFetch({HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1'});
  const response = await send(origin + '/v1/responses', {method: 'POST', body: 'query', signal: AbortSignal.timeout(3000)});
  assert.equal(response.status, 401);
  assert.equal(await response.text(), 'test response');
  assert.deepEqual(posts, [['POST', '/v1/responses', 'query']]);
});
