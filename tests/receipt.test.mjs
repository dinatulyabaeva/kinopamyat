import {test} from 'node:test';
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
  assert.equal(aliceRunReceipt({...reply, trace:reply.trace.slice(0,1)}), null);
  assert.equal(aliceRunReceipt({...reply,metrics:{...reply.metrics,model:'Qwen'}}), null);
});
