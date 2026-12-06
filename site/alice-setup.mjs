const pageHeaders = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-store',
  'vary': 'Cookie, oai-authenticated-user-id',
  'content-security-policy': "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex'
};

function escapeText(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function signedInInstructions(id) {
  return `<h2>Ваш идентификатор на этом сайте</h2>
<pre><code>${escapeText(id)}</code></pre>
<p>Если вас пригласили проверить проект, передайте этот идентификатор владелице «Кинопамяти».</p>
<h2>Если вы владелица сайта</h2>
<ol>
<li>В ChatGPT откройте <strong>Sites → Кинопамять → … → Settings</strong> и найдите переменные окружения.</li>
<li>Сохраните идентификатор выше в <code>YANDEX_OWNER_USER_ID</code>. Добавьте <code>LLM_API_KEY</code> как <strong>Secret</strong> и вставьте секретную часть своего API-ключа Yandex AI Studio.</li>
<li>Примените настройки и опубликуйте изменения. Перейдите к поиску и убедитесь, что выбран режим <strong>Alice AI Flash</strong>. Нажмите на пример про «Бриллиантовую руку». Он отправит запрос с оплатой за токены.</li>
</ol>
<p>Размещённый сервис вызывает AI Studio в режиме оплаты по потреблению. <a href="/alice">Подробнее о режимах Алисы</a>.</p>`;
}

export function aliceSetupPage(request) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, {status: 405, headers: {...pageHeaders, allow: 'GET, HEAD'}});
  }
  const id = request.headers.get('oai-authenticated-user-id');
  const content = id ? signedInInstructions(id) : `<p class="setup-lead">Войдите, чтобы получить свой идентификатор для подключения Алисы к «Кинопамяти».</p>
<p><a href="/signin-with-chatgpt?return_to=%2Falice%2Fsetup" target="_top">Войти через ChatGPT</a></p>`;
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Подключение Алисы · Кинопамять</title><link rel="stylesheet" href="/ui/styles.css"><link rel="icon" href="/ui/assets/favicon.svg"></head>
<body><header class="top shell"><a class="brand" href="/"><span class="brandmark" aria-hidden="true"></span>Кинопамять</a></header>
<main class="shell setup"><h1>Подключение Алисы</h1>${content}<p class="setup-links"><a href="/">Перейти к поиску фильмов</a></p></main></body></html>`;
  return new Response(request.method === 'HEAD' ? null : html, {headers: pageHeaders});
}
