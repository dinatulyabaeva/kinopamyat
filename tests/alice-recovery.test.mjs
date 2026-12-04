import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runTurn} from '../backend/agent.mjs';
import {createMcpHandler} from '../backend/mcp.mjs';
import {getPlanner} from '../model/planner.mjs';
import {aliceRunReceipt} from '../ui/model-receipt.mjs';

const message = 'Где бесплатно посмотреть фильм «Бриллиантовая рука» в HD?';
const read = async file => JSON.parse(await readFile(new URL('../data/' + file, import.meta.url)));
const watchCatalog = await read('watch-catalog.json');
const handler = createMcpHandler(watchCatalog, {watchCatalog, watchOffers: await read('watch-offers.json')});
const mcp = {
  mcpUrl:'http://fixture/api/mcp',
  fetchImpl:(url, init) => handler(new Request(url, init))
};

test('a viewer can replay the timed-out Alice watch query through MCP with its previous conditions', async t => {
  const previous = await runTurn({...mcp, mode:'rules', message:'Где смотреть «Бриллиантовую руку» на RUTUBE?'});
  assert.equal(previous.state.watch.provider, 'RUTUBE');
  const calls = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/plan');
    assert.equal(JSON.parse(init.body).message, message);
    return Response.json({error:'Истекло время ожидания AI Studio.', code:'timeout'}, {status:504});
  });
  const planner = await getPlanner({provider:'server'});
  const failed = await runTurn({...mcp, message, mode:'agent', state:previous.state, planner});
  assert.equal(failed.status, 'error');
  assert.equal(failed.canSearchByRules, true);
  assert.equal(failed.trace.length, 0);
  assert.equal(failed.state.turn, previous.state.turn);
  assert.equal(aliceRunReceipt(failed), null);

  const replay = await runTurn({...mcp, message, mode:'rules', state:failed.state});
  assert.equal(replay.status, 'results');
  assert.equal(replay.metrics.model_mode, 'rules');
  assert.equal(replay.metrics.model_calls, 0);
  assert.equal(aliceRunReceipt(replay), null);
  assert.equal(replay.state.turn, previous.state.turn + 1);
  assert.equal(replay.state.watch.free, true);
  assert.equal(replay.state.watch.minHeight, 720);
  assert.equal(replay.state.watch.provider, 'RUTUBE');
  assert.equal(replay.cards[0].title, 'Бриллиантовая рука');
  assert.equal(replay.cards[0].watch.status, 'match');
  assert.ok(replay.cards[0].watch.offers.length > 0);
  assert.deepEqual(replay.trace.filter(s => s.method === 'tools/call').map(s => s.name),
    ['search_catalog','get_cards','get_watch_offers']);
  assert.equal(calls.mock.callCount(), 1);
});

test('sign-in, provider quota, cancellation and catalogue failures do not suggest an Alice connection recovery', async () => {
  for (const code of ['authentication', 'local_limit', 'invalid_reply']) {
    const planner = async () => { throw Object.assign(new Error('Fixture provider issue'), {code}); };
    const result = await runTurn({...mcp, message, planner});
    assert.equal(result.status, 'error');
    assert.ok(!result.canSearchByRules);
  }
  const cancelled = await runTurn({...mcp, message, signal:AbortSignal.abort(), planner: async () => {
    throw Object.assign(new Error('cancelled'), {name:'AbortError', code:'timeout'});
  }});
  assert.ok(!cancelled.canSearchByRules);
  const broken = await runTurn({...mcp, message, planner:async () => ({filters:{}, model:'aliceai-llm-flash'}),
    fetchImpl:async () => { throw Object.assign(new Error('Disconnected MCP'), {code:'network'}); }});
  assert.equal(broken.status, 'error');
  assert.ok(!broken.canSearchByRules);
});
