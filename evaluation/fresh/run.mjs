// Three public systems receive identical user utterances. Gold criteria never enter runTurn.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus } from 'node:os';
import { runTurn } from '../../backend/agent.mjs';
import { createMcpHandler } from '../../backend/mcp.mjs';
import { MODEL_REVISION } from '../../model/common.mjs';
import { createNodePlanner } from '../../model/node.mjs';

const out = process.argv[2];
if (!out || process.argv.length !== 3 || !process.env.QWEN_MODEL_DIR) {
  throw Error('Usage: QWEN_MODEL_DIR=/path/to/model node evaluation/fresh/run.mjs NEW_OUTPUT.json');
}
const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hashes = {};
for (const line of (await read('evaluation/fresh/fixture.sha256')).toString().trim().split('\n')) {
  const [expected, file] = line.split(/\s+/);
  hashes[file] = digest(await read(file));
  if (hashes[file] !== expected) throw Error('Changed fixture: ' + file);
}
for (const file of ['backend/agent.mjs', 'backend/catalog.mjs', 'backend/mcp.mjs', 'backend/watch.mjs',
  'model/common.mjs', 'model/node.mjs', 'evaluation/fresh/run.mjs']) {
  hashes[file] = digest(await read(file));
}
const tasks = JSON.parse(await read('evaluation/fresh/cases.json'));
const handler = createMcpHandler(JSON.parse(await read('data/catalog.json')));
const planner = await createNodePlanner();
const http = createServer(async (req, res) => {
  try {
    const response = await handler(new Request('http://127.0.0.1:' + http.address().port + req.url,
      {method:req.method, headers:req.headers, ...(req.method === 'POST' ? {body:req, duplex:'half'} : {})}));
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500).end();
  }
});
http.listen(0, '127.0.0.1');
await once(http, 'listening');
try {
  const modes = ['baseline', 'rules', 'agent'];
  const result = {model:planner.model, revision:MODEL_REVISION, node:process.version, cpu:cpus()[0]?.model,
    QWEN_THREADS:process.env.QWEN_THREADS ?? '3', started:new Date().toISOString(), hashes, rows:[]};
  const mcpUrl = 'http://127.0.0.1:' + http.address().port + '/api/mcp';
  for (const [index, task] of tasks.entries()) {
    const offset = index % modes.length;
    for (const mode of [...modes.slice(offset), ...modes.slice(0, offset)]) {
      const row = {task:task.id, mode, turns:[]};
      let state = null;
      for (const [i, utterance] of task.turns.entries()) {
        const message = mode === 'baseline' ? task.turns.slice(0,i+1).join(' ') : utterance;
        const start = performance.now();
        const reply = await runTurn({message, state:mode === 'baseline' ? null : state, mode, mcpUrl,
          planner:mode === 'agent' ? planner : null});
        const elapsed = performance.now() - start;
        state = reply.state;
        if (reply.status === 'error') throw Error(mode + ' returned an error on ' + task.id + ': ' + reply.message);
        const calls = reply.trace.filter(e => e.method === 'tools/call');
        row.turns.push({message, status:reply.status, answer:reply.message, question:reply.question ?? null,
          ids:reply.cards.slice(0,3).map(c => c.id), search:calls.find(e => e.name === 'search_catalog')?.params.arguments,
          tools:calls.map(e => e.name), elapsed_ms:Number(elapsed.toFixed(3)), model_calls:reply.metrics.model_calls,
          input_tokens:reply.metrics.input_tokens, output_tokens:reply.metrics.output_tokens});
      }
      result.rows.push(row);
    }
  }
  result.finished = new Date().toISOString();
  await writeFile(out, JSON.stringify(result, null, 2)+'\n', {flag:'wx'});
} finally {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
  await planner.close();
}
