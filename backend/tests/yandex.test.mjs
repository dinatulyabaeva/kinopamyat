import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {createYandexPlanner, createYandexUsagePlannerFromEnv, YANDEX_MODEL} from '../../model/yandex.mjs';
import {createYandexPlannerFromEnv} from '../../model/yandex-node.mjs';

const message = 'Хочется несколько эпизодов про затопленную станцию';
const decision = {decision: 'C', kind_quote: 'несколько эпизодов', query_quote: 'затопленную станцию', clarify: null};
const fixture = (result = decision) => ({
  status: 'completed',
  output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: JSON.stringify(result)}]}],
  usage: {input_tokens: 197, output_tokens: 37}
});
const plannerWith = (fetchImpl, settings) => createYandexPlanner({
  folderId: 'unit-test-folder', getToken: () => 'fixture-iam', fetchImpl, ...settings
});
const codeIs = code => error => error.code === code;

test('a redirect is a failed generation and never receives a second call', async () => {
  const hosts = [];
  const planner = plannerWith(async (url, init) => {
    hosts.push(new URL(url).hostname);
    assert.equal(init.redirect, 'manual');
    return Response.redirect('https://other.example/', 307);
  });
  await assert.rejects(planner({message}), codeIs('upstream_error'));
  assert.deepEqual(hosts, ['apps.ai.api.cloud.yandex.net']);
});

test('subscription fixture: fixed Responses endpoint, user IAM, Alice model, data minimisation, real usage fields', async () => {
  let requests = 0;
  const planner = plannerWith(async (url, req) => {
    requests++;
    assert.equal(url, 'https://apps.ai.api.cloud.yandex.net/v1/responses');
    assert.equal(req.redirect, 'manual');
    assert.equal(req.headers.Authorization, 'Bearer fixture-iam');
    assert.equal(req.headers['OpenAI-Project'], 'unit-test-folder');
    const body = JSON.parse(req.body);
    assert.equal(body.model, 'gpt://unit-test-folder/aliceai-llm-flash');
    assert.equal(body.store, false);
    assert.equal(body.temperature, 0);
    assert.ok(body.max_output_tokens <= 300);
    assert.match(body.instructions, /план поиска/u);
    assert.deepEqual(body.input, [{role: 'user', content: message}]);
    assert.ok(!req.body.includes('private-archive-sentinel'));
    return Response.json(fixture());
  });
  const plan = await planner({message, previous: {query: 'private-archive-sentinel', turn: 0}});
  assert.equal(plan.decision, 'C');
  assert.deepEqual(plan.filters, {kind: 'series'});
  assert.deepEqual(plan.evidence, {kind: decision.kind_quote, query: decision.query_quote});
  assert.equal(plan.query, decision.query_quote);
  assert.deepEqual(plan.usage, {model: YANDEX_MODEL, input_tokens: 197, output_tokens: 37});
  assert.equal(requests, 1);
  assert.deepEqual(planner.usage(), {attempts: 1, limit: 20});
});

test('follow-up format changes do not replace the prior plot; works with missing token counters', async () => {
  const raw = fixture(); delete raw.usage;
  const planner = plannerWith(async () => Response.json(raw));
  const plan = await planner({message, previous: {turn: 1}});
  assert.deepEqual(plan.filters, {kind: 'series'});
  assert.deepEqual(plan.evidence, {kind: decision.kind_quote});
  assert.ok(!Object.hasOwn(plan, 'query'));
  assert.equal(plan.usage.output_tokens, null);
});

test('rejects unsupported decisions, ungrounded plans, incomplete or ambiguous replies and refusals', async () => {
  const good = fixture().output[0];
  for (const output of [
    fixture({decision: 'C', kind_quote: 'левитирующий поезд'}), fixture({decision: 'B'}), fixture({}),
    fixture({...decision, decision: '__proto__'}), fixture({plan:decision, alternate:decision}),
    {...fixture(), status: 'incomplete'}, {...fixture(), error: {message:'private-provider-text'}},
    {...fixture(), output: [{type: 'reasoning'}]}, {...fixture(), output: [good, good]},
    {...fixture(), output: [{...good, status:'incomplete'}]},
    {...fixture(), output: [{...good, content:[...good.content, {type:'refusal', refusal:'private-provider-text'}]}]}
  ]) {
    const planner = plannerWith(async () => Response.json(output));
    await assert.rejects(planner({message}), error => {
      assert.equal(error.code, 'invalid_reply');
      assert.deepEqual(error.usage, {input_tokens:197, output_tokens:37});
      assert.doesNotMatch(error.message, /private-provider-text/);
      return true;
    });
    assert.equal(planner.usage().attempts,1);
  }
});

test('invalid replies preserve only available numeric provider counters', async () => {
  for (const [usage, expected] of [
    [{input_tokens:0, output_tokens:'secret', hidden:'secret'}, {input_tokens:0, output_tokens:null}],
    [{input_tokens:-3, output_tokens:7}, {input_tokens:null, output_tokens:7}],
    [undefined, undefined], [{input_tokens:true, output_tokens:-1}, undefined]
  ]) {
    const planner = plannerWith(async () => Response.json({...fixture({decision:'X'}), usage}));
    await assert.rejects(planner({message}), error => {
      assert.equal(error.code,'invalid_reply');
      assert.deepEqual(error.usage, expected);
      return true;
    });
  }
});

test('unverified optional fields cannot add search terms or filters to a genuine classification', async () => {
  const get = async fields => plannerWith(async () => Response.json(fixture(fields)))({message});
  const plan = await get({...decision, query_quote:'левитирующий поезд', clarify:'password', filters:{yearMin:2150}});
  assert.deepEqual(plan.filters, {kind:'series'});
  assert.deepEqual(plan.evidence, {kind:'несколько эпизодов'});
  assert.equal(plan.query, undefined);
  assert.equal(plan.clarify, null);

  const queryOnly = await get({...decision, kind_quote:'левитирующий поезд'});
  assert.equal(queryOnly.decision, 'C');
  assert.deepEqual(queryOnly.filters, {});
  assert.deepEqual(queryOnly.evidence, {query:'затопленную станцию'});
  const neutral = await get({decision:'A', kind_quote:'несколько эпизодов', query_quote:null});
  assert.deepEqual(neutral.filters, {});
  assert.deepEqual(neutral.evidence, {});
});

test('a wrapped plan for an explicitly named film still reaches MCP with the original title and year', async () => {
  const {runTurn} = await import('../agent.mjs');
  const {createMcpHandler} = await import('../mcp.mjs');
  const title = 'Матрица';
  const message = 'Найди фильм «Матрица» 1999 года';
  const text = 'Вот план: ```json ' + JSON.stringify({plan: {decision:' b ', kind_quote:'фильм', query_quote:'“Матрица”'}}) + ' ```';
  const raw = fixture();
  raw.output.unshift({type:'reasoning', content:[]});
  raw.output[1].content = [{type:'output_text', text:text.slice(0,16)}, {type:'output_text', text:text.slice(16)}];
  const serve = createMcpHandler([1999,2003].map(year => ({
    id:'fixture-'+year, title, year, kind:'film', genres:['фантастика'], description:'Учебная карточка', keywords:[]
  })));
  let calls=0;
  const planner = plannerWith(async () => { calls++; return Response.json(raw); });
  const result = await runTurn({message, mode:'agent', planner, mcpUrl:'https://fixture.test/mcp',
    fetchImpl:(url,options)=>serve(new Request(url,options))});
  assert.equal(calls,1);
  assert.equal(result.status,'results');
  assert.deepEqual(result.cards.map(card=>card.id), ['fixture-1999']);
  assert.deepEqual(result.trace.find(step=>step.method==='model/plan').result.evidence, {kind:'фильм', query:title});
  assert.deepEqual(result.trace.filter(step=>step.method==='tools/call').map(step=>step.name), ['search_catalog','get_cards']);
});

test('only explicitly accepting either format may clear kind; a plot-only decision leaves it untouched', async () => {
  const either = 'Подойдёт и фильм, и сериал';
  let planner = plannerWith(async () => Response.json(fixture({decision: 'D', kind_quote: either, query_quote: '', clarify: null})));
  assert.deepEqual((await planner({message: either})).filters, {kind: null});
  planner = plannerWith(async () => Response.json(fixture({decision: 'A', kind_quote: '', query_quote: 'станцию', clarify: 'genre'})));
  const plan = await planner({message});
  assert.deepEqual(plan.filters, {});
  assert.equal(plan.clarify, 'genre');
});

test('upstream failures stop after one request, expose no body and never retry using a paid endpoint', async () => {
  for (const [status, code] of [[400,'request_rejected'],[401,'authentication'],[403,'permission'],[404,'model_unavailable'],[429,'upstream_limit'],[503,'upstream_error']]) {
    let attempts = 0;
    const planner = plannerWith(async url => {
      attempts++;
      assert.equal(new URL(url).hostname, 'apps.ai.api.cloud.yandex.net');
      return new Response('secret-body-sentinel', {status});
    });
    await assert.rejects(planner({message}), error => error.code === code && !error.message.includes('secret-body-sentinel'));
    assert.equal(attempts, 1);
  }
});

test('concurrent requests respect the local limit even while acquiring credentials', async () => {
  let release;
  const barrier = new Promise(resolve => {release = resolve});
  let posts = 0;
  const planner = plannerWith(async () => {posts++; return Response.json(fixture())}, {
    maxCalls: 1, getToken: async () => {await barrier; return 'fixture-iam'}
  });
  const results = Promise.allSettled([planner({message}), planner({message})]);
  release();
  const outcomes = await results;
  assert.equal(posts, 1);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(item => item.status === 'rejected').reason.code, 'local_limit');
  assert.deepEqual(planner.usage(), {attempts: 1, limit: 1});
});

test('a timeout and pre-aborted caller are distinguishable; no request on an empty token', async () => {
  const planner = plannerWith(async (_url, {signal}) => {
    await sleep(1000, null, {signal});
    return Response.json(fixture());
  }, {timeoutMs: 100});
  await assert.rejects(planner({message}), codeIs('timeout'));
  await assert.rejects(planner({message, signal: AbortSignal.abort()}), {name: 'AbortError'});
  const missingToken = plannerWith(() => assert.fail('request should not be sent'), {getToken: () => ''});
  await assert.rejects(missingToken({message}), codeIs('configuration'));
  assert.equal(missingToken.usage().attempts, 0);
});

test('configuration refuses service-account API keys, provider overrides and invalid limits', () => {
  assert.throws(() => createYandexPlannerFromEnv({YANDEX_FOLDER_ID: 'folder', YANDEX_API_KEY: 'fixture-only'}), codeIs('configuration'));
  assert.throws(() => createYandexPlannerFromEnv({YANDEX_FOLDER_ID: 'folder', YANDEX_MODEL: 'external-model', YANDEX_IAM_TOKEN: 'fixture-only'}), codeIs('configuration'));
  assert.throws(() => plannerWith(null, {maxCalls: 0}), codeIs('configuration'));
  assert.throws(() => plannerWith(null, {folderId: 'https://invalid.example'}), codeIs('configuration'));
});

test('agent consumes the Alice fixture through search_catalog and get_cards on the main path', async () => {
  const {runTurn} = await import('../agent.mjs');
  const {createMcpHandler} = await import('../mcp.mjs');
  const base = {year: 2024, genres: ['приключения'], description: 'Два водолаза ищут затопленную станцию.', keywords: ['станция']};
  const catalog = [
    {...base, id: 'demo-film', title: 'Третья сирена', kind: 'film'},
    {...base, id: 'demo-series', title: 'Справочник водолаза', kind: 'series'}
  ];
  const handler = createMcpHandler(catalog);
  const result = await runTurn({
    message, mode: 'agent', planner: plannerWith(async () => Response.json(fixture())),
    mcpUrl: 'https://fixture.test/api/mcp', fetchImpl: (url, init) => handler(new Request(url, init))
  });
  assert.equal(result.status, 'results');
  assert.equal(result.metrics.model, YANDEX_MODEL);
  assert.equal(result.metrics.input_tokens, 197);
  assert.deepEqual(result.trace.filter(event => event.method === 'tools/call').map(event => event.name), ['search_catalog', 'get_cards']);
  assert.deepEqual(result.cards.map(card => card.id), ['demo-series']);
});

test('explicit usage billing sends RiskInsight-style key to the commercial Responses endpoint', async () => {
  const env = {
    YANDEX_BILLING: 'usage', LLM_MODEL: 'gpt://unit-test-folder/aliceai-llm-flash', LLM_PROJECT: 'unit-test-folder',
    LLM_BASE_URL: 'https://ai.api.cloud.yandex.net/v1/', LLM_API_KEY: 'fixture-service-account-key',
    YANDEX_IAM_TOKEN: 'must-not-be-forwarded', YANDEX_MAX_CALLS: '1'
  };
  let calls = 0;
  const planner = createYandexUsagePlannerFromEnv(env, {fetchImpl: async (url, req) => {
    calls++;
    assert.equal(url, 'https://ai.api.cloud.yandex.net/v1/responses');
    assert.equal(req.headers.Authorization, 'Api-Key fixture-service-account-key');
    assert.equal(req.headers['OpenAI-Project'], env.LLM_PROJECT);
    assert.equal(JSON.parse(req.body).model, env.LLM_MODEL);
    assert.equal(req.redirect, 'manual');
    return Response.json(fixture());
  }});
  assert.equal(planner.billingMode, 'usage');
  assert.equal((await planner({message})).decision, 'C');
  await assert.rejects(planner({message}), codeIs('local_limit'));
  assert.equal(calls, 1);

  for (const change of [
    {YANDEX_BILLING: undefined}, {YANDEX_BILLING: 'subscription'},
    {LLM_API_KEY: undefined}, {LLM_PROJECT: 'other-folder'},
    {LLM_BASE_URL: 'https://apps.ai.api.cloud.yandex.net/v1'}, {LLM_BASE_URL: 'https://external.invalid/v1'}
  ]) assert.throws(() => createYandexUsagePlannerFromEnv({...env, ...change}), codeIs('configuration'));
});

test('subscription-only factory ignores a simultaneous usage configuration, never uses the service key', async () => {
  const planner = createYandexPlannerFromEnv({
    YANDEX_BILLING: 'usage', LLM_API_KEY: 'must-not-be-forwarded', YANDEX_FOLDER_ID: 'unit-test-folder',
    YANDEX_IAM_TOKEN: 'fixture-iam', LLM_BASE_URL: 'https://ai.api.cloud.yandex.net/v1'
  }, {fetchImpl: async (url, req) => {
    assert.equal(url, 'https://apps.ai.api.cloud.yandex.net/v1/responses');
    assert.equal(req.headers.Authorization, 'Bearer fixture-iam');
    return new Response('', {status: 403});
  }});
  assert.equal(planner.billingMode, 'subscription');
  await assert.rejects(planner({message}), codeIs('permission'));
  assert.equal(planner.usage().attempts, 1);
});

test('bad credential characters are diagnosed before sending a model request', async () => {
  for (const token of ['пример-ключа', '«key»', '"example"', 'example\u0002key']) {
    const planner = plannerWith(() => assert.fail('No network request expected'), {getToken: () => token});
    await assert.rejects(planner({message}), error => error.code === 'configuration' && !error.message.includes(token));
    assert.equal(planner.usage().attempts, 0);
  }
});

test('connection failures name the failing stage without exposing request data or retrying', async () => {
  for (const [nodeCode, expected] of [
    ['EAI_AGAIN', 'upstream_dns'], ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'upstream_tls'],
    ['ENETUNREACH', 'upstream_connect'], ['UND_ERR_CONNECT_TIMEOUT', 'timeout'],
    ['ECONNRESET', 'upstream_disconnect'], ['OTHER', 'network']
  ]) {
    let attempts = 0;
    const planner = plannerWith(async () => {
      attempts++;
      const native = Object.assign(new Error('sensitive sentinel'), {code: nodeCode});
      throw new TypeError('fetch failed', {cause: new AggregateError([native])});
    });
    await assert.rejects(planner({message}), error => error.code === expected && !error.message.includes('sentinel'));
    assert.equal(attempts, 1);
  }
});

test('Render reports the status of listing models independently of generation and its allowance', async () => {
  const {modelRoutes} = await import('../../model/server.mjs');
  const env = {
    YANDEX_BILLING: 'usage', LLM_PROJECT: 'fixture-folder', LLM_MODEL: YANDEX_MODEL,
    LLM_BASE_URL: 'https://ai.api.cloud.yandex.net/v1', LLM_API_KEY: 'fixture-key'
  };
  const statuses = [200, 401, 403, 404, 429, 503, 302];
  const planner = createYandexUsagePlannerFromEnv(env, {fetchImpl: async (url, init) => {
    assert.equal(url, 'https://ai.api.cloud.yandex.net/v1/models');
    assert.equal(init.method, 'GET');
    assert.equal(init.headers.Authorization, 'Api-Key fixture-key');
    assert.equal(init.body, undefined);
    assert.equal(init.redirect, 'manual');
    return Response.json({data: 'private-sentinel'}, {status: statuses.shift()});
  }});
  const req = () => new Request('http://local/api/model/connection');
  const first = await modelRoutes(req(), env, planner);
  assert.equal(first.status, 200);
  const success = await first.json();
  assert.equal(success.ok, true);
  assert.match(success.message, /HTTP 200.*списка моделей.*Генерация не проверялась/u);
  for (const [status, code] of [[401, 'authentication'], [403, 'permission'], [404, 'upstream_error'],
    [429, 'upstream_limit'], [503, 'upstream_error'], [302, 'upstream_error']]) {
    const rejected = await modelRoutes(req(), env, planner);
    assert.equal(rejected.status, status === 429 ? 429 : 502);
    const body = await rejected.json();
    assert.equal(body.code, code);
    assert.ok(body.error.includes('HTTP ' + status));
    assert.match(body.error, /списка моделей.*Генерация не проверялась/u);
    assert.doesNotMatch(body.error, /плат[её]ж|баланс|модель недоступна|private-sentinel/iu);
  }
  assert.equal(planner.usage().attempts, 0);
  assert.equal((await modelRoutes(req())).status, 404);
  assert.deepEqual(statuses, []);
});

test('connection diagnostics distinguish TCP and HTTP timeouts without publishing addresses or exception text', async () => {
  const env = {
    YANDEX_BILLING: 'usage', LLM_PROJECT: 'fixture-folder', LLM_MODEL: YANDEX_MODEL,
    LLM_BASE_URL: 'https://ai.api.cloud.yandex.net/v1', LLM_API_KEY: 'fixture'
  };
  const native = (code, address) => Object.assign(new Error('secret upstream message'), {code, address, syscall:'connect'});
  const errors = [
    new AggregateError([native('ETIMEDOUT','192.0.2.1'), native('ENETUNREACH','2001:db8::1')]),
    Object.assign(new Error('secret upstream message'), {code:'UND_ERR_HEADERS_TIMEOUT'})
  ];
  const planner = createYandexUsagePlannerFromEnv(env, {fetchImpl: async () => {
    throw new TypeError('failed', {cause:errors.shift()});
  }});
  await assert.rejects(planner.checkConnection(), error =>
    error.code === 'timeout' && error.message.includes('IPv4 ETIMEDOUT') && error.message.includes('IPv6 ENETUNREACH') &&
    !/192\.0\.2|db8|secret/.test(error.message));
  await assert.rejects(planner.checkConnection(), error => error.code === 'timeout' && error.message.includes('HTTP-ответа'));
  assert.equal(planner.usage().attempts, 0);
  const slow = createYandexUsagePlannerFromEnv({...env, YANDEX_TIMEOUT_MS: 100}, {fetchImpl: async (_url, {signal}) => {
    await sleep(1000, null, {signal});
    assert.fail('diagnostic deadline should have expired');
  }});
  await assert.rejects(slow.checkConnection(), error =>
    error.code === 'timeout' && error.message.includes('HTTP-ответ') && error.message.includes('Этап задержки неизвестен'));
});
