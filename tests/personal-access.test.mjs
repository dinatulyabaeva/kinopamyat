import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRouter} from '../site/router.mjs';

test('metered Alice requires the configured owner on the managed public site',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://ai.api.cloud.yandex.net/v1/models');
    assert.equal(options.method,'GET');
    return Response.json({data:[]});
  });
  const route=makeRouter({catalog:[],read:async()=>undefined,hostedIdentity:true});
  const env={YANDEX_BILLING:'usage',YANDEX_OWNER_USER_ID:'owner-for-test',LLM_PROJECT:'folder-test',
    LLM_API_KEY:'fixture',LLM_MODEL:'aliceai-llm-flash', LLM_BASE_URL:'https://ai.api.cloud.yandex.net/v1',LLM_ENABLED:'1'};
  for(const id of ['', 'different']){
    const headers={'oai-authenticated-user-id':id};
    assert.equal((await(await route(new Request('https://site/api/model',{headers}),env)).json()).serverAvailable,false);
    assert.equal((await route(new Request('https://site/api/model/connection',{headers}),env)).status,403);
    assert.equal((await route(new Request('https://site/api/plan',{method:'POST',headers}),env)).status,403);
  }
  assert.equal(upstream.mock.callCount(),0);
  const owner=new Request('https://site/api/model',{headers:{'oai-authenticated-user-id':'owner-for-test'}});
  const body=await(await route(owner,env)).json();
  assert.equal(body.canCheckConnection,true);
  const checked=await route(new Request('https://site/api/model/connection',{headers:owner.headers}),env);
  assert.equal(checked.status,200);
  assert.equal((await checked.json()).ok,true);
  assert.equal(upstream.mock.callCount(),1);
  assert.equal(body.serverModel,'aliceai-llm-flash');
  assert.equal(JSON.stringify(body).includes(env.LLM_API_KEY),false);
});
