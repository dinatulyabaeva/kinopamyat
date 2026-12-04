import test from 'node:test';
import assert from 'node:assert/strict';
import {loadCatalogue, parseLimit, toCard} from '../../scripts/import-wikidata.mjs';

function claim(value, rank = 'normal') {
  return {rank, mainsnak: {snaktype: 'value', datavalue: {value}}};
}

function year(value, precision = 9, rank = 'normal') {
  return claim({time: '+' + value + '-01-01T00:00:00Z', precision}, rank);
}

function work(id, type = 'Q11424') {
  return {
    id,
    labels: {ru: {value: 'Пример ' + id}},
    claims: {P31: [claim({id: type})], P577: [year(2010)]}
  };
}

test('films use the earliest precise, non-deprecated release at best rank', () => {
  const film = work('Q101');
  film.claims.P580 = [year(1990)];
  film.claims.P577 = [
    year(1890, 9, 'deprecated'), year(1920), year(1960, 8, 'preferred'),
    year(2003, 9, 'preferred'), year(2002, 11, 'preferred')
  ];
  assert.equal(toCard(film).year, 2002);
  film.claims.P577 = [year(1980, 8), year(2000, 9, 'deprecated'), {mainsnak: {snaktype: 'novalue'}}];
  assert.equal(toCard(film), null);
});

test('series use the start date and fall back to publication when no suitable start date exists', () => {
  const series = work('Q102', 'Q5398426');
  series.claims.P580 = [year(2009)];
  assert.equal(toCard(series).year, 2009);
  series.claims.P580 = [year(1960, 7)];
  assert.equal(toCard(series).year, 2010);
});

test('only a canonical Wikidata work and a non-placeholder title are accepted', () => {
  for (const id of ['Q0', 'Q001', 'P123', 'Q12x']) {
    assert.equal(toCard(work(id)), null, id);
  }
  const film = work('Q103');
  film.labels = {ru: {value: ' Q103 '}, en: {value: 'Real English title'}};
  assert.equal(toCard(film).title, 'Real English title');
  film.labels.en.value = ' ';
  assert.equal(toCard(film), null);
  assert.equal(toCard({...work('Q104'), missing: true}), null);
  assert.equal(toCard(work('Q105', 'Q5')), null);
});

test('bounded entity reads follow continuation, deduplicate candidates and enrich only accepted kinds', async () => {
  const records = new Map(['Q11', 'Q12', 'Q13'].map(id => [id, work(id)]));
  const series = work('Q14', 'Q5398426');
  series.claims.P31.push(claim({id: 'Q11424'}));
  records.set(series.id, series);
  for (const item of records.values()) item.claims.P136 = [claim({id: 'Q88'})];
  const searchRequests = [];
  let labelRequests = 0;
  const request = async (url, params) => {
    assert.equal(url, 'https://www.wikidata.org/w/api.php');
    if (params.action === 'query') {
      const kind = params.srsearch.includes('Q5398426') ? 'series' : 'film';
      const offset = Number(params.sroffset ?? 0);
      searchRequests.push([kind, offset]);
      const titles = kind === 'series' ? ['Q14'] : offset === 0 ? ['Q11', 'Q14', 'Q11'] : ['Q11', 'Q12', 'Q13'];
      return {
        query: {search: titles.map(title => ({title}))},
        ...(kind === 'film' && offset === 0 ? {continue: {continue: '-||', sroffset: 2}} : {})
      };
    }
    assert.equal(params.action, 'wbgetentities');
    const ids = params.ids.split('|');
    assert.ok(ids.length > 0 && ids.length <= 50);
    assert.equal(new Set(ids).size, ids.length);
    if (params.props === 'labels') {
      assert.deepEqual(ids, ['Q88']);
      labelRequests++;
      return {entities: {Q88: {id: 'Q88', labels: {en: {value: 'comedy film'}}}}};
    }
    return {entities: Object.fromEntries(ids.map(id => [id, records.get(id)]))};
  };
  const cards = await loadCatalogue(4, request);
  assert.deepEqual(searchRequests, [['film', 0], ['film', 2], ['series', 0]]);
  assert.equal(labelRequests, 1);
  assert.deepEqual(new Set(cards.map(card => card.id)), new Set(['wd_Q11', 'wd_Q12', 'wd_Q13', 'wd_Q14']));
  assert.equal(cards.filter(card => card.kind === 'series').length, 1);
  assert.ok(cards.every(card => card.genres.includes('комедия')));
});

test('an exhausted source with missing entities cannot produce a partial catalogue', async () => {
  const request = async (_url, params) => {
    if (params.action === 'query') return {query: {search: [{title: 'Q21'}, {title: 'Q22'}]}};
    return {entities: {Q21: work('Q21'), Q22: {id: 'Q22', missing: true}, Q99: work('Q99')}};
  };
  await assert.rejects(loadCatalogue(3, request), /получено 1 из 2/i);
});

test('a non-advancing continuation is rejected', async () => {
  const request = async () => ({
    query: {search: []}, continue: {continue: '-||', sroffset: 0}
  });
  await assert.rejects(loadCatalogue(1, request), /страниц/i);
});

test('limits outside the supported range and non-integers fail before a request', () => {
  assert.equal(parseLimit('1000'), 1000);
  assert.equal(parseLimit('1'), 1);
  for (const value of ['0', '1001', '2.5', '', '-1', 'invalid']) {
    assert.throws(() => parseLimit(value), value);
  }
});
