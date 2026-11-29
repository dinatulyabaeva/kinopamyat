const fields = {
  free: 'стоимость',
  audio: 'язык звука',
  subtitles: 'субтитры',
  minHeight: 'качество видео',
  maxHeight: 'качество видео',
  provider: 'площадка',
  region: 'регион',
  regions: 'регион'
};
const dates = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const locales = new Intl.DisplayNames(['ru'], { type: 'language' });
const countries = new Intl.DisplayNames(['ru'], { type: 'region' });

function dateLabel(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return '';
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) ? dates.format(time) : '';
}

function listLabel(codes, names) {
  if (!Array.isArray(codes)) return 'Нет сведений';
  if (!codes.length) return 'Нет';
  return codes.map(code => {
    try { return names.of(code) || code; } catch { return code; }
  }).join(', ');
}

function safeAddress(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* A malformed publication has no usable link. */ }
  return '';
}

export function describeOffer(offer) {
  const labels = [
    ['Доступ', offer.free === true ? 'Бесплатно' : offer.free === false ? 'Платно' : 'Нет сведений'],
    ['Звук', listLabel(offer.audio, locales)],
    ['Субтитры', listLabel(offer.subtitles, locales)],
    ['Качество по источнику', Number.isInteger(offer.maxHeight) && offer.maxHeight > 0 ? offer.maxHeight + 'p' : 'Нет сведений'],
    ['Регионы', listLabel(offer.regions, countries)]
  ];
  return { labels, link: safeAddress(offer.url), source: safeAddress(offer.source), checked: dateLabel(offer.checkedAt) };
}

export function watchExplanation(watch) {
  if (watch.status === 'unavailable') return 'У известных публикаций другие условия просмотра.';
  const missing = [...new Set((watch.unknownFields || []).map(field => fields[field]).filter(Boolean))];
  return missing.length
    ? 'На странице источника нет подтверждения по следующим условиям — ' + missing.join(', ') + '.'
    : 'Для этой карточки в подборке пока нет подтверждённой страницы просмотра.';
}

export function describeConditions(filters = {}) {
  const values = [];
  if (filters.free === true) values.push('бесплатно');
  if (filters.free === false) values.push('платно');
  if (filters.minHeight) values.push('от ' + filters.minHeight + 'p');
  const media = [];
  if (filters.audio) media.push('звук — ' + listLabel([filters.audio], locales));
  if (filters.subtitles) media.push('субтитры — ' + listLabel([filters.subtitles], locales));
  if (media.length) values.push(media.join(filters.languageMatch === 'any' ? ' или ' : ' и '));
  if (filters.provider) values.push(filters.provider);
  if (filters.excludeProviders?.length) values.push('кроме ' + filters.excludeProviders.join(', '));
  if (filters.region) values.push(listLabel([filters.region], countries));
  return values.join(' · ');
}
