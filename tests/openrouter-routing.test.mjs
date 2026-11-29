import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRouter} from '../site/router.mjs';

const origin='https://example.test';
const env={OPENROUTER_SESSION_SECRET:'this_is_a_fixture_with_enough_characters_to_check_routes'};
const make=(options={})=>makeRouter({catalog:[],read:async()=>undefined,...options});

test('public signup is available only for the synthetic catalogue with an explicitly configured secret',async()=>{
  const route=make();
  const status=new Request(origin+'/api/openrouter/status');
  assert.equal((await (await route(status, {})).json()).available,false);
  assert.equal((await (await route(status, env)).json()).available,true);
  assert.equal((await make({privateCatalog:true})(status,env)).status,404);
  assert.equal((await make({localPlanner:async()=>({})})(status,env)).status,404);
  const model=await (await route(new Request(origin+'/api/model'),env)).json();
  assert.equal(model.serverAvailable,false);
  const gate=await route(new Request(origin+'/openrouter'),env);
  assert.equal(gate.status,302);
  assert.equal(gate.headers.get('location'),origin+'/?connect=openrouter');
});
