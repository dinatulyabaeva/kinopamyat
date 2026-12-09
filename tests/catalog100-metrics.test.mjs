import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeReport, mcnemar, wilson} from '../evaluation/catalog100/metrics.mjs';

const cards = [
  {id:'film',kind:'film',year:1999,genres:['драма']},
  {id:'series',kind:'series',year:2020,genres:['драма']}
];
const cases = [
  {id:'easy',difficulty:'easy',family:'known',relevant_ids:[],mandatory:{}},
  {id:'hard',difficulty:'hard',family:'ambiguous',relevant_ids:['series'],mandatory:{kind:'series'}}
];
const turn = (status,ids,extra={}) => ({role:'fixed',status,ids,ms:2,calls:0,...extra});

test('public benchmark keeps empty results distinct from failures and measures the visible clarification alternatives', () => {
  const rows = [
    {id:'easy',mode:'bm25',turns:[turn('error',[])]},
    {id:'hard',mode:'bm25',turns:[turn('results',['film'])]},
    {id:'easy',mode:'qwen',turns:[turn('empty',[])]},
    {id:'hard',mode:'qwen',turns:[
      turn('clarify',['film'],{question:'Вы ищете фильм или сериал?',suggested_clarification:'kind'}),
      turn('results',['series'],{role:'clarification',utterance:'Сериал.'})
    ]}
  ];
  const report=makeReport(cases,rows,cards);
  const stats=report.by_difficulty.all.qwen;
  assert.equal(stats.tasks,2);
  assert.equal(stats.solved,2);
  assert.equal(stats.positive_cases,1);
  assert.equal(stats.hit3,1);
  assert.equal(stats.correct_empty,1);
  assert.equal(stats.clarification.before_hit3,0);
  assert.equal(stats.clarification.after_hit3,1);
  assert.equal(stats.clarification_rate,0.5);
  assert.equal(stats.clarification.questions_matching_planner_field,1);
  assert.equal(report.by_difficulty.all.bm25.error_rate,0.5);
  assert.equal(report.by_difficulty.all.bm25.filter_violations,1);
  assert.deepEqual(report.paired.all.bm25_vs_qwen.gained,['easy','hard']);
  assert.throws(()=>makeReport(cases,rows.slice(0,-1),cards),/Incomplete/);
});

test('exact test handles ties and Wilson interval includes endpoints', () => {
  assert.equal(mcnemar(0,0),1);
  assert.equal(mcnemar(4,0),0.125);
  assert.equal(mcnemar(1,1),1);
  assert.deepEqual(wilson(0,0),null);
  assert.equal(wilson(0,20)[0],0);
  assert.equal(wilson(20,20)[1],1);
});
