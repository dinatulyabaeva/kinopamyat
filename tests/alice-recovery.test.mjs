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

test('an unusable Alice plan still retrieves Matrix 1999 over MCP with strict filters and one attempt per turn', async t => {
  const publicCatalog = createMcpHandler(await read('wikidata-catalog.json'));
  const calls = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/plan');
    assert.equal(init.method, 'POST');
    return Response.json({error:'План не прошёл проверку', code:'invalid_reply'}, {status:502});
  });
  const planner = await getPlanner({provider:'server'});
  const options = {...mcp, fetchImpl:(url, init) => publicCatalog(new Request(url,init)), planner, plannerModel:'aliceai-llm-flash'};
  const first = await runTurn({...options, message:'Найди фильм «Матрица» 1999 года'});
  assert.equal(first.status, 'results');
  assert.equal(first.planFallback, 'invalid_reply');
  assert.equal(first.metrics.model_calls, 1);
  assert.equal(first.metrics.model, options.plannerModel);
  assert.equal(first.metrics.model_mode, 'rules');
  assert.equal(first.metrics.input_tokens, null);
  assert.equal(first.metrics.output_tokens, null);
  assert.deepEqual(first.cards.map(c=>[c.id,c.title,c.year]), [['wd_Q83495','Матрица',1999]]);
  assert.deepEqual(first.trace.filter(s=>s.method==='tools/call').map(s=>s.name), ['search_catalog','get_cards']);
  assert.deepEqual(first.trace.find(s=>s.method==='model/plan').result, {error:'invalid_reply'});
  assert.equal(aliceRunReceipt(first), null);
  assert.equal(calls.mock.callCount(), 1);

  const follow = await runTurn({...options, state:first.state, message:'Только сериал'});
  assert.equal(follow.status, 'empty');
  assert.equal(follow.planFallback, 'invalid_reply');
  assert.equal(follow.state.query, first.state.query);
  assert.deepEqual([follow.state.filters.kind, follow.state.filters.yearMin, follow.state.filters.yearMax], ['series',1999,1999]);
  assert.equal(follow.metrics.model_calls, 1);
  assert.equal(aliceRunReceipt(follow), null);
  assert.equal(calls.mock.callCount(), 2);
});

test('a rejected Alice plan preserves known usage and exposes a subsequent MCP failure', async () => {
  const planner = async () => { throw Object.assign(new Error('Bad plan'), {
    code:'invalid_reply', usage:{input_tokens:37, output_tokens:null}
  }); };
  planner.model = 'aliceai-llm-flash';
  const previous = await runTurn({...mcp, mode:'rules', message});
  const result = await runTurn({...mcp, state:previous.state, message:'Только на RUTUBE', planner,
    fetchImpl:async () => { throw Error('MCP: HTTP 503'); }});
  assert.equal(result.status, 'error');
  assert.equal(result.planFallback, 'invalid_reply');
  assert.match(result.message, /503/);
  assert.equal(result.state.turn, previous.state.turn);
  assert.equal(result.metrics.input_tokens, 37);
  assert.equal(result.metrics.output_tokens, null);
  assert.equal(result.metrics.model_calls, 1);
  assert.ok(result.trace.some(s => s.result?.error?.includes('503')));
  assert.equal(aliceRunReceipt(result), null);
});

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
  for (const [code, plannerModel] of [['authentication','aliceai-llm-flash'], ['permission','aliceai-llm-flash'],
    ['local_limit','aliceai-llm-flash'], ['invalid_reply','another-model'], ['invalid_reply',undefined]]) {
    const planner = async () => { throw Object.assign(new Error('Fixture provider issue'), {code}); };
    const result = await runTurn({...mcp, message, planner, plannerModel});
    assert.equal(result.status, 'error');
    assert.ok(!result.canSearchByRules);
    assert.equal(result.planFallback, undefined);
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
