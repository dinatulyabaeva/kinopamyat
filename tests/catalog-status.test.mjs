import assert from 'node:assert/strict';
import test from 'node:test';
import {catalogSummary} from '../ui/catalog-status.mjs';

test('public summary reports the active Wikidata, practice and viewing collections separately', () => {
  const sample = {catalog:'unified-public-v1', wikidataCards:1000, syntheticCards:48, watchCards:30};
  assert.equal(catalogSummary(sample), '1000 карточек Wikidata · 48 учебных карточек · 30 произведений со ссылками на просмотр');
  assert.equal(catalogSummary({...sample, wikidataCards:2, syntheticCards:0, watchCards:1}),
    '2 карточки Wikidata · 1 произведение со ссылками на просмотр');
  assert.equal(catalogSummary({catalog:'synthetic-v1',cards:48}), '48 учебных карточек');
});

test('private and incomplete health responses never advertise public records', () => {
  assert.equal(catalogSummary({catalog:'private', cards:50, syntheticCards:50}), 'Каталог с ограниченным доступом');
  assert.equal(catalogSummary({catalog:'unified-public-v1', wikidataCards:1000}), '');
  assert.equal(catalogSummary(null), '');
});
