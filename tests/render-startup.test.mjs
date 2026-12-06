import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import test from 'node:test';

// Render uses Linux. A separate process group lets the test stop npm and its server together.
test('npm start serves the protected Render catalogue and selects Alice AI Flash',
  {skip: process.platform === 'win32'}, async () => {
    const password = 'render-smoke-fixture';
    const child = spawn('npm', ['start'], {
      cwd: new URL('../', import.meta.url),
      detached: true,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME,
        RENDER: 'true', HOST: '127.0.0.1', PORT: '0',
        PRIVATE_ACCESS_PASSWORD: password, YANDEX_BILLING: 'usage',
        LLM_BASE_URL: 'https://ai.api.cloud.yandex.net/v1',
        LLM_PROJECT: 'smoke-folder', LLM_MODEL: 'aliceai-llm-flash', LLM_API_KEY: 'unused-fixture'
      }
    });
    const exited = once(child, 'close');
    const stop = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    const deadline = setTimeout(stop, 15000);
    try {
      let origin;
      const output = createInterface({input: child.stdout});
      for await (const line of output) {
        const ready = /^Кинопамять · HTTP (\d+)$/.exec(line);
        if (ready) { origin = 'http://127.0.0.1:' + ready[1]; break; }
      }
      assert.ok(origin, 'The server exited without announcing its listening port');
      const headers = {authorization: 'Basic ' + Buffer.from('reviewer:' + password).toString('base64')};
      const get = (path, headers) => fetch(origin + path, {headers, redirect: 'error', signal: AbortSignal.timeout(4000)});
      assert.equal((await get('/health')).status, 401);
      assert.equal((await get('/health/ai-studio')).status, 401);
      const health = await get('/health', headers);
      assert.equal(health.status, 200);
      assert.equal((await health.json()).wikidataCards, 1000);
      const model = await get('/api/model', headers);
      assert.equal(model.status, 200);
      const info = await model.json();
      assert.equal(info.serverAvailable, true);
      assert.equal(info.serverModel, 'aliceai-llm-flash');
    } finally {
      clearTimeout(deadline);
      stop();
      await exited;
    }
  });
