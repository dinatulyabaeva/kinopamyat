// Run from the repository root. The candidate systems receive only user utterances and runtime state.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {scoreCase,summarize} from './score.mjs';
import {runTurn} from '../backend/agent.mjs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createMcpHandler,createMcpClient} from '../backend/mcp.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const argv=process.argv.slice(2);
const value=key=>{const i=argv.indexOf(key);return i<0?undefined:argv[i+1]};
const suite=value('--suite')??'evaluation';
if(!['evaluation','evaluation/v2'].includes(suite)) throw Error('Unknown public fixture');
const fixtureFiles = ['cases.json','format_labels.json'].map(name=>suite+'/'+name);
const modes=(value('--modes')??'baseline,rules_no_questions,rules').split(',');
const allowed=['baseline','rules','rules_no_questions','agent','no_questions'];
if(!modes.length||new Set(modes).size!==modes.length||modes.some(m=>!allowed.includes(m))) throw Error('Unknown or duplicate evaluation mode');
const live=modes.some(m=>m==='agent'||m==='no_questions');
let endpoint=value('--endpoint')??process.env.MCP_URL;
let transport;
const limit=Number(value('--limit')??0);
if(!Number.isInteger(limit)||limit<0) throw Error('Invalid --limit');
const selection=value('--ids')?.split(',');
const resume=argv.includes('--resume');
const out=path.resolve(root,value('--out')??'evaluation/results/local');
const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const hash=async file=>crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
const writeJson=async(file,data)=>{
  const temp=file+'.'+process.pid+'.tmp';
  await fs.writeFile(temp,JSON.stringify(data,null,2)+'\n');
  await fs.rename(temp,file);
};
const cats=await readJson(path.join(root,'data/catalog.json')), all=await readJson(path.join(root,fixtureFiles[0]));
if (!endpoint) {
  // Real loopback HTTP in the same process; avoids a separate manually started server.
  const handler=createMcpHandler(cats);
  const http=createServer(async(req,res)=>{
    try {
      const request=new Request(new URL(req.url,'http://127.0.0.1:'+http.address().port),{
        method:req.method,headers:req.headers,...(req.method==='POST'?{duplex:'half',body:req}:{})
      });
      const response=await handler(request);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  http.unref();
  endpoint='http://127.0.0.1:'+http.address().port+'/api/mcp';
  transport='real HTTP on ephemeral loopback port; backend/mcp.mjs';
} else {
  const url=new URL(endpoint);
  transport=url.protocol+'//'+url.host+url.pathname;
}
// Fail early on broken measurement infrastructure; per-scenario service errors still count.
await createMcpClient(endpoint).connect();
const catalog=new Map(cats.map(c=>[c.id,c]));
const formatLabels=await readJson(path.join(root,fixtureFiles[1]));
if(catalog.size!==cats.length||new Set(all.map(c=>c.id)).size!==all.length) throw Error('Duplicate IDs');
for(const c of all) if(c.relevant_ids.some(id=>!catalog.has(id))||!!c.relevant_ids.length!==(c.expected==='cards')) throw Error('Invalid label: '+c.id);
let cases=selection?all.filter(c=>selection.includes(c.id)):all;
if(selection && selection.length!==cases.length)throw Error('Invalid case selection');
if(limit)cases=cases.slice(0,limit);
let planner=null, moduleSetting=value('--planner')??process.env.EVAL_MODEL_MODULE??'model/node.mjs';
if(live){
  const module=await import(pathToFileURL(path.resolve(root,moduleSetting)));
  if(typeof module.createNodePlanner!=='function')throw Error('Expected export createNodePlanner()');
  planner=await module.createNodePlanner();
}
const price={kind:process.env.EVAL_PRICE_MODE??'unknown',currency:process.env.EVAL_CURRENCY??'USD'};
if(!['local','usage','unknown'].includes(price.kind)) throw Error('EVAL_PRICE_MODE is local, usage or unknown');
if(price.kind==='usage'){
  for(const [env,key] of [['EVAL_INPUT_PER_M','input_per_million'],['EVAL_OUTPUT_PER_M','output_per_million']]){
    if(process.env[env]==null || !Number.isFinite(Number(process.env[env])) || Number(process.env[env])<0)throw Error('Set a valid '+env);
    price[key]=Number(process.env[env]);
  }
}
const sha={};
for(const f of ['data/catalog.json',...fixtureFiles,'evaluation/run.mjs','evaluation/score.mjs'])sha[f]=await hash(path.join(root,f));
for(const dir of ['backend',...(live?['model']:[])]){
  for(const file of (await fs.readdir(path.join(root,dir))).filter(x=>x.endsWith('.mjs')).sort()){
    sha[`${dir}/${file}`]=await hash(path.join(root,dir,file));
  }
}
const frozen=await fs.readFile(path.join(root,suite,'fixture.sha256'),'utf8');
for(const line of frozen.trim().split('\n')){
  const [digest,file]=line.split(/\s+/);
  if(sha[file]!==digest)throw Error('Frozen fixture changed: '+file);
}
const spec={suite,modes,case_ids:cases.map(c=>c.id),protocol:'paired-v1: max one optional answer, all fixed turns, full-text baseline on fixed refinements',sha,price,
 model:live?(process.env.EVAL_MODEL_ID??'configured in adapter'):null,model_module:live?moduleSetting:null,
 transport};
const manifestPath=path.join(out,'manifest.json');
await fs.mkdir(path.join(out,'responses'),{recursive:true});
const existingManifest=await fs.readFile(manifestPath,'utf8').catch(e=>e.code==='ENOENT'?null:Promise.reject(e));
if(existingManifest){
  if(!resume)throw Error('Output exists. Use a new --out or pass --resume for this same run.');
  if(JSON.stringify(JSON.parse(existingManifest).spec)!==JSON.stringify(spec))throw Error('Configuration or source changed. Select a new --out.');
}else{
  if((await fs.readdir(path.join(out,'responses'))).length)throw Error('Output contains orphaned responses');
  await writeJson(manifestPath,{spec,started_utc:new Date().toISOString(),environment:{node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model,cpu_count:os.cpus().length}});
}
const records=[];
async function simulate(c,mode){
  let state=null,answered=false,userTurn=0;
  const msgs=[],events=[];
  async function call(text,role){
    msgs.push(text);
    const message=mode==='baseline'?msgs.join(' '):text;
    const start=performance.now();
    let r;
    let observedDecision=null;
    const instrumented = planner ? async args => {
      const plan=await planner(args);
      observedDecision=plan?.decision??null;
      return plan;
    } : null;
    try{
      r=await runTurn({message,state:mode==='baseline'?null:state,mode,mcpUrl:endpoint,planner:mode==='agent'||mode==='no_questions'?instrumented:null});
    }catch(e){
      r={status:'error',cards:[],state,question:null,message:'Runtime error: '+String(e.message??e).slice(0,200),trace:[],metrics:{}};
    }
    if(!r || !['results','empty','clarify','error'].includes(r.status)) throw Error('Unexpected result status '+r?.status);
    state=r.state;
    // Only synthetic fixture runs should ever be published.
    const expectedFormat=role==='user'?formatLabels[c.id].user[userTurn++]:formatLabels[c.id].answer_to_agent;
    events.push({role,input:message,response:r,model_decision:observedDecision,expected_format:expectedFormat,elapsed_ms:Math.round((performance.now()-start)*1000)/1000});
    return r;
  }
  for(const text of c.turns){
    let r=await call(text,'user');
    if(r.status==='clarify'&&!answered){answered=true; await call(c.clarification_reply,'answer_to_agent');}
  }
  const scores=scoreCase(c,events,catalog);
  return {id:c.id,family:c.family,mode,expected:c.expected,relevant_ids:c.relevant_ids,events,scores};
}
for(const c of cases){
  // Rotate mode order by task to reduce systematic warm/cold order bias.
  const shift=cases.indexOf(c)%modes.length;
  for(const mode of [...modes.slice(shift),...modes.slice(0,shift)]){
    const file=path.join(out,'responses',mode+'_'+c.id+'.json');
    let rec=resume?await readJson(file).catch(e=>e.code==='ENOENT'?null:Promise.reject(e)):null;
    if(!rec){rec=await simulate(c,mode);await writeJson(file,rec);}
    records.push(rec);
  }
  if((cases.indexOf(c)+1)%5===0||cases.indexOf(c)===cases.length-1)console.log('Tasks:',cases.indexOf(c)+1,'/',cases.length);
}
const byMode={},byFamily={},paired={};
for(const mode of modes){
  const xs=records.filter(r=>r.mode===mode);
  byMode[mode]=summarize(xs,price);
  byFamily[mode]=Object.fromEntries([...new Set(cases.map(c=>c.family))].map(f=>[f,summarize(xs.filter(r=>r.family===f),price)]));
}
for(let i=0;i<modes.length;i++) for(let j=i+1;j<modes.length;j++){
  const a=modes[i],b=modes[j],gains=[],losses=[];
  for(const c of cases){
    const one=records.find(r=>r.id===c.id&&r.mode===a).scores.success;
    const two=records.find(r=>r.id===c.id&&r.mode===b).scores.success;
    if(!one&&two)gains.push(c.id);
    if(one&&!two)losses.push(c.id);
  }
  paired[a+'→'+b]={gains,losses};
}
await writeJson(path.join(out,'summary.json'),{finished_utc:new Date().toISOString(),case_count:cases.length,by_mode:byMode,by_family:byFamily,paired});
if(planner?.close) await planner.close();
console.table(Object.entries(byMode).map(([mode,s])=>({mode,solved:s.solved+'/'+s.tasks,questions:s.questions,errors:s.errors,median_ms:s.median_turn_ms,model_calls:s.model_calls})));
