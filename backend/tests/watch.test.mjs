import test from 'node:test';
import assert from 'node:assert/strict';
import {createMcpHandler} from '../mcp.mjs';
import {runTurn} from '../agent.mjs';
import {checkOffers,parseWatchRequest} from '../watch.mjs';

const film=(id,title)=>({id,title,kind:'film',year:2004,genres:['комедия'],description:title,keywords:[]});
const training=[film('f01','Северный журнал')];
const watchCatalog=[film('w01','Медный мост'),film('w02','Белый лес')];
const fixture={cardId:'w01',provider:'RUTUBE',source:'https://rutube.ru/video/source/',url:'https://rutube.ru/video/official/',
  checkedAt:'2026-11-29',free:true,audio:['ru'],subtitles:null,maxHeight:720,regions:null};
const watchOffers=[fixture,{...fixture,provider:'Мосфильм',url:'https://www.mosfilm.ru/cinema/films/test/',subtitles:['ru'],maxHeight:2160}];
const handler=createMcpHandler(training,{watchCatalog,watchOffers});
const args={mode:'agent',mcpUrl:'https://demo.test/api/mcp',planner:async()=>({decision:'A',filters:{},model:'test-planner'}),fetchImpl:(url,init)=>handler(new Request(url,init))};
const run=(message,state)=>runTurn({...args,message,state});
const toolsOf=row=>row.trace.filter(t=>t.method==='tools/call').map(t=>t.name);

test('viewing agent verifies exact cards and sources through the three real MCP calls',async()=>{
  const first=await run('Где бесплатно смотреть «Медный мост» с русскими субтитрами и в 4K?');
  assert.deepEqual(toolsOf(first),['search_catalog','get_cards','get_watch_offers']);
  assert.deepEqual(first.watch.filters,{free:true,subtitles:'ru',minHeight:2160});
  assert.equal(first.metrics.model_calls,1);
  assert.equal(first.cards.length,1);
  assert.deepEqual(first.cards[0].watch.offers.map(o=>o.provider),['Мосфильм']);
  const next=await run('На RUTUBE в HD',first.state);
  assert.equal(next.cards[0].id,'w01');
  assert.equal(next.cards[0].watch.status,'unknown');
  assert.deepEqual(next.cards[0].watch.unknownFields,['subtitles']);
  assert.deepEqual(next.cards[0].watch.offers,[]);
});

test('a film found by name in normal search is retained for a viewing follow-up',async()=>{
  const film=await run('Медный мост');
  assert.deepEqual(film.cards.map(c=>c.id),['w01']);
  const links=await run('А где его можно посмотреть?',film.state);
  assert.equal(links.cards[0].watch.offers.length,2);
  const madeUp=await run('Северный журнал');
  const missing=await run('А где его можно посмотреть?',madeUp.state);
  assert.deepEqual(missing.cards.map(c=>[c.id,c.watch.status,c.watch.offers]),[['f01','unknown',[]]]);
  const unknown=await run('Где смотреть «Медный космический зонтик»?');
  assert.equal(unknown.status,'empty');
});

test('viewing conditions use explicit evidence and generic quality prompts for a threshold',async()=>{
  const ordinary=await run('Хочу посмотреть фильм Медный мост');
  assert.equal(ordinary.watch,undefined);
  const region=await run('Где смотреть «Медный мост» в России?');
  assert.equal(region.cards[0].watch.status,'unknown');
  assert.deepEqual(region.cards[0].watch.unknownFields,['region']);
  const unclear=await run('Где смотреть «Медный мост» в хорошем качестве?');
  assert.equal(unclear.status,'clarify');
  const precise=await run('1080p',unclear.state);
  assert.deepEqual(precise.cards[0].watch.offers.map(o=>o.provider),['Мосфильм']);
  assert.deepEqual(parseWatchRequest('Где посмотреть «Бесплатно на RUTUBE»?',null).filters,{});
  assert.equal(parseWatchRequest('Фильм снятый в России',null),null);
  assert.deepEqual(parseWatchRequest('Где смотреть «Медный мост» в Армении с итальянской озвучкой?',null).filters,{region:'AM',audio:'it'});
  assert.ok(parseWatchRequest('Где смотреть «Медный мост» на неизвестной площадке?',null).question);
  assert.ok(parseWatchRequest('Где смотреть «Медный мост» в таджикистане?',null).question);
  assert.equal((await run('Где смотреть «Белого леса» бесплатно?')).cards[0].id,'w02');
});

test('unsafe or duplicate links, cross-film evidence and unsupported filters cannot qualify',()=>{
  const extra=[...watchOffers,fixture,{...fixture,cardId:'w02',source:'https://unverified.test/',url:'javascript:alert(1)'}];
  assert.deepEqual(checkOffers(['w02'],extra,{}).items[0].offers,[]);
  assert.equal(checkOffers(['w01'],extra,{}).items[0].offers.length,2);
  assert.equal(checkOffers(['w01'],extra,{provider:'Netflix',region:'RU'}).items[0].status,'unavailable');
  assert.throws(()=>checkOffers(['w01'],extra,{free:'yes'}));
  assert.throws(()=>checkOffers(['w01'],extra,{url:'https://rutube.ru/'}));
});

test('private or standalone catalogs do not expose public viewing data',async()=>{
  const privateHandler=createMcpHandler(training);
  const result=await runTurn({...args,message:'Где посмотреть «Медный мост»?',fetchImpl:(url,init)=>privateHandler(new Request(url,init))});
  assert.equal(result.status,'empty');
  assert.equal(result.cards.length,0);
  assert.match(result.message,/не подключён/);
});

test('audio OR subtitles uses evidence on one publication and preserves unknown values',()=>{
  const filters={languageMatch:'any',audio:'en',subtitles:'ru',free:true};
  const result=(extra,conditions=filters)=>checkOffers(['w01'],[{...fixture,...extra}],conditions).items[0];
  assert.equal(result({audio:null,subtitles:['ru']}).status,'match');
  assert.equal(result({audio:['en'],subtitles:[]}).status,'match');
  assert.equal(result({audio:['en'],subtitles:[],free:false}).status,'unavailable');
  assert.deepEqual(result({audio:null,subtitles:[]}).unknownFields,['audio']);
  assert.equal(result({audio:[],subtitles:[]}).status,'unavailable');
  assert.equal(result({audio:[],subtitles:['ru']},{...filters,languageMatch:'all'}).status,'unavailable');
  assert.throws(()=>result({},{languageMatch:'any',audio:'ru'}));
  assert.throws(()=>result({},{excludeProviders:'RUTUBE'}));
  assert.throws(()=>result({},{excludeProviders:['RUTUBE','rutube']}));
});

test('dialog distinguishes alternative languages from a replacement or an additional requirement',async()=>{
  const first=await run('Где посмотреть «Медный мост» с английской озвучкой или русскими субтитрами в HD?');
  assert.deepEqual(first.cards[0].watch.offers.map(o=>o.provider),['Мосфильм']);
  assert.deepEqual(first.watch.filters,{audio:'en',subtitles:'ru',languageMatch:'any',minHeight:720});
  const both=await run('С английской озвучкой и русскими субтитрами',first.state);
  assert.equal(both.cards[0].watch.status,'unavailable');
  const replaced=await run('Тогда вместо озвучки с русскими субтитрами',both.state);
  assert.deepEqual(replaced.watch.filters,{subtitles:'ru',minHeight:720});
  assert.deepEqual(replaced.cards[0].watch.offers.map(o=>o.provider),['Мосфильм']);
  assert.deepEqual(parseWatchRequest('Русские субтитры или озвучка',{}).filters,{subtitles:'ru',audio:'ru',languageMatch:'any'});
  assert.deepEqual(parseWatchRequest('С русской озвучкой либо с субтитрами на английском',{}).filters,{audio:'ru',subtitles:'en',languageMatch:'any'});
  assert.deepEqual(parseWatchRequest('Только с русской озвучкой',first.watch.filters).filters,{audio:'ru',minHeight:720});
});

test('provider exclusions survive follow-up, region changes, price relaxation, and an explicit reset',async()=>{
  const first=await run('Где смотреть «Медный мост» бесплатно, но не на RUTUBE?');
  assert.deepEqual(first.cards[0].watch.offers.map(o=>o.provider),['Мосфильм']);
  assert.deepEqual(first.watch.filters,{free:true,excludeProviders:['RUTUBE']});
  const relaxed=await run('Можно и платно',first.state);
  assert.deepEqual(relaxed.watch.filters,{excludeProviders:['RUTUBE']});
  assert.equal(relaxed.cards[0].id,'w01');
  const region=await run('А в Казахстане?',relaxed.state);
  assert.deepEqual(region.cards[0].watch.unknownFields,['region']);
  assert.deepEqual(region.watch.filters,{excludeProviders:['RUTUBE'],region:'KZ'});
  const all=await run('На любой площадке в любом регионе',region.state);
  assert.deepEqual(all.watch.filters,{});
  assert.equal(all.cards[0].watch.offers.length,2);
  const both=await run('Кроме RUTUBE и Мосфильма',all.state);
  assert.deepEqual(both.watch.filters.excludeProviders,['RUTUBE','Мосфильм']);
  assert.equal(both.cards[0].watch.status,'unavailable');
  const back=await run('Теперь на RUTUBE',both.state);
  assert.deepEqual(back.cards[0].watch.offers.map(o=>o.provider),['RUTUBE']);
  assert.deepEqual(back.watch.filters,{provider:'RUTUBE',excludeProviders:['Мосфильм']});
  assert.deepEqual(parseWatchRequest('Где смотреть «Медный мост» не на Example?',null).filters,{excludeProviders:['Example']});
});

test('marking a viewed film selects a single confirmed result and keeps search filters',async()=>{
  const items=Array.from({length:25},(_,i)=>film('f'+String(i).padStart(2,'0'),'Картина '+i));
  const endpoint=createMcpHandler(items);
  const search=(message,state)=>runTurn({...args,message,state,fetchImpl:(url,opt)=>endpoint(new Request(url,opt))});
  const first=await search('Хочу комедию');
  assert.equal(first.cards.length,3);
  const ask=await search('Я уже смотрела этот фильм',first.state);
  assert.equal(ask.status,'clarify');
  assert.equal(ask.state.seenIds,undefined);
  const next=await search('Второй',ask.state);
  assert.deepEqual(next.state.seenIds,[first.cards[1].id]);
  assert.ok(!next.cards.some(c=>c.id===first.cards[1].id));
  assert.deepEqual(next.state.filters.genres,['комедия']);
  const call=next.trace.find(entry=>entry.name==='search_catalog');
  assert.deepEqual(call.params.arguments.excludeIds,[first.cards[1].id]);
  assert.equal(next.metrics.model_calls,0);
  const named=await run('Северный журнал');
  const marked=await run('Я уже смотрела этот фильм',named.state);
  assert.equal(marked.status,'empty');
  assert.deepEqual(marked.state.seenIds,['f01']);
  const fresh=await run('Северный журнал');
  assert.equal(fresh.cards[0].id,'f01');
});

test('nested title quotes preserve the full title and keep genre words out of filters',async()=>{
  const title='Операция «Ы» и другие приключения Шурика';
  const mcp=createMcpHandler(training,{watchCatalog:[film('w07',title)],watchOffers:[{...fixture,provider:'VK Видео',cardId:'w07'}]});
  const reply=await runTurn({...args,message:'Где посмотреть «'+title+'» на VK Видео?',fetchImpl:(url,init)=>mcp(new Request(url,init))});
  assert.equal(reply.state.query,title.toLowerCase());
  assert.deepEqual(reply.state.filters.genres,[]);
  assert.deepEqual(reply.cards.map(c=>[c.id,c.watch.status]),[['w07','match']]);
  assert.deepEqual(reply.watch.filters,{provider:'VK Видео'});
});
