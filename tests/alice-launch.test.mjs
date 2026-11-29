import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// Loaded by Node from a temporary directory. All loopback calls use the genuine
// fetch and actual Node HTTP server. An unexpected external URL cannot leave the test.
const mockProvider = `
import {appendFileSync} from 'node:fs';
const request = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === '127.0.0.1') return request(input, options);
  const body = JSON.parse(options?.body ?? '{}');
  const authorized = options?.headers?.Authorization === 'Bearer fixture-only-owner-token';
  appendFileSync(process.env.ALICE_TEST_REQUESTS, JSON.stringify({
    url: url.href, model: body.model, authorized, message: body.input?.[0]?.content, serverPid: process.pid
  }) + '\\n');
  if (url.href !== 'https://apps.ai.api.cloud.yandex.net/v1/responses' || !authorized) {
    throw new Error('Unexpected provider URL or credential type');
  }
  if (process.env.ALICE_TEST_STATUS === '401') return new Response('fixture-only', {status: 401});
  return Response.json({
    status: 'completed',
    output: [{type:'message', role:'assistant', content:[{type:'output_text',
      text: JSON.stringify({decision:'A', kind_quote:'', query_quote:'Северный журнал', clarify:null})}]}],
    usage: {input_tokens: 61, output_tokens: 22}
  });
};
`;

async function runCheck(t, status) {
  const temp = await mkdtemp(path.join(tmpdir(), 'kinopamyat-acceptance-'));
  const preload = path.join(temp, 'provider.mjs');
  const requests = path.join(temp, 'requests.jsonl');
  const receipts = path.join(temp, 'receipts');
  await mkdir(receipts);
  await writeFile(requests, '');
  await writeFile(preload, mockProvider);
  // A real npm entry point and clean environment with a deliberately conflicting
  // commercial configuration prove the launcher explicitly selects the subscription.
  const env = {
    PATH: process.env.PATH,
    NODE_OPTIONS: '--import=' + pathToFileURL(preload).href,
    YANDEX_BILLING: 'usage', YANDEX_FOLDER_ID: 'fixture-folder', YANDEX_IAM_TOKEN: 'fixture-only-owner-token',
    LLM_MODEL: 'aliceai-llm-flash', LLM_PROJECT: 'fixture-folder', LLM_BASE_URL: 'https://ai.api.cloud.yandex.net/v1',
    LLM_API_KEY: 'fixture-only-commercial-key', ALICE_TEST_STATUS: String(status),
    ALICE_TEST_REQUESTS: requests, KINOPAMYAT_CHECKS_DIR: receipts
  };
  // Keep platform-native process settings for npm on Windows.
  for (const key of ['SystemRoot', 'COMSPEC', 'PATHEXT', 'TMP', 'TEMP']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const windows = process.platform === 'win32';
  const child = spawn(windows ? 'npm.cmd' : 'npm', ['run', 'alice'], {
    cwd: root, env, stdio: ['ignore','pipe','pipe'], detached: !windows, shell: windows
  });
  let output = '';
  let exited = false;
  child.stdout.on('data', chunk => {output += chunk;});
  child.stderr.on('data', chunk => {output += chunk;});
  const done = once(child, 'close').then(([code]) => {exited = true; return code;});
  t.after(async () => {
    if (!exited) {
      try {
        if (windows) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {stdio:'ignore'});
        else process.kill(-child.pid, 'SIGTERM');
      } catch (e) { if (e.code !== 'ESRCH') throw e; }
    }
    await done;
    await rm(temp,{recursive:true,force:true});
  });
  const deadline = Date.now() + 12000;
  while (!exited && !output.includes('Чтобы завершить сеанс') && Date.now() < deadline) await sleep(25);
  const events = (await readFile(requests,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.equal(events.length, 1, output);
  const [event] = events;
  assert.equal(event.url, 'https://apps.ai.api.cloud.yandex.net/v1/responses');
  assert.equal(event.model, 'gpt://fixture-folder/aliceai-llm-flash');
  assert.equal(event.authorized, true);
  assert.equal(event.message, 'Северный журнал');
  assert.ok(!output.includes('fixture-only-'), 'Credential leaked into npm output');

  const files = await readdir(receipts);
  if (status === 401) {
    assert.ok(exited, output);
    assert.equal(await done, 1);
    assert.deepEqual(files, []);
    assert.match(output, /AI Studio отклонила IAM-токен/);
    assert.doesNotMatch(output, /Алиса ответила/);
    return;
  }
  assert.equal(exited, false, output);
  assert.match(output, /Алиса ответила/);
  assert.equal(files.length, 1);
  const receipt = JSON.parse(await readFile(path.join(receipts, files[0]),'utf8'));
  assert.equal(receipt.dataset, 'synthetic');
  assert.equal(receipt.model, 'aliceai-llm-flash');
  assert.equal(receipt.endpoint, 'apps.ai.api.cloud.yandex.net');
  assert.equal(receipt.metrics.model_calls, 1);
  assert.equal(receipt.metrics.input_tokens, 61);
  assert.equal(receipt.metrics.output_tokens, 22);
  assert.deepEqual(receipt.tools, ['search_catalog','get_cards']);
  assert.ok(receipt.titles.includes('Северный журнал'));
  const origin = /Откройте (http:\/\/127\.0\.0\.1:\d+)/u.exec(output)?.[1];
  assert.ok(origin, output);
  const model = await (await fetch(origin+'/api/model')).json();
  assert.equal(model.serverModel, 'aliceai-llm-flash');
  const otherOrigin = await fetch(origin+'/api/model', {headers: {origin:'https://fixture.invalid'}});
  assert.equal(otherOrigin.status, 403);
  // Stop only the dedicated synthetic server. npm and the starter exit naturally.
  process.kill(event.serverPid);
  assert.equal(await done, 0);
}

test('npm run alice: subscription fixture → real localhost MCP → synthetic card and receipt', {timeout:20000}, t => runCheck(t, 200));
test('npm run alice: refused owner IAM → actionable failure and no receipt', {timeout:20000}, t => runCheck(t, 401));
