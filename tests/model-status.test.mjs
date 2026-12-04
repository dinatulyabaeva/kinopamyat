import test from 'node:test';
import assert from 'node:assert/strict';
import {getModelInfo, getPlanner} from '../model/planner.mjs';
import {runTurn} from '../backend/agent.mjs';

test('a failed model status check stays distinguishable from an unconfigured server and can be retried', async t => {
  const responses = [
    new Response('<html>Bad gateway</html>', {status:502}),
    Response.json({error:'Проверьте настройки AI Studio.'}, {status:503}),
    Response.json({}),
    Response.json({serverAvailable:false}),
    Response.json({serverAvailable:true, serverModel:'aliceai-llm-flash'})
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/model');
    assert.equal(options.cache, 'no-store');
    return responses.shift();
  });
  await assert.rejects(getModelInfo(), /HTTP 502/);
  await assert.rejects(getModelInfo(), /настройки AI Studio/);
  await assert.rejects(getModelInfo(), /статус/);
  assert.equal((await getModelInfo()).serverAvailable, false);
  assert.equal((await getModelInfo()).serverModel, 'aliceai-llm-flash');
});

test('expired website login and provider errors reach the search result without a substitute model call', async t => {
  const quota = 'Исчерпан локальный лимит запросов Alice AI Flash для этого запуска.';
  const responses = [
    new Response('Требуется вход.', {status:401}),
    Response.json({error:quota, code:'local_limit'}, {status:429})
  ];
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/plan');
    return responses.shift();
  });
  const planner = await getPlanner({provider:'server'});
  const run = () => runTurn({message:'Ищу сериал', planner, mcpUrl:'http://demo.test/api/mcp'});
  const first = await run();
  assert.equal(first.status, 'error');
  assert.match(first.message, /войдите с учётными данными сервиса/);
  const second = await run();
  assert.equal(second.status, 'error');
  assert.equal(second.message, quota);
  assert.equal(fetchMock.mock.callCount(), 2);
});
