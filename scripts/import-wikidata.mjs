#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {createCatalog} from '../backend/catalog.mjs';

const wikidata = 'https://www.wikidata.org/w/api.php';
const userAgent = 'KinopamyatCatalogue/2.0 (https://github.com/dinatulyabaeva/kinopamyat)';
const itemId = /^Q[1-9]\d*$/;
const seriesClasses = new Set(['Q5398426', 'Q1259759']);
const filmClasses = new Set(['Q11424', 'Q24869', 'Q24862', 'Q506240']);
const genresByLabel = new Map(Object.entries({
  'comedy film':'комедия', 'drama film':'драма', 'action film':'боевик', 'thriller film':'триллер',
  'horror film':'ужасы', 'science fiction film':'фантастика', 'adventure film':'приключения',
  'fantasy film':'фэнтези', 'crime film':'криминал', 'historical film':'история',
  'biographical film':'биография', 'documentary film':'документальный', 'animated film':'анимация',
  'family film':'семейный', 'musical film':'мюзикл', 'sports film':'спорт',
  'war film':'военный', 'western film':'вестерн', 'detective film':'детектив',
  'comedy television series':'комедия', 'television comedy':'комедия', 'television drama':'драма',
  'animated series':'анимация', 'animated television series':'анимация', 'anime':'аниме',
  'television documentary':'документальный', 'crime television series':'криминал',
  'science fiction television series':'фантастика', 'family television program':'семейный'
}));

export function parseLimit(value = '1000') {
  if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > 1000) {
    throw new Error('--limit должен быть целым числом от 1 до 1000');
  }
  return Number(value);
}

function bestValues(entity, property) {
  const claims = (entity.claims?.[property] || []).filter(c =>
    c.rank !== 'deprecated' && c.mainsnak?.snaktype === 'value' && c.mainsnak.datavalue);
  const preferred = claims.filter(c => c.rank === 'preferred');
  return (preferred.length ? preferred : claims).map(c => c.mainsnak.datavalue.value);
}

function labels(entity) {
  const result = {};
  for (const lang of ['ru','en','mul']) {
    const value = entity?.labels?.[lang]?.value?.trim();
    if (value && !itemId.test(value)) result[lang] = value;
  }
  return result;
}

function genreIds(entity) {
  return bestValues(entity, 'P136').map(v => v?.id).filter(id => itemId.test(id));
}

export function toCard(entity, genreLabels = new Map()) {
  if (!entity || entity.missing !== undefined || !itemId.test(entity.id)) return null;
  const types = bestValues(entity, 'P31').map(v => v?.id);
  const kind = types.some(id => seriesClasses.has(id)) ? 'series' :
    types.some(id => filmClasses.has(id)) ? 'film' : null;
  const {ru, en, mul} = labels(entity);
  const title = ru || en || mul;
  if (!kind || !title) return null;

  const properties = kind === 'series' ? ['P580', 'P577'] : ['P577'];
  let year;
  for (const property of properties) {
    const releaseYears = bestValues(entity, property)
      .filter(v => v?.precision >= 9)
      .map(v => Number(/^\+(\d+)-/.exec(v.time)?.[1]))
      .filter(y => Number.isInteger(y) && y >= 1888 && y <= new Date().getUTCFullYear() + 2);
    if (releaseYears.length) { year = Math.min(...releaseYears); break; }
  }
  if (!year) return null;
  const originalTitles = bestValues(entity, 'P1476').map(v => v?.text?.trim());
  const aliases = [...new Set([ru, en, mul, ...originalTitles, ...['ru','en','mul'].flatMap(lang =>
    (entity.aliases?.[lang] || []).map(a => a.value?.trim()))].filter(a => a && a !== title && !itemId.test(a)))].slice(0,20);
  const suppliedGenres = genreIds(entity).map(id => genreLabels.get(id)).filter(Boolean);
  const genres = [...new Set(suppliedGenres.map(label =>
    genresByLabel.get(label.en?.toLowerCase()) || label.ru || label.en || label.mul).filter(Boolean))].slice(0,12);
  const imdb = bestValues(entity, 'P345').find(id => /^tt\d+$/.test(id));
  const description = entity.descriptions?.ru?.value || entity.descriptions?.en?.value ||
    'Описание отсутствует в Wikidata.';
  return {
    id:'wd_' + entity.id, title, kind, year, genres, description, aliases,
    keywords:[...new Set([...aliases, ...suppliedGenres.flatMap(g => [g.ru, g.en, g.mul]).filter(Boolean)])].slice(0,40),
    externalIds:{wikidata:entity.id, ...(imdb ? {imdb} : {})}
  };
}

async function requestJson(endpoint, params) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams({format:'json', formatversion:'2', maxlag:'5', ...params});
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let retryAfter = 0;
    let retryable = true;
    try {
      const response = await fetch(url, {
        headers:{'User-Agent':userAgent, Accept:'application/json'},
        signal:AbortSignal.timeout(45000)
      });
      if (!response.ok) {
        const raw = response.headers.get('Retry-After');
        retryAfter = raw ? (Number.isFinite(Number(raw)) ? Number(raw) * 1000 : Date.parse(raw) - Date.now()) : 0;
        retryable = [408,429,500,502,503,504].includes(response.status);
        await response.body?.cancel();
        throw new Error('HTTP ' + response.status);
      }
      const data = await response.json();
      if (data.error) {
        retryable = ['maxlag','ratelimited','readonly'].includes(data.error.code);
        throw new Error(data.error.code + ': ' + data.error.info);
      }
      return data;
    } catch (error) {
      lastError = new Error(url.hostname + ' ' + params.action + ': ' + error.message, {cause:error});
      if (attempt === 4 || !retryable || retryAfter > 120000) throw lastError;
      const delay = Math.max(2000 * 2 ** (attempt - 1), retryAfter || 0);
      console.warn(lastError.message + '; повтор через ' + Math.ceil(delay / 1000) + ' с');
      await pause(delay);
    }
  }
  throw lastError;
}

async function entities(ids, props, request) {
  const result = new Map();
  for (let offset = 0; offset < ids.length; offset += 25) {
    const batch = ids.slice(offset, offset + 25);
    const data = await request(wikidata, {action:'wbgetentities', ids:batch.join('|'), languages:'ru|en|mul', props});
    if (!data.entities || typeof data.entities !== 'object') throw new Error('Wikidata не вернула entities');
    for (const id of batch) {
      const entity = data.entities[id];
      if (entity?.id === id) result.set(id, entity);
    }
  }
  return result;
}

export async function loadCatalogue(limit, request = requestJson) {
  limit = parseLimit(limit);
  const cards = new Map();
  const genreLabels = new Map();
  const seriesTarget = limit > 1 ? Math.max(1, Math.round(limit / 5)) : 0;
  for (const [type, kind, target] of [['Q11424', 'film', limit - seriesTarget], ['Q5398426', 'series', seriesTarget]]) {
    const examined = new Set();
    let accepted = 0;
    let next = {};
    while (next && accepted < target) {
      const data = await request(wikidata, {
        action:'query', list:'search', srsearch:'haswbstatement:P31=' + type + ' haslabel:ru',
        srnamespace:'0', srlimit:'250', srprop:'', ...next
      });
      if (!Array.isArray(data.query?.search)) throw new Error('Wikidata не вернула результаты поиска ' + kind);
      const ids = [...new Set(data.query.search.map(hit => hit.title)
        .filter(id => itemId.test(id) && !examined.has(id)))];
      for (const id of ids) examined.add(id);
      const previousOffset = next.sroffset || 0;
      next = data.continue;
      if (next && !(Number(next.sroffset) > previousOffset)) throw new Error('Wikidata повторила страницу поиска ' + kind);
      for (let i = 0; i < ids.length && accepted < target; i += 10) {
        const batch = await entities(ids.slice(i,i + 10), 'labels|descriptions|aliases|claims', request);
        const eligible = [...batch.values()].filter(entity => toCard(entity)?.kind === kind);
        const missingGenres = [...new Set(eligible.flatMap(genreIds))].filter(id => !genreLabels.has(id));
        if (missingGenres.length) {
          const found = await entities(missingGenres, 'labels', request);
          for (const id of missingGenres) genreLabels.set(id, labels(found.get(id)));
        }
        for (const e of eligible) {
          if (accepted === target) break;
          const card = toCard(e, genreLabels);
          if (cards.has(card.id)) continue;
          cards.set(card.id, card);
          accepted++;
        }
      }
      console.log(kind + ': ' + accepted + '/' + target);
    }
    if (accepted !== target) throw new Error(kind + ': получено ' + accepted + ' из ' + target + ' карточек. Файлы не изменены.');
  }
  if (cards.size !== limit) throw new Error('Получено ' + cards.size + ' из ' + limit + ' карточек. Файлы не изменены.');
  const sorted = [...cards.values()].sort((a,b) => a.title.localeCompare(b.title,'ru') || a.id.localeCompare(b.id));
  createCatalog(sorted);
  return sorted;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--limit')) throw new Error('Использование: node scripts/import-wikidata.mjs [--limit 1000]');
  const limit = parseLimit(args[1]);
  const cards = await loadCatalogue(limit);
  const dir = fileURLToPath(new URL('../data/', import.meta.url));
  const cataloguePath = join(dir, 'wikidata-catalog.json');
  const manifestPath = join(dir, 'wikidata-import-manifest.json');
  const bytes = JSON.stringify(cards, null, 2) + '\n';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const series = cards.filter(c => c.kind === 'series').length;
  const manifest = {
    source:'Wikidata', endpoint:wikidata,
    retrievedAt:new Date().toISOString(), count:cards.length, films:cards.length-series, series, sha256
  };
  const suffix = '.' + process.pid + '.tmp';
  const previousManifest = await readFile(manifestPath, 'utf8').catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return '{}';
  });
  const previous = JSON.parse(previousManifest);
  const previousBytes = await readFile(cataloguePath).catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return Buffer.alloc(0);
  });
  if (previous.sha256 === sha256 && createHash('sha256').update(previousBytes).digest('hex') === sha256) {
    console.log('Каталог уже содержит эти ' + cards.length + ' проверенных карточек.');
    return;
  }
  try {
    await writeFile(cataloguePath + suffix, bytes);
    await writeFile(manifestPath + suffix, JSON.stringify(manifest, null, 2) + '\n');
    await rename(cataloguePath + suffix, cataloguePath);
    await rename(manifestPath + suffix, manifestPath);
  } finally {
    await Promise.all([cataloguePath,manifestPath].map(p => rm(p + suffix, {force:true})));
  }
  console.log(JSON.stringify(manifest,null,2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
