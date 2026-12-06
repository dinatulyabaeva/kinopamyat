import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {runTurn} from '../backend/agent.mjs';
import {createMcpHandler} from '../backend/mcp.mjs';
import assert from 'node:assert/strict';
import {aliceRunReceipt} from '../ui/model-receipt.mjs';

test('an Alice run exports observed usage and MCP names without query or catalog text', () => {
  const reply = {
    status:'results', cards:[{title:'private title'}],
    metrics:{model:'aliceai-llm-flash',model_calls:1,input_tokens:null,output_tokens:8,latency_ms:111},
    trace:[
      {method:'model/plan',name:'aliceai-llm-flash',params:{message:'private text'},result:{filters:{}}},
      {method:'tools/call',name:'search_catalog',result:{structuredContent:{private:true}}},
      {method:'tools/call',name:'get_cards',result:{structuredContent:{}}}
    ]
  };
  const receipt = aliceRunReceipt(reply, new Date('2026-11-29T00:00:00Z'));
  assert.deepEqual(receipt.mcpTools, ['search_catalog','get_cards']);
  assert.equal(receipt.outputTokens, 8);
  assert.equal(receipt.inputTokens, null);
  assert.equal(JSON.stringify(receipt).includes('private'), false);
  assert.equal(aliceRunReceipt({...reply, status:'error'}), null);
  assert.equal(aliceRunReceipt({...reply, trace:reply.trace.slice(1)}), null);
  const failedPlan = {...reply.trace[0], result: {error:'provider failure'}};
  assert.equal(aliceRunReceipt({...reply, trace: [failedPlan, ...reply.trace.slice(1)]}), null);
  for (const calls of [0, undefined, NaN]) {
    assert.equal(aliceRunReceipt({...reply,metrics:{...reply.metrics,model_calls:calls}}), null);
  }
  assert.equal(aliceRunReceipt({...reply,metrics:{...reply.metrics,model:'Qwen'}}), null);
});

test('watch follow-ups export only the calls performed on this turn, including clarification before a search', async () => {
  const read = name => readFile(new URL('../data/' + name + '.json', import.meta.url), 'utf8').then(JSON.parse);
  const [cards, watchOffers] = await Promise.all([read('watch-catalog'), read('watch-offers')]);
  const serveMcp = createMcpHandler(cards, {watchCatalog: cards, watchOffers});
  const turn = (message, state) => runTurn({
    message, state, mode: 'agent', watch: true, mcpUrl: 'https://site.example/api/mcp',
    fetchImpl: (url, options) => serveMcp(new Request(url, options)),
    planner: async () => ({model: 'aliceai-llm-flash', filters: {}, usage: {input_tokens: 3, output_tokens: 2}})
  });

  const unclear = await turn('Где смотреть «Бриллиантовая рука» на неизвестной площадке?');
  assert.equal(unclear.status, 'clarify');
  assert.deepEqual(aliceRunReceipt(unclear)?.mcpTools, []);

  const first = await turn('Где бесплатно посмотреть фильм «Бриллиантовая рука» в HD?');
  assert.equal(first.status, 'results');
  assert.deepEqual(aliceRunReceipt(first)?.mcpTools, ['search_catalog', 'get_cards', 'get_watch_offers']);
  const followUp = await turn('А у первого есть русские субтитры?', first.state);
  assert.equal(followUp.status, 'results');
  assert.deepEqual(aliceRunReceipt(followUp)?.mcpTools, ['get_cards', 'get_watch_offers']);
});
