import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {createYandexFetch} from '../model/yandex-transport.mjs';

const host = 'ai.api.cloud.yandex.net';

async function listen(t, server, address, port = 0) {
  const ready = once(server, 'listening');
  server.listen(port, address);
  await ready;
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return server.address().port;
}

function localLookup(addresses) {
  return (hostname, options, callback) => {
    assert.equal(hostname, host);
    assert.equal(options.all, true);
    queueMicrotask(() => callback(null, addresses));
  };
}

test('Render direct and NO_PROXY routes can reach the second A record with just one POST', async t => {
  const requests = [];
  const ipv4 = createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    requests.push([req.method, req.headers.host, input]);
    res.end('IPv4');
  });
  const port = await listen(t, ipv4, '127.0.0.1');
  const lookup = localLookup([
    {address: '127.0.0.2', family: 4}, // no listener
    {address: '::1', family: 6},        // no IPv6 listener at this port
    {address: '127.0.0.1', family: 4}
  ]);
  const authority = host + ':' + port;
  for (const proxy of [{}, {HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: host}]) {
    const send = createYandexFetch({RENDER: 'true', ...proxy}, {lookup});
    const reply = await send('http://' + authority + '/v1/responses', {
      method: 'POST', body: 'fixture', signal: AbortSignal.timeout(5000)
    });
    assert.equal(await reply.text(), 'IPv4');
  }
  assert.deepEqual(requests, [['POST', authority, 'fixture'], ['POST', authority, 'fixture']]);
});

test('Render retains working IPv6 for both mixed and IPv6-only DNS answers', async t => {
  const port = await listen(t, createServer((_req, res) => res.end('IPv4')), '127.0.0.1');
  try {
    await listen(t, createServer((_req, res) => res.end('IPv6')), '::1', port);
  } catch (error) {
    if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) throw error;
    t.skip('IPv6 loopback unavailable');
    return;
  }
  const v6 = {address:'::1', family:6};
  for (const records of [[{address:'127.0.0.1', family:4}, v6], [v6]]) {
    const send = createYandexFetch({RENDER:'true'}, {lookup:localLookup(records)});
    const reply = await send('http://' + host + ':' + port + '/v1/models', {signal:AbortSignal.timeout(3000)});
    assert.equal(await reply.text(), 'IPv6');
  }
});

test('Render leaves endpoint name resolution to the proxy on tunneled HTTPS', async t => {
  const targets = [];
  const proxy = createServer();
  proxy.on('connect', (req, socket) => {
    targets.push(req.url);
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  const port = await listen(t, proxy, '127.0.0.1');
  let lookups = 0;
  const send = createYandexFetch({RENDER:'true', HTTPS_PROXY:'http://127.0.0.1:' + port}, {
    lookup: () => { lookups++; throw Error('Unexpected direct connection'); }
  });
  await assert.rejects(send('https://' + host + '/v1/models', {signal:AbortSignal.timeout(3000)}));
  assert.deepEqual(targets, [host + ':443']);
  assert.equal(lookups, 0);
});
