import test from 'node:test';
import assert from 'node:assert/strict';
import {createMcpHandler} from '../backend/mcp.mjs';
import {runTurn} from '../backend/agent.mjs';
const catalogue=[
  {id:'a',kind:'film',title:'Хор над рекой',year:2018,genres:['драма'],description:'В архиве находят партитуру и дневник хормейстера.'},
  {id:'b',kind:'series',title:'Старый хор',year:2018,genres:['драма'],description:'Хор сельской школы готовится к гастролям. Ученик находит старую флейту.'},
  {id:'c',kind:'film',title:'Особый день',year:2021,genres:['комедия'],description:'Ведущая приезжает на фестиваль флейты.'}
];
const handler=createMcpHandler(catalogue);
const defaults={mcpUrl:'https://example.test/mcp',fetchImpl:(url,init)=>handler(new Request(url,init)),mode:'no_questions'};
const run=(message,plan,state=null)=>runTurn({...defaults,message,state,planner:async()=>plan});
test('quoted or unquoted title survives spurious local model format class',async()=>{
  for(const text of ['Хор над рекой','Ищу «Хор над рекой»!']){
    const r=await run(text,{filters:{kind:'series'},decision:'C'});
    assert.deepEqual(r.cards.map(c=>c.id),['a']);
    assert.equal(r.state.filters.kind,null);
  }
});
test('plot-only follow-up cannot clear explicit constraints; format can be corrected',async()=>{
  const first=await run('Ищу сериал, драму после 2017 года',{filters:{},decision:'A'});
  const second=await run('Помню хор',{filters:{kind:null},decision:'D'},first.state);
  assert.equal(second.state.filters.kind,'series');
  assert.deepEqual(second.state.filters.genres,['драма']);
  assert.equal(second.state.filters.yearMin,2018);
  const third=await run('Нет, это фильм',{filters:{kind:'series'},decision:'C'},second.state);
  assert.equal(third.state.filters.kind,'film');assert.equal(third.state.query,second.state.query);
});
test('model focus affects ranking; all displayed fields and reasons come from MCP',async()=>{
  const message='Помню хор или флейту. Скорее всего, партитуру';
  const plan={filters:{},decision:'A',query:'партитуру',evidence:{query:'партитуру'}};
  const selected=await run(message,plan);const modelTrace=selected.trace[0].result;
  assert.equal(modelTrace.rankingFocus,'партитуру');
  assert.equal(selected.cards[0].id,'a');assert.match(selected.cards[0].reason,/партитуру/);
  const unfounded=await run(message,{...plan,query:'фестиваль',evidence:{query:'фестиваль'}});
  assert.equal(unfounded.trace[0].result.rankingFocus,null);
  assert.equal(unfounded.metrics.input_tokens,null);
});
test('rejects isolated overlaps for detailed clues and accepts a short request',async()=>{
  assert.equal((await run('Хор кальмаров аквалангисты выращивают жемчуг',{filters:{},decision:'A'})).status,'empty');
  assert.ok((await run('Хор',{filters:{},decision:'A'})).cards.length);
});
test('an evidenced implicit type changes an actual MCP search',async()=>{
  const r=await run('Про хор. Хочу посмотреть несколько эпизодов',{filters:{kind:'series'},decision:'C',evidence:{kind:'несколько эпизодов'}});
  assert.equal(r.trace.find(t=>t.name==='search_catalog').params.arguments.filters.kind,'series');
  assert.deepEqual(r.cards.map(x=>x.id),['b']);
});
test('calendar prepositions require word boundaries and compose across turns',async()=>{
  const search=(message,state=null)=>runTurn({...defaults,mode:'rules_no_questions',message,state});
  for (const text of ['Анонс 2018 года','Архив 2018 года','Кассир готов к сеансу 2018 года']) {
    const {state}=await search(text);
    assert.equal(state.filters.yearMin,2018);assert.equal(state.filters.yearMax,2018);
  }
  const interval=await search('Между 2016 и 2020 годами');
  assert.equal(interval.state.filters.yearMin,2016);assert.equal(interval.state.filters.yearMax,2020);
  const exact=await search('В 2020 году');
  const later=await search('Нет, после 2019 года',exact.state);
  assert.equal(later.state.filters.yearMin,2020);assert.equal(later.state.filters.yearMax,null);
  const earlier=await search('Раньше 2019 года',exact.state);
  assert.equal(earlier.state.filters.yearMin,null);assert.equal(earlier.state.filters.yearMax,2018);
  const released=await search('Год неважен',later.state);
  assert.equal(released.state.filters.yearMin,null);assert.equal(released.state.filters.yearMax,null);
});
