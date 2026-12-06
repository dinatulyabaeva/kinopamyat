import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRouter} from '../site/router.mjs';

const setup = 'https://site.example/alice/setup';
const router = hostedIdentity => makeRouter({catalog: [], read: async () => undefined, hostedIdentity});

test('public Site offers a fixed top-level ChatGPT sign-in and a link to search', async () => {
  const route = router(true);
  const page = await route(new Request(setup + '?return_to=https://other.example'));
  assert.equal(page.status, 200);
  assert.match(page.headers.get('cache-control'), /private, no-store/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await page.text();
  assert.match(html, /href="\/signin-with-chatgpt\?return_to=%2Falice%2Fsetup" target="_top"/);
  assert.match(html, /href="\/">Перейти к поиску/);
  assert.doesNotMatch(html, /other\.example|<input\b|<script\b|LLM_API_KEY/);
  assert.equal((await router(false)(new Request(setup))).status, 404);
});

test('signed-in Site visitor sees only their own escaped ID and static settings instructions', async () => {
  const env = {YANDEX_OWNER_USER_ID: 'other-owner-fixture', LLM_API_KEY: 'secret-value-fixture', LLM_PROJECT: 'private-project-fixture'};
  const route = router(true);
  const first = new Request(setup + '/', {headers: {
    'oai-authenticated-user-id': '<id>&"', 'oai-authenticated-user-email': 'secret-address@example.test'
  }});
  const html = await (await route(first, env)).text();
  assert.match(html, /<code>&lt;id&gt;&amp;&quot;<\/code>/);
  assert.match(html, /YANDEX_OWNER_USER_ID/);
  assert.match(html, /LLM_API_KEY/);
  assert.doesNotMatch(html, /<id>|fixture|secret-address|signin-with-chatgpt|<form\b|<input\b/);
  const second = new Request(setup, {headers: {'oai-authenticated-user-id': 'another-user'}});
  const other = await (await route(second, env)).text();
  assert.match(other, /<code>another-user<\/code>/);
  assert.doesNotMatch(other, /&lt;id&gt;|fixture/);
});

test('setup page handles HEAD without content and never accepts submitted data', async () => {
  const route = router(true);
  const head = await route(new Request(setup, {method: 'HEAD'}));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const submitted = await route(new Request(setup, {method: 'POST', body: 'unused'}));
  assert.equal(submitted.status, 405);
  assert.equal(submitted.headers.get('allow'), 'GET, HEAD');
});
