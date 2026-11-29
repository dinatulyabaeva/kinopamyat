import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {makeRouter} from '../site/router.mjs';
import {modelRoutes} from '../model/server.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
const catalog=JSON.parse(await readFile(new URL('../data/catalog.json',import.meta.url),'utf8'));
const route=makeRouter({catalog,read:async f=>f==='/ui/index.html'?{type:'text/html',bytes:'home'}:null});
test('public index, unknown route, model capabilities and catalogue ping',async()=>{
  assert.equal(await(await route(new Request('http://test/'))).text(),'home');
  assert.equal((await route(new Request('http://test/missing'))).status,404);
  assert.equal((await(await route(new Request('http://test/health'))).json()).cards,48);
  assert.equal((await(await route(new Request('http://test/api/model'))).json()).serverAvailable,false);
});
test('missing upstream and malformed model results never become successful cards',async()=>{
  const req=()=>new Request('http://test/api/plan',{method:'POST',body:JSON.stringify({message:'только сериал'})});
  assert.equal((await modelRoutes(req())).status,503);
  const good=async()=>({model:'fixture',filters:{kind:'series'}});
  assert.equal((await(await modelRoutes(req(),{},good)).json()).filters.kind,'series');
  const bad=async()=>{throw Error('failure')};
  assert.equal((await modelRoutes(req(),{},bad)).status,502);
});
test('private catalogue requires authorization even for health and MCP',async t=>{
  const secret='fixture-private-catalogue';
  const proc=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,
    DATA_CATALOG_PATH:'data/catalog.json',PRIVATE_ACCESS_PASSWORD:secret,PORT:'0',HOST:'127.0.0.1',QWEN_MODEL_DIR:'',QWEN_LOCAL:'',LLM_ENABLED:'0'}});
  t.after(()=>proc.kill());
  const [out]=await once(proc.stdout,'data');
  const url='http://127.0.0.1:'+out.toString().trim().split(' ').at(-1);
  for(const path of ['/','/health','/api/mcp','/api/model'])assert.equal((await fetch(url+path)).status,401);
  const res=await fetch(url+'/api/model',{headers:{authorization:'Basic '+Buffer.from('reviewer:'+secret).toString('base64')}});
  assert.equal(res.status,200);assert.equal((await res.json()).browserAllowed,false);
});
