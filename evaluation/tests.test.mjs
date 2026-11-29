import test from 'node:test';
import assert from 'node:assert/strict';
import {quantile,respects,scoreCase,summarize} from './score.mjs';

const card={id:'demo',title:'Пример',kind:'series',year:2019,genres:['детектив'],description:'Поиск дневника.'};
const source=new Map([[card.id,card]]);
const request={id:'T',family:'filters',turns:['сериал'],expected:'cards',relevant_ids:['demo'],mandatory:{kind:'series',yearMin:2018}};
function event(status,cards=[],extra={}){
 return {role:'user',elapsed_ms:12,expected_format:'C',model_decision:null,
   response:{status,cards,state:{filters:{kind:'series',yearMin:2018}},trace:[],metrics:{model_calls:0},...extra}};
}

test('only verified known IDs among the final top three can solve a task',()=>{
 assert.equal(scoreCase(request,[event('results',[card])],source).success,true);
 const fake={...card,id:'ghost'};
 const out=scoreCase(request,[event('results',[fake])],source);
 assert.equal(out.success,false);
 assert.equal(out.unknown_id,1);
 assert.equal(out.cards_with_correct_fields,0);
 assert.equal(scoreCase(request,[event('results',[fake,fake,fake,card])],source).success,false);
});

test('strict conditions are checked against the source, with min/max and exclusions',()=>{
 assert.equal(respects(card,{yearMin:2019,yearMax:2019,genres:['детектив']}),true);
 assert.equal(respects(card,{yearMin:2020}),false);
 assert.equal(respects(card,{excludeGenres:['детектив']}),false);
 assert.equal(respects(card,{kind:'film'}),false);
 const incompatible={...request,mandatory:{kind:'film'}};
 const scores=scoreCase(incompatible,[event('results',[{...card,kind:'film'}])],source);
 assert.equal(scores.success,false);
 assert.equal(scores.filter_violations,1);
 assert.equal(scores.cards_with_correct_fields,0);
});

test('absence, infrastructure failure, and clarification are different outcomes',()=>{
 const empty={...request,expected:'empty',relevant_ids:[]};
 for(const [status,cards,success] of [['empty',[],true],['error',[],false],['clarify',[],false],['empty',[card],false],['results',[],false]]){
   assert.equal(scoreCase(empty,[event(status,cards)],source).success,success);
 }
 const first=event('clarify',[card]);
 const second={...event('results',[card]),role:'answer_to_agent'};
 const scores=scoreCase(request,[first,second],source);
 assert.equal(scores.first_success,false);
 assert.equal(scores.success,true);
 assert.equal(scores.questions,1);
 assert.equal(scores.session_ms,24);
 assert.equal(scoreCase({...request,turns:['сначала','потом']},[first,second],source).first_success,null);
});

test('an unrevealed hidden preference is excluded from reported stated-filter violations',()=>{
 const hidden={...request,family:'ambiguous',mandatory:{kind:'film'}};
 const single=scoreCase(hidden,[event('results',[card])],source);
 assert.equal(single.success,false);
 assert.equal(single.filter_violations,0);
 const disclosed=scoreCase(hidden,[event('clarify'),{...event('results',[card]),role:'answer_to_agent'}],source);
 assert.equal(disclosed.filter_violations,1);
});

test('raw model intent is scored separately from card success and missing costs stay unknown',()=>{
 const e=event('results',[card],{metrics:{model_calls:1,model:'example',input_tokens:40,output_tokens:1}});
 e.model_decision='B';
 const scores=scoreCase(request,[e],source);
 assert.equal(scores.success,true);
 assert.equal(scores.format_decisions,1);
 assert.equal(scores.correct_format,0);
 const one=[{scores,events:[e]}];
 assert.equal(summarize(one,{kind:'unknown',currency:'USD'}).model_usage_charge,null);
 assert.equal(summarize(one,{kind:'local',currency:'USD'}).model_usage_charge,0);
 assert.equal(summarize(one,{kind:'usage',currency:'USD',input_per_million:1,output_per_million:2}).model_usage_charge,42/1e6);
});

test('quantile interpolation handles empty sets, singletons and even medians',()=>{
 assert.equal(quantile([],.5),null);
 assert.equal(quantile([5],.95),5);
 assert.equal(quantile([7,1,9,3],.5),5);
});
