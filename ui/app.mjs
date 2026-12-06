import {catalogSummary} from './catalog-status.mjs';
import {aliceRunReceipt} from './model-receipt.mjs';
import {practiceRecord,practiceText} from './practice.mjs';
import {describeConditions,describeOffer,watchExplanation} from './watch.mjs';
const $ = (selector) => document.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const el = (tag, className, content) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== null && content !== undefined) node.textContent = String(content);
  return node;
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

const settings = $('#settings');
const info = { serverAvailable: null, serverModel: '', browserModel: 'Qwen', downloadLabel: '', browserAllowed: true };
const modes = {
  rules: { label: 'Поиск по правилам', engine: 'rules', description: 'Поиск с памятью диалога и одним уточняющим вопросом, без вызовов LLM.' },
  baseline: { label: 'Обычный поиск BM25', engine: 'baseline', description: 'Поиск по словам и фильтрам. Каждый запрос выполняется отдельно.' },
  server: { label: 'LLM на сервере', engine: 'agent' },
  browser: { label: 'LLM в браузере', engine: 'agent' }
};
let selectedMode = 'browser';
let manuallySelected = false;
let busy = false;
let turnState = null;
const practiceTurns = [];
let activeRequest = null;
let pendingModel = null;
let settingsEpoch = 0;
let transcriptEpoch = 0;
const planners = new Map();
let modulePromise = null;
let modelInfoReady;
let modelStatusError = '';
let queuedMessage = null;
let routerBusy = false;
let router = {available:false, connected:false, models:[]};
const draftKey = 'kinopamyat.openrouter.pending';
const authMessages = {
  cancelled:'Вход в OpenRouter отменён.',
  expired:'Время входа истекло. Можно начать заново.',
  failed:'OpenRouter не подтвердил подключение. Попробуйте войти ещё раз.'
};

async function modelModule() {
  if (!modulePromise) modulePromise = import('/model/planner.mjs').catch((error) => { modulePromise = null; throw error; });
  return modulePromise;
}

function progressText(progress) {
  if (typeof progress === 'string') return progress;
  if (Number.isFinite(progress?.progress)) return 'Загружено ' + Math.round(progress.progress) + ' %';
  return 'Загружаем и запускаем языковую модель…';
}

function showDialog(dialog) {
  if (!dialog.open) dialog.showModal();
}

function announce(text) {
  $('#announcer').textContent = text;
}

function updateLabels() {
  for (const node of all('[data-mode-label]')) {
    if (!manuallySelected && info.serverAvailable === null) {
      node.textContent = modelStatusError ? 'Проверить подключение модели' : 'Проверяем модель…';
      continue;
    }
    node.textContent = selectedMode === 'browser' && !planners.has('browser')
      ? 'LLM в браузере · Первый запуск'
      : modes[selectedMode].label + ' · Изменить';
  }
  $('#next-label').textContent = selectedMode === 'baseline' ? 'Новый самостоятельный запрос' : 'Уточнить запрос';
  $('#next-input').placeholder = selectedMode === 'baseline' ? 'Укажите все условия поиска' : 'Например, только сериал';
}

function chooseMode(mode) {
  selectedMode = mode;
  manuallySelected = true;
  updateLabels();
  renderOptions();
  announce('Выбран режим: ' + modes[mode].label);
}

async function getActivePlanner(mode, signal, onProgress) {
  if (!['server', 'browser'].includes(mode)) return null;
  if (!planners.has(mode)) {
    const api = await modelModule();
    const planner = await api.getPlanner({ provider: mode, onProgress, signal });
    signal?.throwIfAborted();
    if (typeof planner !== 'function') throw Error('Не удалось запустить языковую модель.');
    planners.set(mode, planner);
  }
  return planners.get(mode);
}

function acceptMode(mode) {
  const message = queuedMessage;
  queuedMessage = null;
  pendingModel = null;
  chooseMode(mode);
  settings.close();
  if (message) send(message);
}

async function switchMode(mode) {
  if (mode === 'browser' && info.browserAllowed === false) return;
  if (pendingModel) pendingModel.abort();
  pendingModel = null;
  const version = ++settingsEpoch;
  const status = $('#model-status');
  status.textContent = '';
  if (mode !== 'browser' || planners.has(mode)) {
    acceptMode(mode);
    return;
  }
  const controller = new AbortController();
  pendingModel = controller;
  renderOptions();
  status.textContent = 'Подготовка модели…';
  try {
    const planner = await getActivePlanner('browser', controller.signal, (v) => {
      if (version === settingsEpoch) status.textContent = progressText(v);
    });
    if (version !== settingsEpoch || controller.signal.aborted) return;
    if (planner) { status.textContent = ''; acceptMode(mode); }
  } catch (err) {
    if (version === settingsEpoch) {
      status.textContent = 'Модель не подключена. ' + friendlyError(err);
      announce(status.textContent);
    }
  } finally {
    if (version === settingsEpoch) { pendingModel = null; renderOptions(); }
  }
}

function renderOptions() {
  const holder = $('#mode-options');
  holder.replaceChildren();
  const items = [];
  if (modelStatusError) {
    const retry = el('button', 'mode-option', 'Проверить подключение снова');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      retry.disabled = true;
      retry.textContent = 'Проверяем…';
      modelInfoReady = detectModel();
    });
    holder.append(el('p', '', 'Статус серверной модели неизвестен. ' + modelStatusError), retry);
  } else if (info.serverAvailable === false) {
    const note = el('p', '', 'В этой сессии серверная модель недоступна. ');
    const help = el('a', 'text-link', 'Подключение Алисы');
    help.href = '/alice';
    note.append(help);
    holder.append(note);
  }
  renderRouterControls();
  $('.mode-help').textContent = queuedMessage
    ? 'Для запроса «' + queuedMessage.slice(0,100) + (queuedMessage.length > 100 ? '…' : '') + '» выберите запуск LLM или один из режимов без загрузки.'
    : 'Выбранный режим действует со следующего сообщения.';
  if (info.serverAvailable && !router.connected) items.push(['server', modes.server.label, 'Подключённая модель ' + (info.serverModel || '') + ' строит план поиска.']);
  let label = planners.has('browser') ? 'LLM в браузере' : 'Загрузить LLM в браузер';
  let hint = 'Модель ' + (info.browserModel || '') + ' загружается на это устройство. ' +
    (info.downloadLabel || 'Первый запуск может занять несколько минут и потребовать значительного объёма трафика.') +
    ' Выбор этого пункта начнёт загрузку.';
  if (pendingModel) { label = 'Модель загружается…'; hint = 'Можно отменить загрузку, закрыв окно или выбрав другой режим.'; }
  if (planners.has('browser')) hint = 'Модель уже подключена в этой вкладке и строит план поиска на устройстве.';
  if (!modelStatusError && info.browserAllowed !== false) items.push(['browser', label, hint]);
  items.push(['rules', modes.rules.label, modes.rules.description], ['baseline', modes.baseline.label, modes.baseline.description]);
  for (const [mode, title, description] of items) {
    const b = el('button', 'mode-option');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(mode === selectedMode));
    b.disabled = mode === 'browser' && Boolean(pendingModel);
    b.append(el('strong', '', title), el('small', '', description));
    b.addEventListener('click', () => switchMode(mode));
    holder.append(b);
  }
}

async function getRouterStatus() {
  try {
    const response = await fetch('/api/openrouter/status', {cache:'no-store'});
    if (response.ok) return await response.json();
  } catch { /* Local deployments may have no OpenRouter connection. */ }
  return {available:false, connected:false, models:[]};
}

function renderRouterControls() {
  const available = router.available && info.browserAllowed !== false;
  $('#router-controls').hidden = !available;
  for (const form of all('[data-router-login]')) form.hidden = !available || router.connected;
  $('#router-account').hidden = !available || !router.connected;
  if (!available || !router.connected) return;
  const select = $('#router-model');
  select.replaceChildren(...router.models.map(({id,label}) => {
    const option = el('option', '', label);
    option.value = id;
    option.selected = id === router.model;
    return option;
  }));
  for (const control of [select, $('#router-use'), $('#router-disconnect')]) control.disabled = routerBusy;
}

async function updateConnection() {
  const [config, status] = await Promise.all([(await modelModule()).getModelInfo(), getRouterStatus()]);
  Object.assign(info,config);
  modelStatusError = '';
  router = status;
  if (router.connected) {
    const selected = router.models.find(option => option.id === router.model);
    modes.server.label = 'OpenRouter · ' + (selected?.label.split(' · ')[0] || router.model);
  } else {
    modes.server.label = info.serverModel === 'aliceai-llm-flash' ? 'Alice AI Flash' : 'LLM на сервере';
  }
}

async function applyRouterChange(action) {
  if (routerBusy) return;
  const model = $('#router-model').value;
  routerBusy = true;
  for (const control of [$('#router-model'), $('#router-use'), $('#router-disconnect')]) control.disabled = true;
  const label = $('#model-status');
  label.textContent = '';
  try {
    const response = await fetch('/api/openrouter/' + action, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(action === 'model' ? {model} : {})
    });
    if (!response.ok) throw Error((await response.json()).error || 'Не удалось сохранить настройки OpenRouter.');
    await updateConnection();
    planners.delete('server');
    if (action === 'model' && router.connected) {
      acceptMode('server');
      if (!busy) ($('#conversation').hidden ? $('#start-input') : $('#next-input')).focus();
    } else {
      if (selectedMode === 'server') selectedMode = info.serverAvailable ? 'server' : 'browser';
      label.textContent = 'Аккаунт OpenRouter отключён от этой сессии.';
      updateLabels();
    }
  } catch (error) {
    label.textContent = friendlyError(error);
  } finally {
    routerBusy = false;
    renderOptions();
  }
}

function savePendingRequest() {
  // Save only an explicitly submitted synthetic search while its owner signs in.
  if (!queuedMessage || turnState || info.browserAllowed === false) return;
  try {
    sessionStorage.setItem(draftKey, JSON.stringify({text:queuedMessage, at:Date.now()}));
  } catch { /* Login still works when session storage is unavailable. */ }
}

function takePendingRequest() {
  try {
    const saved = sessionStorage.getItem(draftKey);
    sessionStorage.removeItem(draftKey);
    if (!saved) return '';
    const {text, at} = JSON.parse(saved);
    if (typeof text === 'string' && text.length <= 1000 && Date.now() - at < 600_000) return text;
  } catch { /* No saved request. */ }
  return '';
}

let privateCatalog = false;

function showPrivateCatalog() {
  privateCatalog = true;
  $('#catalog-summary').textContent = catalogSummary({catalog: 'private'});
  $('.examples').hidden = true;
  for (const section of all('[data-public-watch]')) section.hidden = true;
  $('#hosted-alice-link').hidden = true;
  $('.hero-intro').textContent = 'Опишите сцену, вспомните деталь сюжета или задайте условия для поиска.';
  $('#start-input').placeholder = 'Что вы помните о фильме?';
  $('#about .dialog-body p').textContent = 'Сервис ищет по подключённому закрытому каталогу. Укажите название, жанр, год или детали сюжета, затем уточните запрос.';
}

async function showCatalogStatus() {
  try {
    const response = await fetch('/health', {cache: 'no-store'});
    if (!response.ok) return;
    const health = await response.json();
    if (health.catalog === 'private') {
      showPrivateCatalog();
      return;
    }
    const summary = catalogSummary(health);
    if (!summary || privateCatalog) return;
    $('#catalog-summary').textContent = summary;
    $('.examples').hidden = false;
    $('[data-wikidata-example]').hidden = !(health.wikidataCards > 0);
    for (const section of all('[data-public-watch], .sample-watch')) section.hidden = !(health.watchCards > 0);
    $('#hosted-alice-link').hidden = health.aliceSetup !== '/alice/setup';
  } catch { /* Keep the catalogue label neutral when counts are unavailable. */ }
}

async function detectModel() {
  try {
    await updateConnection();
    if (!manuallySelected && !turnState && !busy) {
      selectedMode = info.serverAvailable ? 'server' : (info.browserAllowed === false ? 'rules' : 'browser');
    }
    if (info.browserAllowed === false) showPrivateCatalog();
  } catch (error) {
    info.serverAvailable = null;
    modelStatusError = friendlyError(error);
    router = {available:false, connected:false, models:[]};
  }
  updateLabels();
  renderOptions();
}

function friendlyError(err) {
  if (err?.name === 'AbortError') return 'Запрос отменён.';
  const msg = String(err?.message ?? err ?? '').slice(0, 380);
  if (/failed to fetch|networkerror|load failed|fetch failed|module script|importing a module/i.test(msg)) {
    return 'Не удалось связаться с сервисом. Проверьте подключение и повторите запрос.';
  }
  return msg || 'Возникла ошибка при поиске. Попробуйте ещё раз.';
}

function humanTime(ms) {
  if (!Number.isFinite(ms)) return '';
  return ms < 1000 ? Math.round(ms) + ' мс' : (ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' с';
}

function externalLink(address, label, className) {
  const link = el('a', className, label);
  link.href = address;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function watchPanel(watch) {
  const section = el('section', 'watch-panel');
  section.append(el('h4', '', 'Где посмотреть'));
  if (watch.status !== 'match' || !watch.offers?.length) {
    section.append(el('p', 'watch-status', watchExplanation(watch)));
    return section;
  }
  for (const offer of watch.offers) {
    const {labels, link, source, checked} = describeOffer(offer);
    const row = el('div', 'watch-offer');
    row.append(el('strong', '', offer.provider));
    const facts = el('dl', 'watch-conditions');
    for (const [label, value] of labels) facts.append(el('dt', '', label), el('dd', '', value));
    row.append(facts);
    if (offer.instructions) row.append(el('p', 'watch-source', offer.instructions));
    const credit = el('p', 'watch-source', checked ? 'Сведения проверены ' + checked : 'Дата проверки не указана');
    if (source && source !== link) {
      credit.append(' · ', externalLink(source, 'Источник', 'text-link'));
    }
    row.append(credit);
    if (link) {
      const go = externalLink(link, 'Открыть публикацию', 'watch-open');
      go.setAttribute('aria-label', 'Открыть публикацию · ' + offer.provider);
      go.append(icon('corner'));
      row.append(go);
    }
    section.append(row);
  }
  return section;
}

function makeCard(card, offerLookup) {
  const article = el('article', 'film-card');
  const meta = el('div', 'film-meta');
  const values = [card.kind === 'series' ? 'Сериал' : 'Фильм', card.year, ...(card.genres || [])];
  values.filter((v) => v !== null && v !== undefined && v !== '').forEach((v, i) => {
    if (i) meta.append(el('span', 'sep', '·'));
    meta.append(el('span', '', v));
  });
  article.append(meta, el('h3', '', card.title), el('p', '', card.description || 'Описание в карточке отсутствует.'));
  if (card.reason) {
    const details = el('details');
    details.append(el('summary', '', 'Почему подходит'), el('p', 'reason', card.reason));
    article.append(details);
  }
  if (card.watch) article.append(watchPanel(card.watch));
  else if (offerLookup) {
    const lookup = el('button', 'border-btn watch-lookup', 'Где посмотреть?');
    lookup.type = 'button';
    lookup.addEventListener('click', () => send('Где посмотреть фильм «'+card.title+'»?'));
    article.append(lookup);
  }
  return article;
}

function asJson(value) {
  return JSON.stringify(value ?? null, null, 2) ?? '';
}

function receiptButton(receipt) {
  const button = el('button', 'border-btn', 'Скачать подтверждение вызова Алисы');
  button.type = 'button';
  button.addEventListener('click', () => {
    const exported = {...receipt, exportedAt: new Date().toISOString()};
    const url = URL.createObjectURL(new Blob([asJson(exported)], {type:'application/json'}));
    const link = el('a');
    link.href = url;
    link.download = 'kinopamyat-alice-run.json';
    link.hidden = true;
    button.after(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
  return button;
}

function showTrace(result, label, receipt) {
  const body = $('#trace-body');
  body.replaceChildren();
  const metrics = result.metrics || {};
  const summary = [label];
  if (Number.isFinite(metrics.latency_ms)) summary.push('Ответ за ' + humanTime(metrics.latency_ms));
  if (Number.isFinite(metrics.model_calls)) summary.push('Вызовов LLM: ' + metrics.model_calls);
  body.append(el('p', '', summary.join(' · ')));
  if (receipt) {
    body.append(receiptButton(receipt), el('p', '', 'Модель: ' + metrics.model));
  } else {
    let note = 'Подтверждение для этой реплики недоступно.';
    if (result.planFallback === 'invalid_reply') {
      note = 'Агент отклонил план Алисы и использовал правила поиска.';
    } else if (result.status !== 'error' && metrics.model_calls === 0) {
      note = 'Эта реплика прошла без вызова Алисы.';
    } else if (result.status !== 'error' && metrics.model_calls > 0 && metrics.model && metrics.model !== 'aliceai-llm-flash' && metrics.model !== 'LLM') {
      note = 'Для этой реплики использована модель ' + metrics.model + '.';
    }
    body.append(el('p', '', note));
  }
  if ((metrics.model || result.planFallback === 'invalid_reply') && metrics.model_calls > 0) {
    body.append(el('p', '', 'Токены: вход ' + (metrics.input_tokens ?? 'нет данных') +
      ', выход ' + (metrics.output_tokens ?? 'нет данных')));
  }
  for (const step of result.trace || []) {
    const details = el('details', 'trace-details');
    const text = [step.method, step.name !== step.method ? step.name : '', humanTime(step.ms)].filter(Boolean).join(' · ');
    details.append(el('summary', '', text), el('h3', '', 'Параметры'), el('pre', '', asJson(step.params)), el('h3', '', 'Ответ'), el('pre', '', asJson(step.result)));
    body.append(details);
  }
  if (!result.trace?.length) body.append(el('p', '', 'До обращения к инструментам выполнение не дошло.'));
  showDialog($('#trace'));
}

function setBusy(value) {
  busy = value;
  for (const node of all('.searchbox button,.sample,.watch-lookup,.mode-trigger,.mode-actions [type=submit]')) node.disabled = value;
  $('#next-input').disabled = value;
  $('#history').setAttribute('aria-busy', String(value));
}

function turnModeLabel(result, mode) {
  return result.planFallback === 'invalid_reply' ? 'Поиск по правилам' : modes[mode].label;
}

function renderAnswer(container, result, message, mode) {
  container.replaceChildren();
  const reply = el('div', 'reply');
  const headings = { results: 'Результаты поиска', clarify: 'Уточняющий вопрос', empty: 'Совпадений нет', error: 'Поиск прерван' };
  let heading = headings[result.status] || 'Ответ';
  if (result.watch && ['results', 'empty'].includes(result.status)) {
    if (result.watch.matched) heading = 'Где посмотреть';
    else if (result.cards?.length) heading = 'Условия просмотра не подтверждены';
    else heading = 'В подборке нет совпадений';
  }
  reply.append(el('h2', '', heading));
  if (result.planFallback === 'invalid_reply') {
    reply.append(el('p', 'concise-note', 'Алиса вернула непригодный план. Для поиска по каталогу использованы условия из вашей реплики.'));
  }
  if (result.watch) {
    const constraints = describeConditions(result.watch.filters);
    if (constraints) reply.append(el('p', 'watch-query', 'Условия просмотра · ' + constraints));
  }
  if (result.status === 'error') {
    reply.classList.add('is-warning');
    reply.append(el('p', '', friendlyError(result.message)));
    if (result.canSearchByRules && mode === 'server' && info.serverModel === 'aliceai-llm-flash' && !router.connected) {
      const recover = el('button', 'border-btn retry retry-catalog', 'Найти в каталоге без Алисы');
      recover.type = 'button';
      recover.title = 'Поиск по правилам для этого запроса. Выбранная модель сохранится для следующих сообщений.';
      recover.addEventListener('click', () => send(message, 'rules'), {once:true});
      reply.append(recover);
    }
    const retry = el('button', 'border-btn retry', 'Повторить запрос');
    retry.type = 'button';
    retry.addEventListener('click', () => send(message));
    reply.append(retry);
    if (mode === 'server' && info.canCheckConnection) {
      const check = el('button', 'border-btn retry', 'Проверить соединение с AI Studio');
      check.type = 'button';
      const status = el('p', 'concise-note', '');
      status.setAttribute('role', 'status');
      check.addEventListener('click', async () => {
        check.disabled = true;
        status.textContent = 'Проверяем доступ с сервера…';
        try {
          const response = await fetch('/api/model/connection', {cache:'no-store'});
          if (response.status === 401) throw Error('Войдите в сервис и повторите проверку.');
          const body = await response.json();
          status.textContent = response.ok ? body.message : body.error;
        } catch (error) { status.textContent = friendlyError(error); }
        finally { check.disabled = false; }
      });
      reply.append(check, status);
    }
    if (['server', 'browser'].includes(mode)) {
      const change = el('button', 'border-btn retry', 'Сменить режим');
      change.type = 'button';
      change.addEventListener('click', openSettings);
      reply.append(change);
    }
  } else if (result.status === 'clarify') {
    reply.append(el('p', '', result.question || result.message));
  } else if (result.status === 'empty') {
    reply.append(el('p', '', result.message || 'Уточните сюжет или измените ограничения.'));
  }
  if (result.cards?.length && result.status !== 'error') {
    if (result.status === 'clarify') reply.append(el('p', 'concise-note', 'Варианты для уточнения'));
    const list = el('div', 'card-list');
    for (const card of result.cards) list.append(makeCard(card, result.state?.catalogScope === 'watch' && mode !== 'baseline'));
    reply.append(list);
  }
  const meta = el('div', 'turn-meta');
  const open = el('button', 'trace-btn'); open.type = 'button';
  open.append(icon('code'), document.createTextNode('Ход поиска'));
  const modeLabel = turnModeLabel(result, mode);
  const receipt = aliceRunReceipt(result);
  open.addEventListener('click', () => showTrace(result, modeLabel, receipt));
  const time = humanTime(result.metrics?.latency_ms);
  const modelName = mode === 'server' && router.connected && result.metrics?.model
    ? 'OpenRouter · ' + result.metrics.model : modeLabel;
  meta.append(open);
  if (receipt) meta.append(receiptButton(receipt));
  meta.append(el('span', '', [modelName, time].filter(Boolean).join(' · ')));
  reply.append(meta);
  container.append(reply);
  announce([heading, result.question || result.message].filter(Boolean).join('. '));
}

function appendRequest(text, loading) {
  const article = el('article', 'turn');
  const request = el('div', 'request');
  const prompt = el('p');
  prompt.append(el('span', 'sr', 'Ваш запрос. '), document.createTextNode(text));
  request.append(prompt);
  article.append(request, loading);
  $('#history').append(article);
  return article;
}

async function send(raw, modeForThisTurn) {
  await modelInfoReady;
  if (busy) return;
  const message = raw.trim();
  if (!message) return;
  const mode = modeForThisTurn ?? selectedMode;
  if (!modeForThisTurn && ((modelStatusError && !manuallySelected) || (mode === 'browser' && !planners.has('browser')))) {
    queuedMessage = message;
    openSettings();
    return;
  }
  // Only the latest failed request can be replayed with its original dialogue context.
  $('#history .retry-catalog')?.remove();
  const epoch = transcriptEpoch;
  const controller = new AbortController();
  activeRequest = controller;
  const starting = !$('#home').hidden;
  const userInput = $('#next-input');
  $('#home').hidden = true;
  $('#conversation').hidden = false;
  $('#start-input').value = '';
  userInput.value = '';
  setBusy(true);
  const display = el('div');
  const waiting = el('div', 'pending');
  const waitText = el('span', '', ['server', 'browser'].includes(mode) ? 'Модель готовит план поиска…' : 'Ищем в каталоге…');
  waiting.append(el('span', 'spinner'), waitText);
  display.append(waiting);
  const article = appendRequest(message, display);
  if (starting) window.scrollTo(0, 0);
  else article.scrollIntoView({block:'start', behavior:'instant'});
  announce(waitText.textContent);
  let result;
  try {
    const engine = await import('/backend/agent.mjs');
    const planner = await getActivePlanner(mode, controller.signal, (v) => {waitText.textContent = progressText(v);});
    result = await engine.runTurn({
      message, state:turnState, mode:modes[mode].engine, mcpUrl:new URL('/api/mcp', location.origin),
      planner, plannerModel:mode === 'server' && !router.connected ? info.serverModel : undefined, signal:controller.signal
    });
    if (epoch !== transcriptEpoch) return;
    if (result.status !== 'error') {
      turnState = result.state;
      $('#session-scope').textContent = result.watch ? 'Официальные страницы просмотра' : 'Поиск по каталогу';
    }
  } catch (err) {
    result = {status:'error', message:friendlyError(err), trace:[], metrics:{}};
  } finally {
    if (epoch === transcriptEpoch) { setBusy(false); activeRequest = null; }
  }
  if (epoch !== transcriptEpoch) return;
  renderAnswer(display, result, message, mode);
  if(info.browserAllowed!==false){
    practiceTurns.push(practiceRecord(message,result,turnModeLabel(result, mode)));
    $('#practice-open').hidden=false;
  }
  if (result.status === 'clarify') $('#next-label').textContent = 'Ответить на уточнение';
  else updateLabels();
}

function resetSearch() {
  ++transcriptEpoch;
  if (activeRequest && selectedMode === 'browser') planners.delete('browser');
  activeRequest?.abort();
  activeRequest = null;
  turnState = null;
  $('#session-scope').textContent = 'Поиск по каталогу';
  practiceTurns.length=0;
  $('#practice-note').value='';
  $('#practice-open').hidden=true;
  setBusy(false);
  $('#history').replaceChildren();
  $('#next-input').value = '';
  $('#home').hidden = false;
  $('#conversation').hidden = true;
  updateLabels();
  $('#start-input').focus({preventScroll:true});
  window.scrollTo(0, 0);
}

function openSettings() {
  if (busy) return;
  $('#model-status').textContent = '';
  renderOptions();
  showDialog(settings);
}

for (const [form, field] of [['#start-form','#start-input'],['#next-form','#next-input']]) {
  $(form).addEventListener('submit', (event) => { event.preventDefault(); send($(field).value); });
}
for (const b of all('[data-query]')) b.addEventListener('click', () => send(b.dataset.query));
for (const b of all('.mode-trigger')) b.addEventListener('click', openSettings);
for (const b of all('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
for (const dialog of all('dialog')) dialog.addEventListener('click', (event) => {
  if (event.target !== dialog) return;
  const box = dialog.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
});
settings.addEventListener('close', () => {
  ++settingsEpoch;
  queuedMessage = null;
  pendingModel?.abort();
  pendingModel = null;
});
for (const form of all('[data-router-login]')) form.addEventListener('submit',savePendingRequest);
$('#router-use').addEventListener('click',() => applyRouterChange('model'));
$('#router-disconnect').addEventListener('click',() => applyRouterChange('disconnect'));
$('#practice-open').addEventListener('click',()=>showDialog($('#practice')));
$('#practice-form').addEventListener('submit',event=>{
  event.preventDefault();
  const notes=$('#practice-note').value.trim();
  if(!notes || !practiceTurns.length)return;
  const url=URL.createObjectURL(new Blob([practiceText(practiceTurns,notes)],{type:'text/markdown;charset=utf-8'}));
  const link=el('a');
  link.href=url;
  link.download='kinopamyat-personal-review.md';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  $('#practice').close();
});
$('#open-about').addEventListener('click', () => showDialog($('#about')));
$('#reset').addEventListener('click', resetSearch);
$('a.brand').addEventListener('click', (event) => {if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {event.preventDefault(); resetSearch();}});
updateLabels();
void showCatalogStatus();
modelInfoReady = detectModel();
modelInfoReady.then(() => {
  const current = new URL(location.href);
  const result = current.searchParams.get('openrouter');
  const requested = current.searchParams.get('connect') === 'openrouter';
  if (!result && !requested) return;
  current.searchParams.delete('openrouter');
  current.searchParams.delete('connect');
  history.replaceState(null,'',current);
  const draft = result ? takePendingRequest() : '';
  if (draft) $('#start-input').value = draft;
  if (result === 'connected' && router.connected && info.serverAvailable && draft) {
    send(draft);
    return;
  }
  openSettings();
  if (result === 'connected' && router.connected) {
    $('#model-status').textContent = 'Аккаунт подключён. Выберите модель или закройте окно, чтобы начать поиск.';
    $('#router-model').focus();
  } else if (Object.hasOwn(authMessages, result)) {
    $('#model-status').textContent = authMessages[result];
  } else if (!router.available) {
    $('#model-status').textContent = 'Вход через OpenRouter недоступен в этой версии сервиса.';
  }
});
