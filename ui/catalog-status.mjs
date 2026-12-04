const plural = new Intl.PluralRules('ru');
const labels = {
  wikidataCards: ['карточка Wikidata', 'карточки Wikidata', 'карточек Wikidata'],
  syntheticCards: ['учебная карточка', 'учебные карточки', 'учебных карточек'],
  watchCards: ['произведение со ссылками на просмотр', 'произведения со ссылками на просмотр', 'произведений со ссылками на просмотр']
};

function counted(n, forms) {
  const form = plural.select(n);
  return n + ' ' + forms[form === 'one' ? 0 : form === 'few' ? 1 : 2];
}

export function catalogSummary(health) {
  if (health?.catalog === 'private') return 'Каталог с ограниченным доступом';
  if (health?.catalog === 'unified-public-v1') {
    const parts = [];
    for (const [key, forms] of Object.entries(labels)) {
      if (!Number.isSafeInteger(health[key]) || health[key] < 0) return '';
      if (health[key]) parts.push(counted(health[key], forms));
    }
    return parts.join(' · ') || 'Каталог пока пуст';
  }
  if (health?.catalog === 'synthetic-v1' && Number.isSafeInteger(health.cards) && health.cards >= 0) {
    return counted(health.cards, labels.syntheticCards);
  }
  return '';
}
