import test from 'node:test';
import assert from 'node:assert/strict';
import {getOpenRouterPlanner, openRouterRoutes, OpenRouterError} from '../model/openrouter.mjs';
import {makeRouter} from '../site/router.mjs';
import {runTurn} from '../backend/agent.mjs';
import {readFileSync} from 'node:fs';

const origin='https://project.example';
const base=origin+'/api/openrouter/';
const env={OPENROUTER_SESSION_SECRET:'this-is-a-test-secret-which-is-long-enough-for-the-session'};
const token='fixture-openrouter-token';
const defaultModel='google/gemma-4-31b-it:free';
const allowedModel='openrouter/free';
const request=(path,{method='GET',headers={},body}={})=>new Request(base+path,{method,headers,body});
const post=(path,cookie='',data)=>request(path,{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:data?JSON.stringify(data):''});
const cookiePair=value=>value.split(';')[0];

async function begin(){
  const response=await openRouterRoutes(post('start'),env);
  const url=new URL(response.headers.get('location'));
  const flow=response.headers.getSetCookie()[0];
  return {response,url,flow, cookie:cookiePair(flow),state:url.searchParams.get('state')};
}
async function authorize(){
  const flow=await begin();
  let exchanged;
  const response=await openRouterRoutes(request('callback?'+new URLSearchParams({code:'one-use-fictional-code',state:flow.state}),
    {headers:{cookie:flow.cookie}}),env,{fetchImpl:async(url,init)=>{
    exchanged=JSON.parse(init.body);
    assert.equal(url,'https://openrouter.ai/api/v1/auth/keys');
    assert.equal(init.redirect,'error');
    assert.equal(init.method,'POST');
    return Response.json({key:token});
  }});
  assert.equal(response.status,303);
  assert.equal(new URL(response.headers.get('location')).search,'?openrouter=connected');
  const session=response.headers.getSetCookie().find(value=>value.startsWith('__Host-kinopamyat-openrouter='));
  assert.ok(session);
  return {flow,response,cookie:cookiePair(session),exchanged};
}

test('PKCE grants are per browser flow and use S256; API keys are absent from the landing page and JS-accessible data',async()=>{
  const first=await authorize(), second=await begin();
  const params=first.flow.url.searchParams;
  assert.equal(first.flow.url.origin,'https://openrouter.ai');
  assert.equal(params.get('callback_url'),base+'callback');
  assert.equal(params.get('code_challenge_method'),'S256');
  assert.equal(params.get('expiration'),'1-day');
  assert.equal(params.get('limit'),'0.01');
  assert.notEqual(first.flow.state,second.state);
  assert.notEqual(params.get('code_challenge'),second.url.searchParams.get('code_challenge'));
  assert.equal(first.exchanged.code_challenge_method,'S256');
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(first.exchanged.code_verifier));
  assert.equal(Buffer.from(hash).toString('base64url'),params.get('code_challenge'));
  for(const r of [first.flow.response,first.response]){
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.headers.get('referrer-policy'),'no-referrer');
    assert.doesNotMatch(JSON.stringify([...r.headers]),new RegExp(token+'|'+first.exchanged.code_verifier));
    for(const cookie of r.headers.getSetCookie())assert.match(cookie,/Path=\/; HttpOnly; Secure; SameSite=Lax/);
  }
  assert.equal(await first.response.text(),'');
  assert.ok(first.response.headers.getSetCookie().some(value=>value.includes('Max-Age=0')));
});

test('session and selected model are per visitor, free-only, expire in one day, and can be disconnected',async()=>{
  const {cookie}=await authorize();
  const anon=await(await openRouterRoutes(request('status'),env)).json();
  assert.deepEqual([anon.available,anon.connected,anon.model],[true,false,defaultModel]);
  const status=await(await openRouterRoutes(request('status',{headers:{cookie}}),env)).json();
  assert.deepEqual([status.connected,status.model],[true,defaultModel]);
  assert.deepEqual(status.models.map(model=>model.id),[defaultModel,allowedModel]);
  assert.ok(!JSON.stringify(status).includes(token));
  assert.equal((await openRouterRoutes(post('model',cookie,{model:'unknown'}),env)).status,400);
  const changed=await openRouterRoutes(post('model',cookie,{model:allowedModel}),env);
  assert.equal((await changed.json()).model,allowedModel);
  const updated=changed.headers.getSetCookie()[0];
  assert.ok(Number(/Max-Age=(\d+)/.exec(updated)[1])<=86400);
  assert.equal((await getOpenRouterPlanner(request('status',{headers:{cookie:cookiePair(updated)}}),env)).model,allowedModel);
  const elsewhere=new Request('https://different.example/api/model',{headers:{cookie}});
  assert.equal(await getOpenRouterPlanner(elsewhere,env),null);
  assert.equal(await getOpenRouterPlanner(request('status',{headers:{cookie}}),{}),null);
  assert.equal(await getOpenRouterPlanner(request('status',{headers:{cookie}}),{OPENROUTER_SESSION_SECRET:'b'.repeat(43)}),null);
  assert.equal((await openRouterRoutes(post('model','',{model:defaultModel}),env)).status,401);
  assert.equal((await openRouterRoutes(post('model',cookie,{model:'x'.repeat(400)}),env)).status,400);
  const disconnected=await openRouterRoutes(post('disconnect',cookie),env);
  assert.deepEqual(await disconnected.json(),{ok:true});
  assert.ok(disconnected.headers.getSetCookie().every(value=>value.includes('Max-Age=0')));
});

test('invalid and declined authorizations, cross-origin writes and absent secrets never contact upstream',async()=>{
  const flow=await begin();
  const options={fetchImpl:async()=>{assert.fail('Unexpected provider call')}};
  for(const [query,cookie,reason] of [
    ['code=example&state=wrong',flow.cookie,'expired'],
    ['code=example&state='+flow.state,'','expired'],
    ['error=access_denied',flow.cookie,'cancelled']
  ]){
    const res=await openRouterRoutes(request('callback?'+query,{headers:{cookie}}),env,options);
    assert.equal(res.headers.get('location'),origin+'/?openrouter='+reason);
    assert.equal(res.headers.getSetCookie().length,1);
  }
  for(const path of ['model','start','disconnect']){
    assert.equal((await openRouterRoutes(request(path,{method:'POST',headers:{origin:'https://foreign.example'}}),env,options)).status,403);
    assert.equal((await openRouterRoutes(request(path,{method:'POST'}),env,options)).status,403);
  }
  assert.equal((await openRouterRoutes(request('start'),env,options)).status,405);
  assert.equal((await openRouterRoutes(post('start'),{},options)).status,503);
  assert.equal((await(await openRouterRoutes(request('status'),{},options)).json()).available,false);
});

test('provider exchange failure yields status only and no session',async()=>{
  const flow=await begin();
  const response=await openRouterRoutes(request('callback?code=example&state='+flow.state,{headers:{cookie:flow.cookie}}),env,
   {fetchImpl:async()=>new Response('fixture-sensitive-diagnostic',{status:401})});
  assert.equal(response.headers.get('location'),origin+'/?openrouter=failed');
  assert.equal(response.headers.getSetCookie().length,1);
  assert.equal(await response.text(),'');
});

test('real search pipeline uses the session planner, resolved model, free price ceiling and both MCP tools on a synthetic catalogue',async()=>{
  const session=await authorize();
  const changed=await openRouterRoutes(post('model',session.cookie,{model:allowedModel}),env);
  const cookie=cookiePair(changed.headers.getSetCookie()[0]);
  const originalMessage='Северный журнал';
  const modelResponse='resolved-example:free';
  const fetchImpl=async (url,init)=>{
    assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(init.headers.Authorization,'Bearer '+token);
    assert.equal(init.redirect,'error');
    const data=JSON.parse(init.body);
    assert.equal(data.model,allowedModel);
    assert.deepEqual(data.provider.max_price,{prompt:0,completion:0,request:0});
    assert.equal(data.messages.at(-1).content,originalMessage);
    return Response.json({model:modelResponse,choices:[{message:{content:'other'}}],usage:{prompt_tokens:52,completion_tokens:1}});
  };
  const planner=await getOpenRouterPlanner(request('status',{headers:{cookie}}),env,{fetchImpl});
  const catalog=JSON.parse(readFileSync(new URL('../data/catalog.json',import.meta.url)));
  const route=makeRouter({catalog,read:async()=>undefined});
  const result=await runTurn({message:originalMessage,mode:'agent',mcpUrl:origin+'/api/mcp',planner,
    fetchImpl:(url,init)=>route(new Request(url,init))});
  assert.equal(result.status,'results');
  assert.ok(result.cards.some(card=>card.title===originalMessage));
  assert.equal(result.metrics.model,modelResponse);
  assert.equal(result.metrics.input_tokens,52);
  assert.deepEqual(result.trace.filter(event=>event.method==='tools/call').map(event=>event.name),['search_catalog','get_cards']);
});

test('quota, invalid label, revoked key and failure to connect are useful errors and do not trigger retries or paid fallback',async()=>{
  const {cookie}=await authorize();
  for(const [status,label,code] of [[429,null,'openrouter_limit'],[401,null,'openrouter_auth'],[200,'garbage','openrouter_output'],[503,null,'openrouter_unavailable']]){
    let calls=0;
    const planner=await getOpenRouterPlanner(request('status',{headers:{cookie}}),env,{fetchImpl:async()=>{
      calls++;
      return status===200?Response.json({choices:[{message:{content:label}}]}):new Response('fixture-only-private-provider-diagnostic',{status});
    }});
    await assert.rejects(planner({message:'комедия'}),err=>err instanceof OpenRouterError && err.code===code && !err.message.includes('fixture'));
    assert.equal(calls,1);
  }
});
