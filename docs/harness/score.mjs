// Offline only. Run after responses.json is frozen; it never feeds the search index.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {respects} from '../../evaluation/score.mjs';
const here = new URL('.',import.meta.url);
const read = async path => JSON.parse(await readFile(new URL(path,here),'utf8'));
const frozen = await readFile(new URL('responses.json',here));
const expectedHash = (await readFile(new URL('responses.sha256',here),'utf8')).split(' ')[0];
if(createHash('sha256').update(frozen).digest('hex') !== expectedHash) throw Error('Нарушена фиксация ответов');
const cases = new Map((await read('../../evaluation/cases.json')).map(c=>[c.id,c]));
const perCase = [];
for(const sample of JSON.parse(frozen)){
  const truth=cases.get(sample.id);
  const last=sample.turns.at(-1);
  const cards = new Map();
  let toolCalls=0;
  for(const turn of sample.turns){
    const capture=await read('traces/'+turn.trace+'.json');
    for(const step of capture.trace.filter(s=>s.method==='tools/call')){
      toolCalls++;
      for(const card of step.result?.structuredContent?.cards??[]) cards.set(card.id,card);
    }
  }
  const solved=truth.expected==='empty' ? last.action==='empty' && !last.ids.length :
    last.action==='results' && last.ids.slice(0,3).some(id=>cards.has(id)&&truth.relevant_ids.includes(id)&&respects(cards.get(id),truth.mandatory));
  const application={};
  for(const mode of ['baseline','agent','no_questions','rules']){
    const output=await read('../../evaluation/results/llm/responses/'+mode+'_'+sample.id+'.json');
    application[mode]={solved:output.scores.success,questions:output.scores.questions};
  }
  perCase.push({id:sample.id,solved,questions:sample.turns.filter(t=>t.action==='clarify').length,tool_calls:toolCalls,application});
}
const method={solved:perCase.filter(c=>c.solved).length,scenarios:perCase.length,questions:perCase.reduce((n,c)=>n+c.questions,0),tool_calls:perCase.reduce((n,c)=>n+c.tool_calls,0)};
const out={generic_assistant:method,per_case:perCase};
await writeFile(new URL('summary.json',here),JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify(out));
