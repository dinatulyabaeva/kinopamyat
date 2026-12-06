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

test('the site owner can share metered Alice with exact reviewer IDs', async t => {
  const route = makeRouter({catalog:[], read:async () => undefined, hostedIdentity:true});
  const env = {
    YANDEX_BILLING:'usage', YANDEX_OWNER_USER_ID:'owner', YANDEX_REVIEWER_USER_IDS:' teacher-1, , teacher-2 ',
    LLM_PROJECT:'test-folder', LLM_MODEL:'aliceai-llm-flash',
    LLM_BASE_URL:'https://ai.api.cloud.yandex.net/v1', LLM_API_KEY:'fixture'
  };
  const message = 'Ищу фильм';
  const request = (path, id) => new Request('https://site' + path, {
    method:path === '/api/plan' ? 'POST' : 'GET',
    headers:id ? {'oai-authenticated-user-id':id} : {},
    body:path === '/api/plan' ? JSON.stringify({message}) : undefined
  });
  const upstream = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://ai.api.cloud.yandex.net/v1/responses');
    assert.equal(init.method, 'POST');
    return Response.json({
      status:'completed', output:[{type:'message', role:'assistant', content:[{
        type:'output_text', text:JSON.stringify({decision:'B', kind_quote:'фильм', query_quote:'', clarify:null})
      }]}]
    });
  });

  for (const id of ['teacher-1','teacher-2','owner']) {
    const info = await (await route(request('/api/model', id), env)).json();
    assert.equal(info.serverAvailable, true);
    assert.equal(info.canCheckConnection, true);
    const plan = await route(request('/api/plan', id), env);
    assert.equal(plan.status, 200);
    assert.equal((await plan.json()).model, 'aliceai-llm-flash');
  }
  for (const [id, settings] of [
    [null, env], ['teacher', env], ['TEACHER-1', env], ['teacher-1,other', env],
    ['teacher-1', {...env, YANDEX_OWNER_USER_ID:'  '}],
    ['teacher-1', {...env, YANDEX_REVIEWER_USER_IDS:''}]
  ]) {
    const info = await (await route(request('/api/model', id), settings)).json();
    assert.equal(info.serverAvailable, false);
    assert.equal((await route(request('/api/plan', id), settings)).status, 403);
    assert.equal((await route(request('/api/model/connection', id), settings)).status, 403);
  }
  const off = {...env, YANDEX_BILLING:'subscription'};
  assert.equal((await (await route(request('/api/model','teacher-1'), off)).json()).serverAvailable, false);
  assert.equal((await route(request('/api/plan','teacher-1'), off)).status, 503);
  assert.equal(upstream.mock.callCount(), 3);
});
