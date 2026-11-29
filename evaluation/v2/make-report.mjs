import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=fileURLToPath(new URL('./',import.meta.url));
const root=resolve(here,'../..');
const folder=process.argv[2]?resolve(process.argv[2]):join(here,'results','qwen');
const target=process.argv[3]?resolve(process.argv[3]):join(here,'report.json');
const load=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const summary=await load(join(folder,'summary.json'));
const spec=(await load(join(folder,'manifest.json'))).spec;
const cases=await load(join(here,'cases.json'));
if(summary.case_count!==cases.length||spec.suite!=='evaluation/v2')throw Error('The full frozen v2 suite is required');
const modes=spec.modes,records=[];
const bundle=join(folder,'responses.jsonl.gz');
let archive;
async function readRecord(mode,id) {
  try {return await load(join(folder,'responses',mode+'_'+id+'.json'));} catch(e) {if(e.code!=='ENOENT')throw e;}
  archive??=new Map(gunzipSync(await fs.readFile(bundle)).toString('utf8').trim().split('\n')
    .map(line=>JSON.parse(line)).map(r=>[r.mode+'_'+r.id,r]));
  const record=archive.get(mode+'_'+id);
  if(!record)throw Error('Missing scenario '+mode+' '+id);
  return record;
}
const compact={};
for (const mode of modes) {
  const group=[];
  for (const c of cases) {
    const rec=await readRecord(mode,c.id);
    records.push(rec);group.push(rec);
  }
  const s=summary.by_mode[mode];
  const displayed=group.filter(r=>r.expected==='cards').reduce((n,r)=>n+(r.events.at(-1).response.cards??[]).length,0);
  const relevant=group.filter(r=>r.expected==='cards').reduce((n,r)=>n+r.events.at(-1).response.cards.filter(row=>r.relevant_ids.includes(row.id)).length,0);
  compact[mode]={solved:s.solved,tasks:s.tasks,questions:s.questions,first_turn_rate:s.first_turn_success_rate,
    error_turns:s.errors,median_turn_ms:s.median_turn_ms,p95_turn_ms:s.p95_turn_ms,median_session_ms:s.median_session_ms,
    model_calls:s.model_calls,input_tokens:s.input_tokens,output_tokens:s.output_tokens,model_usage_charge:s.model_usage_charge,
    currency:s.currency,cost_per_task:s.cost_per_task,raw_format_correct:s.correct_format_decisions,raw_format_total:s.classified_turns,
    shown:s.shown_cards,filter_violations:s.filter_violations,field_fidelity:s.accurate_card_field_rate,unknown_ids:s.unknown_ids,
    correct_final_filters:s.exact_final_filter_recall,relevant_shown_on_positive:relevant,total_shown_on_positive:displayed,
    misses:group.filter(r=>!r.scores.success).map(r=>({id:r.id,expected:r.relevant_ids,status:r.scores.status,shown:r.events.at(-1).response.cards.map(c=>c.id)}))};
}
const sha=async path=>createHash('sha256').update(await fs.readFile(path)).digest('hex');
await fs.writeFile(bundle,gzipSync(records.map(r=>JSON.stringify(r)).join('\n')+'\n',{level:9}));
const revision=spec.sha['backend/agent.mjs'];
const primary='288a44bcd572e8630502c9671cf5b6e1430700f0c9d5c0fcf76f8146f20d140b';
const output={study:revision===primary?'Первичная проверка v2.0 на замороженных 24 задачах':'Повтор по известным 24 задачам после исправления календарных выражений',
  companion_report:revision===primary?'evaluation/v2/report-v21.json':'evaluation/v2/report.json',
  protocol:spec.protocol,model:spec.model,examples:cases.length,model_usage_price:spec.price,
  fixtures_sha256:await sha(join(here,'fixture.sha256')),outcomes_sha256:await sha(bundle),
  input_agent_sha256:spec.sha['backend/agent.mjs'],evaluated_utc:summary.finished_utc,
  by_mode:compact,paired:summary.paired,by_family:Object.fromEntries(modes.map(m=>[m,Object.fromEntries(Object.entries(summary.by_family[m]).map(([f,v])=>[f,[v.solved,v.tasks]]))]))};
await fs.writeFile(target,JSON.stringify(output,null,2)+'\n');
console.log(resolve(root,target));
