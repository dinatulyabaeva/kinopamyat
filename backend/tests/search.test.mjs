import test from 'node:test';
import assert from 'node:assert/strict';
import {createCatalog} from '../catalog.mjs';
import {createMcpHandler} from '../mcp.mjs';
import {runTurn} from '../agent.mjs';
const cards=[
 {id:'t1',title:'Стальной мост',kind:'film',year:2018,genres:['детектив'],description:'Инженер расследует исчезновение шифра на мосту.',keywords:['мост','шифр']},
 {id:'t2',title:'Медный мост',kind:'series',year:2020,genres:['детектив'],description:'Сыщик расследует исчезновение шифра на мосту.',keywords:['мост','шифр']},
 {id:'t3',title:'Кот и конфеты',kind:'film',year:2014,genres:['комедия'],description:'Кот обнаруживает тайник на кухне.',keywords:['кухня','кот']},
];
const handler=createMcpHandler(cards);
const opts={mcpUrl:'https://demo.test/api/mcp',fetchImpl:(url,init)=>handler(new Request(url,init))};
test('BM25 handles strict structured filters and exact titles',()=>{
 const c=createCatalog(cards);
 assert.deepEqual(c.search('мост',{kind:'series',yearMin:2019}).candidates.map(x=>x.id),['t2']);
 assert.equal(c.search('Кот и конфеты').candidates[0].id,'t3');
 assert.deepEqual(c.search('крокодил').candidates,[]);
 assert.equal(c.get(['missing']).missing[0],'missing');
});
test('one grounded question and preserved restrictions, visible MCP trace',async()=>{
 const initial=await runTurn({...opts,mode:'rules',message:'Ищу детектив про мост после 2015 года'});
 assert.equal(initial.status,'clarify');
 assert.equal(initial.state.filters.yearMin,2016);
 assert.deepEqual(initial.trace.filter(x=>x.method==='tools/call').map(x=>x.name),['search_catalog','get_cards']);
 assert.ok(initial.trace.every(x=>x.result));
 const next=await runTurn({...opts,state:initial.state,mode:'rules',message:'Только сериал'});
 assert.equal(next.status,'results');
 assert.equal(next.state.query,initial.state.query);
 assert.deepEqual(next.cards.map(c=>c.id),['t2']);
 assert.ok(next.cards[0].reason.includes('2020'));
});
test('schema mismatches and unknown tools are errors',async()=>{
 const rpc=async (name,args)=>{const res=await handler(new Request('https://demo.test/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:4,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}})}));return res.json();};
 assert.equal((await rpc('search_catalog',{query:'',limit:0})).result.isError,true);
 assert.equal((await rpc('search_catalog',{query:'',filters:{yearX:1980}})).result.isError,true);
 assert.equal((await rpc('anything',{})).error.code,-32602);
});
test('negative genre, bounds and unavailable model',async()=>{
 const r=await runTurn({...opts,mode:'rules_no_questions',message:'После 2016 года, без комедий'});
 assert.deepEqual(r.state.filters.excludeGenres,['комедия']); assert.ok(r.cards.every(c=>c.year>2016));
 assert.equal((await runTurn({...opts,mode:'agent',message:'детектив'})).status,'error');
 assert.equal((await runTurn({...opts,mode:'agent',message:'детектив',planner:async()=>{throw Error('timeout')}})).status,'error');
});
test('MCP timeout yields recoverable error, previous state retained',async()=>{
 const state={turn:1,asked:false,query:'мост',filters:{kind:'film'}};
 const r=await runTurn({...opts,state,mode:'rules',message:'детектив',fetchImpl:async()=>{throw Error('MCP: HTTP 503')}});
 assert.equal(r.status,'error'); assert.equal(r.state.turn,1);assert.match(r.message,/503/);assert.equal(r.trace[0].result.error,'MCP: HTTP 503');
});
test('a real planner interface contributes plan on a fresh query and is metered',async()=>{
 const r=await runTurn({...opts,mode:'agent',message:'Где расследуют пропажу секрета?',planner:async()=>({query:'шифр',filters:{kind:'series'},usage:{input_tokens:17,output_tokens:8},model:'test-double'})});
 assert.equal(r.status,'results');assert.equal(r.cards[0].id,'t2');
 assert.equal(r.metrics.input_tokens,17);assert.equal(r.metrics.model_calls,1);assert.equal(r.metrics.model,'test-double');
});
