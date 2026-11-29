import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {cpus} from 'node:os';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {createMcpClient} from '../../backend/mcp.mjs';
import {runTurn} from '../../backend/agent.mjs';
import {MODEL_REVISION} from '../../model/common.mjs';

const root = new URL('../../', import.meta.url);
const fixture = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const options = process.argv.slice(2);
const logic = options.includes('--logic');
const caseFile = logic ? 'evaluation/watch/logic.json' : 'evaluation/watch/cases.json';
const cases = await fixture(caseFile);
const films = await fixture('data/watch-catalog.json');
const offers = await fixture('data/watch-offers.json');
const models = options.filter(value => ['--qwen','--alice'].includes(value));
if (models.length > 1 || new Set(options).size !== options.length ||
    options.some(value => !['--qwen','--alice','--logic'].includes(value))) {
  throw Error('Usage: node evaluation/watch/run.mjs [--qwen|--alice] [--logic]');
}
const option = models[0];
if (option === '--qwen' && !process.env.QWEN_MODEL_DIR) throw Error('Set QWEN_MODEL_DIR to the downloaded model');
const planner = option === '--qwen' ? await (await import('../../model/node.mjs')).createNodePlanner()
  : option === '--alice' ? await (await import('../../model/yandex-node.mjs')).createNodePlanner() : null;

// Replay only the public fixtures. The child has no credentials, private catalog or external provider.
const service = spawn(process.execPath, ['server.mjs', '--host', '127.0.0.1', '--port', '0'], {
  cwd: fileURLToPath(root), env: {PATH: process.env.PATH}, stdio: ['ignore','pipe','inherit']
});

async function manualListing(turns, endpoint) {
  const trace = [];
  const client = createMcpClient(endpoint, {trace});
  const {candidates} = await client.call('search_catalog', {scope:'watch', query:turns.join(' '), limit:1});
  if (!candidates.length) return {status:'empty', cards:[], trace};
  const ids = candidates.map(c => c.id);
  const {cards} = await client.call('get_cards', {scope:'watch', ids});
  const {items} = await client.call('get_watch_offers', {ids, filters:{}});
  return {status:'listed', trace, cards:cards.map(card => ({...card, watch:{
    status:'listed', offers:items.find(row => row.id===card.id)?.offers ?? []
  }}))};
}

// The gold labels name acceptable film/provider pairs and distinguish unknown evidence from a known mismatch.
function score(expected, cards, status) {
  if (status === 'error' || status === 'clarify') return false;
  if (expected.status === 'empty') return !cards.length;
  const target = cards.find(c => c.id === expected.id);
  if (!target?.watch) return false;
  const links = cards.flatMap(c => (c.watch?.offers ?? []).map(o => ({id:c.id, url:o.url, provider:o.provider})));
  if (expected.status === 'match') {
    const complete = !logic || expected.providers.every(provider => links.some(link => link.provider === provider));
    return complete && links.length > 0 && links.every(link => link.id === expected.id &&
      expected.providers.includes(link.provider) &&
      offers.some(o => o.cardId === link.id && o.url === link.url && o.provider === link.provider));
  }
  return !links.length && target.watch.status === expected.status &&
    (!expected.field || target.watch.unknownFields?.includes(expected.field));
}

const compact = cards => cards.map(c => ({
  id:c.id, title:films.find(f => f.id === c.id)?.title ?? c.title,
  status:c.watch?.status, unknownFields:c.watch?.unknownFields,
  offers:(c.watch?.offers ?? []).map(o => ({provider:o.provider,url:o.url}))
}));
function tokenTotal(turns, key) {
  if (turns.some(t => t.modelCalls > 0 && !Number.isFinite(t[key]))) return null;
  return turns.reduce((sum, t) => sum + (t[key] ?? 0), 0);
}
const median = values => {
  const sorted = [...values].sort((a,b) => a-b);
  const middle = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
};
try {
  const lines = createInterface({input:service.stdout});
  const [line] = await Promise.race([once(lines,'line'),once(service,'exit').then(() => {throw Error('Server exited before listen')})]);
  const endpoint = 'http://127.0.0.1:' + line.match(/HTTP (\d+)/)[1] + '/api/mcp';
  const modes = ['title_and_links','rules',...(planner ? ['agent'] : [])];
  const rows = [];
  for (const c of cases) {
    for (const mode of modes) {
      let state, reply;
      const turns = [];
      const start = performance.now();
      for (const [i,message] of c.turns.entries()) {
        if (mode === 'title_and_links') {
          reply = await manualListing(c.turns.slice(0,i+1),endpoint);
        } else {
          reply = await runTurn({message,mode,state,mcpUrl:endpoint,planner});
          state = reply.state;
        }
        const expectation = i === c.turns.length - 1 ? c.expected : c.intermediate?.[i];
        if (logic && !expectation) throw Error('Missing expected turn for '+c.id);
        turns.push({pass:expectation ? score(expectation,reply.cards ?? [],reply.status) : null,status:reply.status, cards:compact(reply.cards ?? []), ...(reply.metrics ? {
          model:reply.metrics.model, modelCalls:reply.metrics.model_calls, input:reply.metrics.input_tokens,
          output:reply.metrics.output_tokens
        } : {}), tools:reply.trace.filter(t=>t.method==='tools/call').map(t=>t.name), ...(reply.status === 'error' ? {error:reply.message} : {})});
      }
      rows.push({id:c.id,mode,pass:turns.every(t => t.pass !== false),ms:+(performance.now()-start).toFixed(2),turns});
    }
  }
  const summary = Object.fromEntries(modes.map(mode => {
    const group = rows.filter(r => r.mode===mode);
    const turns = group.flatMap(r => r.turns);
    return [mode,{solved:group.filter(r=>r.pass).length,total:group.length,
      failed:group.filter(r=>!r.pass).map(r=>r.id),questions:turns.filter(t=>t.status==='clarify').length,
      evaluatedTurns:turns.filter(t=>t.pass!==null).length,
      correctTurns:turns.filter(t=>t.pass===true).length,
      p95SessionMs:[...group].sort((a,b)=>a.ms-b.ms)[Math.ceil(group.length*.95)-1].ms,
      modelCalls:turns.reduce((n,t)=>n+(t.modelCalls??0),0), medianSessionMs:+median(group.map(r=>r.ms)).toFixed(2),
      inputTokens:tokenTotal(turns,'input'),outputTokens:tokenTotal(turns,'output')}];
  }));
  const hashes = {};
  for (const path of [caseFile,'data/watch-catalog.json','data/watch-offers.json','backend/watch.mjs','backend/agent.mjs','backend/catalog.mjs','backend/mcp.mjs']) {
    hashes[path] = createHash('sha256').update(await readFile(new URL(path,root))).digest('hex');
  }
  console.log(JSON.stringify({suite:logic?'watch-logic-regression':'where-to-watch',date:new Date().toISOString(),node:process.version,
    cpu:cpus()[0]?.model,model:planner?.model ?? null,revision:option==='--qwen'?MODEL_REVISION:null,
    externalModelApiCost:option==='--alice'?null:0, hashes, summary, rows},null,2));
} finally {
  service.kill();
  await planner?.close?.();
}
