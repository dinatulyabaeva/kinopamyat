import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {gzipSync, gunzipSync} from 'node:zlib';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {runTurn} from '../../backend/agent.mjs';
import {makeRouter} from '../../site/router.mjs';
import {MODEL_ID, MODEL_REVISION, MODEL_RUNTIME} from '../../model/common.mjs';
import {makeReport} from './metrics.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
const here = path.join(root,'evaluation/catalog100');
const {values:args} = parseArgs({options:{
  modes:{type:'string',default:'bm25,rules,qwen'}, out:{type:'string'},
  replay:{type:'string'}, external:{type:'string',multiple:true},
  'planner-module':{type:'string'}, resume:{type:'boolean',default:false}, freeze:{type:'boolean',default:false}
}});
const load = async name=>JSON.parse(await fs.readFile(path.join(root,name),'utf8'));
const paths = ['data/catalog.json','data/wikidata-catalog.json','data/watch-catalog.json','data/watch-offers.json','evaluation/catalog100/cases.json'];
const [synthetic,wikidata,watch,offers,cases] = await Promise.all(paths.map(load));
const cards = [...synthetic,...wikidata,...watch];
const cardMap = new Map(cards.map(c=>[c.id,c]));
const hash = data=>createHash('sha256').update(data).digest('hex');
const hashFiles = async names=>Object.fromEntries(await Promise.all(names.map(async n=>[n,hash(await fs.readFile(path.join(root,n)))])));
const fixed = await hashFiles(paths);

function checkFixture() {
  if (cards.length!==1078 || cardMap.size!==1078 || wikidata.length!==1000 || cases.length<100
    || new Set(cases.map(c=>c.id)).size!==cases.length) throw Error('Unexpected public fixture size');
  for (const tag of ['easy','hard']) if(cases.filter(c=>c.difficulty===tag).length<50) throw Error('Need 50 cases per stratum');
  for (const c of cases) {
    if (!c.id || !['easy','hard'].includes(c.difficulty) || !c.turns?.length || !c.turns.every(x=>typeof x==='string' && x.trim())
      || !Array.isArray(c.relevant_ids) || c.relevant_ids.some(id=>!cardMap.has(id)) || !c.mandatory || !c.clarification_reply)
      throw Error('Invalid labelled case '+c.id);
  }
}
checkFixture();
const lockPath = path.join(here,'fixture-sha256.json');
const pretty = data=>JSON.stringify(data,null,2)+'\n';
if (args.freeze) {
  await fs.writeFile(lockPath,pretty(fixed),{flag:'wx'});
  console.log('Frozen public catalogue and labels:',fixed['evaluation/catalog100/cases.json']);
  process.exit(0);
}
const locked = JSON.parse(await fs.readFile(lockPath,'utf8'));
if (paths.some(f=>fixed[f]!==locked[f])) throw Error('Catalogue or labels differ from the frozen fixture.');
const recordsFrom = async file=>{
  const bytes=await fs.readFile(file);
  const text=(file.endsWith('.gz')?gunzipSync(bytes):bytes).toString('utf8');
  return text.trim().split('\n').map(line=>JSON.parse(line));
};
const out = path.resolve(args.out ?? path.join(root,'.local/catalog100'));
const prices={};
for (const [env,key] of [['EVAL_INPUT_PER_M','input_per_million'],['EVAL_OUTPUT_PER_M','output_per_million']]) {
  if (process.env[env]!=null) {
    const rate=Number(process.env[env]);
    if (!process.env[env].trim() || !Number.isFinite(rate) || rate<0) throw Error('Invalid '+env);
    prices[key]=rate;
  }
}
if (args.replay) {
  const dir=path.resolve(args.replay), manifest=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8'));
  if (paths.some(f=>manifest.fixture[f]!==fixed[f])) throw Error('Incompatible catalogue or labels.');
  const records = await recordsFrom(path.join(dir,'records.jsonl.gz'));
  for (const filename of args.external??[]) records.push(...await recordsFrom(filename));
  const report=makeReport(cases,records,cards,{...manifest.prices,...prices});
  if (args.out) await fs.writeFile(out,pretty(report),{flag:'wx'});
  else {
    await new Promise((resolve, reject) => {
      process.stdout.write(pretty(report), error => error ? reject(error) : resolve());
    });
  }
  process.exit(0);
}
if(args.external) throw Error('--external belongs to --replay');
const modes=args.modes.split(',');
if (!modes.every(m=>['bm25','rules','qwen','alice'].includes(m)) || new Set(modes).size!==modes.length) throw Error('Unknown or duplicate mode');
const remoteModule=args['planner-module'] ? path.resolve(args['planner-module']) : null;
if(remoteModule && !modes.includes('alice')) throw Error('--planner-module is for the hosted Alice run.');
if (modes.includes('alice') && !remoteModule && (process.env.YANDEX_BILLING!=='usage' || !process.env.YANDEX_MAX_CALLS))
  throw Error('Set YANDEX_BILLING=usage and a YANDEX_MAX_CALLS budget for a paid run.');
await fs.mkdir(path.dirname(out),{recursive:true});
if(args.resume) await fs.access(path.join(out,'manifest.json'));
else await fs.mkdir(out); // Refuse to overwrite any earlier measurement.

async function serve() {
  const route=makeRouter({catalog:synthetic,wikidataCatalog:wikidata,watchCatalog:watch,watchOffers:offers,read:async()=>null});
  const server=createServer(async(req,res)=>{
    try {
      const request=new Request('http://127.0.0.1:'+server.address().port+req.url,{
        method:req.method,headers:req.headers,...(req.method==='POST'?{body:req,duplex:'half'}:{})});
      const result=await route(request,{});
      res.writeHead(result.status,Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
    } catch {res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const health=await (await fetch(base+'/health')).json();
  if (health.cards!==cards.length || health.wikidataCards!==wikidata.length) {
    server.close(); throw Error('Production router does not serve the expected catalogue.');
  }
  return {server,endpoint:base+'/api/mcp',health};
}

async function play(c, mode, endpoint, planner, transcript) {
  const modeName={bm25:'baseline',rules:'rules',qwen:'agent',alice:'agent'};
  const productionMode=transcript ? 'baseline' : modeName[mode];
  const turns=[], utterances=[];
  let state=null, answered=false;
  async function send(utterance,role,slot,field) {
    utterances.push(utterance);
    // A user of the standalone search box can include ALL already supplied facts.
    const message = productionMode==='baseline' ? utterances.join(' ') : utterance;
    const start=performance.now();
    let suggested=null, fatalError=null;
    const observedPlanner=planner ? async input=>{
      let plan;
      try {
        plan=await planner({...input,benchmark:{id:c.id,slot,turn:input.previous.turn,...(field?{field}:{})}});
      } catch(error) {
        if (error.benchmarkFatal===true) fatalError=error;
        throw error;
      }
      suggested=plan.clarify??null;
      return plan;
    } : null;
    const r=await runTurn({message,state:productionMode==='baseline'?null:state,mode:productionMode,
      mcpUrl:endpoint,planner:observedPlanner,plannerModel:planner?.model});
    if(fatalError) throw fatalError;
    const ms=Number((performance.now()-start).toFixed(3));
    state=r.state;
    const trace=r.trace ?? [];
    const search=trace.find(t=>t.name==='search_catalog');
    const plan=trace.find(t=>t.method==='model/plan');
    turns.push({role,slot,...(field?{field}:{}),utterance,message,status:r.status,question:r.question??null,ids:r.cards.map(card=>card.id),
      filters:state.filters,search:search?.params?.arguments??null,tools:trace.filter(t=>t.method==='tools/call').map(t=>t.name),
      candidate_ids:search?.result?.structuredContent?.candidates?.map(item=>item.id)??[],
      ms,calls:r.metrics.model_calls,model:r.metrics.model,input_tokens:r.metrics.input_tokens,output_tokens:r.metrics.output_tokens,
      ...(plan ? {model_decision:plan.result?.decision??null,suggested_clarification:suggested}:{}),...(r.planFallback?{fallback:r.planFallback}:{}),
      ...(r.status==='error'?{error:r.message}:{})});
    return turns.at(-1);
  }
  if(transcript) {
    for (const t of transcript) await send(t.utterance,t.role,t.slot,t.field);
  } else {
    for (const [index,text] of c.turns.entries()) {
      const t=await send(text,'fixed','u'+index);
      if (t.status==='clarify' && !answered) {
        answered=true;
        const field=/фильм или сериал/i.test(t.question)?'kind':/жанр/i.test(t.question)?'genre':'unknown';
        await send(c.clarifications?.[field]??c.clarification_reply,'clarification','q'+index,field);
      }
    }
  }
  return {id:c.id,mode,turns};
}

const {server,endpoint,health}=await serve();
const planners={}, records=[];
try {
  let warmup=null;
  if (modes.includes('qwen')) {
    planners.qwen=await (await import('../../model/node.mjs')).createNodePlanner();
    const plan=await planners.qwen({message:'Фильм на один вечер.',previous:{turn:0}});
    warmup={input_tokens:plan.usage?.input_tokens,output_tokens:plan.usage?.output_tokens};
  }
  if (modes.includes('alice')) planners.alice=remoteModule
    ? await (await import(pathToFileURL(remoteModule))).createNodePlanner()
    : (await import('../../model/yandex-node.mjs')).createNodeUsagePlanner(process.env);
  const sourceNames=['site/router.mjs','evaluation/catalog100/run.mjs','evaluation/catalog100/metrics.mjs','evaluation/score.mjs',
    ...await Promise.all(['model','backend'].map(async dir=>(await fs.readdir(path.join(root,dir)))
      .filter(f=>f.endsWith('.mjs')).sort().map(f=>dir+'/'+f))).then(names=>names.flat())];
  let manifest={started_utc:new Date().toISOString(),fixture:fixed,code:await hashFiles(sourceNames),health,modes,
    transport:'HTTP on loopback; production makeRouter, runTurn and MCP',prices,environment:{node:process.version,
      platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model},qwen:modes.includes('qwen')?{
      id:MODEL_ID,revision:MODEL_REVISION,runtime:MODEL_RUNTIME,device:'cpu',dtype:'q8',threads:Number(process.env.QWEN_THREADS||3),
      warmup_excluded:warmup}:null,alice:modes.includes('alice')?{id:'aliceai-llm-flash',attempt_budget:process.env.YANDEX_MAX_CALLS?Number(process.env.YANDEX_MAX_CALLS):null,
        adapter_sha256:remoteModule?hash(await fs.readFile(remoteModule)):null}:null};
  const journal=path.join(out,'records.jsonl');
  const manifestFile=path.join(out,'manifest.json');
  if(args.resume) {
    const original=JSON.parse(await fs.readFile(manifestFile,'utf8'));
    for(const key of ['fixture','code','modes','prices','alice']) {
      if(JSON.stringify(original[key])!==JSON.stringify(manifest[key])) throw Error('Incompatible resume: '+key);
    }
    if(original.finished_utc) throw Error('Run already complete.');
    manifest=original;
    try { records.push(...await recordsFrom(journal)); } catch(error) {if(error.code!=='ENOENT')throw error;}
  } else await fs.writeFile(manifestFile,pretty(manifest));
  async function record(row) {
    records.push(row);
    await fs.appendFile(journal,JSON.stringify(row)+'\n');
  }
  // Alternate strata and rotate methods. Counterfactuals follow the actual dialogue.
  const easy=cases.filter(c=>c.difficulty==='easy'),hard=cases.filter(c=>c.difficulty==='hard');
  const queue=[];
  for(let i=0;i<Math.max(easy.length,hard.length);i++) for(const c of [easy[i],hard[i]]) if(c) queue.push(c);
  for (const [i,c] of queue.entries()) {
    const shift=i % modes.length;
    let ref=null;
    for (const mode of [...modes.slice(shift),...modes.slice(0,shift)]) {
      let row=records.find(r=>r.id===c.id && r.mode===mode);
      if(!row){row=await play(c,mode,endpoint,planners[mode]);await record(row);}
      if (mode==='qwen' || (mode==='alice' && !modes.includes('qwen'))) ref=row;
    }
    if(ref) {
      const matched=ref.mode==='alice'?'bm25_matched_alice':'bm25_matched';
      if(!records.some(r=>r.id===c.id&&r.mode===matched))await record(await play(c,matched,endpoint,null,ref.turns));
    }
    if ((i+1)%10===0) console.log((i+1)+'/'+cases.length);
  }
  const report=makeReport(cases,records,cards,prices);
  await fs.writeFile(path.join(out,'summary.json'),pretty(report));
  await fs.writeFile(path.join(out,'records.jsonl.gz'),gzipSync(await fs.readFile(journal),{level:9}));
  await fs.unlink(journal);
  manifest.finished_utc=new Date().toISOString();
  await fs.writeFile(path.join(out,'manifest.json'),pretty(manifest));
  console.table(Object.fromEntries(Object.entries(report.by_difficulty).map(([g,stats])=>[g,
    Object.fromEntries(Object.entries(stats).map(([m,s])=>[m,s.solved+'/'+s.tasks]))])));
} finally {
  await Promise.all(Object.values(planners).map(p=>p.close?.()));
  await new Promise(resolve=>server.close(resolve));
}
