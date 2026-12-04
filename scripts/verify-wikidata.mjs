import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createMcpClient} from '../backend/mcp.mjs';
import {makeRouter} from '../site/router.mjs';

const readData = name => readFile(new URL('../data/' + name, import.meta.url), 'utf8');
const bytes = await readData('wikidata-catalog.json');
const cards = JSON.parse(bytes);
const manifest = JSON.parse(await readData('wikidata-import-manifest.json'));
assert.equal(cards.length, 1000, 'The published Wikidata sample must contain 1000 records');
assert.equal(manifest.count, cards.length);
assert.equal(manifest.sha256, createHash('sha256').update(bytes).digest('hex'));
const ids = new Set();
for (const {id, title, kind, year, externalIds} of cards) {
  const qid = externalIds?.wikidata;
  assert.match(qid ?? '', /^Q[1-9]\d*$/);
  assert.equal(id, 'wd_' + qid);
  assert.ok(!ids.has(qid), 'Duplicate Wikidata record ' + qid);
  ids.add(qid);
  assert.ok(title.trim() && title !== qid);
  assert.ok(['film', 'series'].includes(kind) && Number.isInteger(year));
}
const films = cards.filter(card => card.kind === 'film').length;
assert.equal(manifest.films, films);
assert.equal(manifest.series, cards.length - films);
assert.ok(films > 0 && films < cards.length, 'Both films and series must be present');
const route = makeRouter({
  catalog: JSON.parse(await readData('catalog.json')),
  wikidataCatalog: cards,
  watchCatalog: JSON.parse(await readData('watch-catalog.json')),
  watchOffers: JSON.parse(await readData('watch-offers.json')),
  read: async () => null
});
const health = await (await route(new Request('http://local/health'))).json();
assert.equal(health.wikidataCards, cards.length);
const client = createMcpClient('http://local/api/mcp', {
  fetchImpl: (url, options) => route(new Request(url, options))
});
for (const kind of ['film', 'series']) {
  const sample = cards.find(card => card.kind === kind);
  const hits = await client.call('search_catalog', {
    scope: 'catalog', query: sample.title, filters: {kind, yearMin: sample.year, yearMax: sample.year}, limit: 20
  });
  assert.ok(hits.candidates.some(hit => hit.id === sample.id), 'Missing search hit ' + sample.id);
  const result = await client.call('get_cards', {ids: [sample.id]});
  assert.equal(result.cards[0]?.externalIds.wikidata, sample.externalIds.wikidata);
}
console.log(`Validated ${cards.length} unique Wikidata records: ${films} films and ${cards.length - films} series. MCP search and card retrieval passed.`);
