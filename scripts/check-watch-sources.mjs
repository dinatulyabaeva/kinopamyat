// Audit the public viewing registry. Reading the report never changes the asserted facts.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { httpSource } from '../backend/watch.mjs';

const providerDomains = new Map([
  ['RUTUBE', ['rutube.ru']],
  ['Мосфильм', ['mosfilm.ru']],
  ['Blender Foundation', ['blender.org']],
  ['YouTube', ['youtube.com', 'youtu.be']],
  ['VK Видео', ['vk.com', 'vkvideo.ru']]
]);

function providerOwnsUrl(provider, url) {
  if (!httpSource(url)) return false;
  const host = new URL(url).hostname;
  return providerDomains.get(provider)?.some(domain => host === domain || host.endsWith('.' + domain)) ?? false;
}

function utcDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00.000Z');
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) return null;
  return date.valueOf() / 86_400_000;
}

async function checkPage(url, fetchImpl) {
  // Do not forward credentials, follow redirects or download media when a site declines HEAD.
  const signal = AbortSignal.timeout(6_000);
  const options = {method:'HEAD', redirect:'manual', credentials:'omit', signal};
  try {
    let response = await fetchImpl(url, options);
    if ([405, 501].includes(response.status)) {
      await response.body?.cancel();
      response = await fetchImpl(url, {...options, method:'GET', headers:{Range:'bytes=0-0'}});
    }
    await response.body?.cancel();
    let state = 'http_error';
    if (response.ok) state = 'reachable';
    else if (response.status >= 300 && response.status < 400) state = 'redirect';
    return {state, status:response.status};
  } catch (error) {
    return {state: signal.aborted || error?.name === 'TimeoutError' ? 'timeout' : 'network_error'};
  }
}

export async function auditOffers(offers, {
  asOf = new Date().toISOString().slice(0, 10), maxAgeDays = 30, online = false, fetchImpl = fetch
} = {}) {
  const today = utcDay(asOf);
  if (today === null || !Number.isSafeInteger(maxAgeDays) || maxAgeDays < 0) {
    throw Error('Некорректная дата или период повторной проверки');
  }
  const links = new Set();
  const rows = offers.map(offer => {
    const issues = [];
    const day = utcDay(offer.checkedAt);
    const ageDays = day === null ? null : today - day;
    if (ageDays === null || ageDays < 0) issues.push('invalid_date');
    else if (ageDays > maxAgeDays) issues.push('outdated');
    if (!providerOwnsUrl(offer.provider, offer.url)) issues.push('invalid_platform_url');
    if (!httpSource(offer.source)) issues.push('invalid_source_url');
    if (!issues.includes('invalid_platform_url')) links.add(offer.url);
    if (!issues.includes('invalid_source_url')) links.add(offer.source);
    return {cardId:offer.cardId, provider:offer.provider, url:offer.url, source:offer.source,
      checkedAt:offer.checkedAt ?? null, ageDays, issues};
  });

  const http = new Map();
  if (online) {
    const urls = [...links];
    for (let i = 0; i < urls.length; i += 4) {
      const segment = urls.slice(i, i+4);
      const outcomes = await Promise.all(segment.map(url => checkPage(url, fetchImpl)));
      segment.forEach((url, index) => http.set(url, outcomes[index]));
    }
  }
  for (const row of rows) {
    for (const url of new Set([row.url, row.source])) {
      const result = http.get(url);
      if (result && result.state !== 'reachable') row.issues.push('page_' + result.state);
    }
    row.issues = [...new Set(row.issues)];
    row.review = row.issues.length ? 'needs_review' : 'within_window';
  }
  return {asOf, maxAgeDays, online, entries:rows.length, distinctUrls:links.size, checkedUrls:http.size,
    needsReview:rows.filter(row => row.review === 'needs_review').length,
    http:Object.fromEntries(http), rows};
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.some(flag => flag !== '--online') || flags.length > 1) {
    throw Error('Использование: node scripts/check-watch-sources.mjs [--online]');
  }
  const offers = JSON.parse(await readFile(new URL('../data/watch-offers.json', import.meta.url), 'utf8'));
  const report = await auditOffers(offers, {online:flags.includes('--online')});
  console.log(JSON.stringify(report, null, 2));
  if (report.needsReview) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 2; });
}
