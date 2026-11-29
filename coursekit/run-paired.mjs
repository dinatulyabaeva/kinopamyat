import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runTurn} from '../backend/agent.mjs';

const root = await fs.realpath(fileURLToPath(new URL('..',import.meta.url)));
const [originArg, taskArg, lockArg, outputArg] = process.argv.slice(2);
if (!outputArg || !process.env.PRIVATE_ACCESS_PASSWORD) throw Error('Нужны origin, tasks.json, lock.json, новый путь результата и PRIVATE_ACCESS_PASSWORD');
process.umask(0o077);
const origin = new URL(originArg);
if (!['https:','http:'].includes(origin.protocol) || origin.pathname!=='/' || origin.username || origin.password || origin.search || origin.hash ||
    (origin.protocol==='http:' && !['localhost','127.0.0.1','[::1]'].includes(origin.hostname))) {
  throw Error('Укажите HTTPS-адрес своего защищённого сервиса или HTTP на loopback');
}
async function privateFile(value, existing) {
  const p=existing ? await fs.realpath(value) : path.join(await fs.realpath(path.dirname(value)),path.basename(value));
  if (p===root || p.startsWith(root+path.sep)) throw Error('Рабочие файлы должны находиться вне исходного проекта');
  return p;
}
const auth='Basic '+Buffer.from('reviewer:'+process.env.PRIVATE_ACCESS_PASSWORD).toString('base64');
async function authorized(url, opts={}) {
  const target=new URL(url,origin);
  if(target.origin!==origin.origin) throw Error('Недопустимый адрес запроса');
  const headers=new Headers(opts.headers);
  headers.set('Authorization',auth);
  return fetch(target,{...opts,headers,redirect:'error',signal:opts.signal??AbortSignal.timeout(120000)});
}
async function jsonRequest(url,opts) {
  const r=await authorized(url,opts);
  if (!r.ok) throw Error('HTTP '+r.status+' при обращении к '+url);
  return r.json();
}
const tasksBytes=await fs.readFile(await privateFile(taskArg,true));
const tasks=JSON.parse(tasksBytes);
const lock=JSON.parse(await fs.readFile(await privateFile(lockArg,true),'utf8'));
const hash=createHash('sha256').update(tasksBytes).digest('hex');
if(hash!==lock.tasks_sha256 || tasks.length!==lock.holdout_count) throw Error('Сценарии отличаются от замороженных');
const manifest=await jsonRequest('/api/private-manifest');
if(manifest.catalog_sha256!==lock.catalog_sha256) throw Error('На сервере другая версия каталога');
const service=await jsonRequest('/api/model');
if(!service.serverAvailable || service.browserAllowed!==false) throw Error('Нужен защищённый сервер с работающим серверным LLM');
const output=await fs.open(await privateFile(outputArg,false),'wx',0o600);
const codeHash=createHash('sha256');
for(const file of ['backend/agent.mjs','backend/catalog.mjs','backend/mcp.mjs','model/server.mjs','model/common.mjs','coursekit/run-paired.mjs']){
  codeHash.update(file);codeHash.update(await fs.readFile(path.join(root,file)));
}
const runtime={node:process.version,runner_sha256:codeHash.digest('hex')};
const artifact={runtime,tasks_sha256:hash,catalog_sha256:manifest.catalog_sha256,service,started_utc:new Date().toISOString(),tasks:[]};

async function runTask(task,mode) {
  let state=null,usedReply=false;
  const events=[],history=[];
  async function run(message,kind) {
    let usage=null;
    const planner=async ({message,previous,signal})=>{
      const result=await jsonRequest('/api/plan',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({message,previous:{turn:previous?.turn??0}}),signal});
      usage=result.usage??null;
      return result;
    };
    const answer=await runTurn({mode,message,state,mcpUrl:new URL('/api/mcp',origin),fetchImpl:authorized,planner,
      signal:AbortSignal.timeout(120000)});
    state=answer.state;
    const search=answer.trace.find(t=>t.method==='tools/call'&&t.name==='search_catalog')?.params?.arguments??null;
    events.push({input:message,kind,status:answer.status,question:answer.question,ids:answer.cards.map(c=>c.id),
      metrics:answer.metrics,observed_usage:usage,search,trace:answer.trace,answer:answer.message,state});
    return answer.status;
  }
  for(let i=0;i<task.turns.length;i++) {
    history.push(task.turns[i]);
    const status=await run(mode==='baseline'?history.join(' '):task.turns[i],'scheduled');
    if(status==='error') break;
    if(status==='clarify' && i===task.turns.length-1 && !usedReply) {
      usedReply=true;
      await run(task.clarification_reply,'answer_to_question');
    }
  }
  return events;
}
try {
  for(let i=0;i<tasks.length;i++) {
    const task=tasks[i], row={id:task.id};
    // Counterbalance which arm sees the warm server cache.
    for (const arm of i%2?['agent','baseline']:['baseline','agent']) row[arm]=await runTask(task,arm);
    artifact.tasks.push(row);
  }
  artifact.finished_utc=new Date().toISOString();
  await output.writeFile(JSON.stringify(artifact,null,2)+'\n');
} finally {
  await output.close();
}
