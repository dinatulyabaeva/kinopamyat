import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {checkOffers} from '../backend/watch.mjs';

const readJson = async name => JSON.parse(
  await readFile(new URL('../data/' + name + '.json', import.meta.url), 'utf8')
);
const cards = await readJson('watch-catalog');
const offers = await readJson('watch-offers');

test('public viewing releases reference a unique card and a dated publication', () => {
  const ids = new Set(cards.map(card => card.id));
  assert.equal(ids.size, cards.length);
  assert.equal(new Set(offers.map(offer => offer.url)).size, offers.length);
  for (const card of cards) assert.ok(offers.some(offer => offer.cardId === card.id), card.title);
  for (const offer of offers) {
    assert.ok(ids.has(offer.cardId), offer.cardId);
    assert.equal(new URL(offer.source).protocol, 'https:');
    assert.equal(new URL(offer.url).protocol, 'https:');
    assert.match(offer.checkedAt, /^\d{4}-\d{2}-\d{2}$/);
  }
});

test('official VK embeds retain the studio source and its viewing fallback', () => {
  const vkOffers = offers.filter(offer => offer.provider === 'VK Видео');
  assert.ok(vkOffers.length > 0);
  for (const offer of vkOffers) {
    const player = new URL(offer.url);
    assert.equal(player.hostname, 'vk.com');
    assert.equal(player.pathname, '/video_ext.php');
    assert.match(player.searchParams.get('oid'), /^-\d+$/);
    assert.match(player.searchParams.get('id'), /^\d+$/);
    assert.equal(new URL(offer.source).hostname, 'www.mosfilm.ru');
    assert.match(offer.instructions, /VK Video/);
  }
  const id = cards.find(card => card.title === 'Любовь и голуби').id;
  const found = checkOffers([id], offers, {provider: 'VK Видео', free: true}).items[0];
  assert.equal(found.status, 'match');
  assert.equal(found.offers.length, 1);
  assert.equal(checkOffers([id], offers, {provider:'VK Видео', subtitles:'ru'}).items[0].status, 'unknown');
});

test('a serial opens its selector and a foreign open film exposes the publisher’s caption evidence', () => {
  const serial = cards.find(card => card.title === 'Вечный зов');
  assert.equal(serial.kind, 'series');
  assert.match(checkOffers([serial.id], offers, {free:true}).items[0].offers[0].instructions, /серию/);
  const sprite = cards.find(card => card.title === 'Sprite Fright');
  const result = checkOffers([sprite.id], offers, {subtitles:'de', minHeight:720}).items[0];
  assert.equal(result.status, 'match');
  assert.equal(result.offers[0].maxHeight, 804);
  assert.equal(new URL(result.offers[0].source).host, 'video.blender.org');
});
