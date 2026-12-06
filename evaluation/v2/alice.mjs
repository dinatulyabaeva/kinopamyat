// One preflight + at most 28 fixed and 24 conditional model turns on 24 cases.
// The same planner counts every provider attempt against a single process cap.
process.env.YANDEX_MAX_CALLS ??= '53';
const billing = process.env.YANDEX_BILLING || 'subscription';
if (!['subscription', 'usage'].includes(billing)) throw Error('Укажите subscription или usage в YANDEX_BILLING.');
const rates = [process.env.EVAL_INPUT_PER_M, process.env.EVAL_OUTPUT_PER_M];
const priceMode = billing === 'subscription' ? 'unknown' : (process.env.EVAL_PRICE_MODE ??
  (rates.some(rate => rate !== undefined) ? 'usage' : 'unknown'));
if (!['usage', 'unknown'].includes(priceMode)) throw Error('Для платной Алисы укажите usage или unknown в EVAL_PRICE_MODE.');
if (priceMode === 'usage' && !rates.every(rate => rate?.trim() && Number.isFinite(Number(rate)) && Number(rate) >= 0)) {
  throw Error('Укажите оба тарифа в рублях за миллион токенов: EVAL_INPUT_PER_M и EVAL_OUTPUT_PER_M.');
}
process.env.EVAL_PRICE_MODE = priceMode;
process.env.EVAL_CURRENCY = 'RUB';
process.env.EVAL_MODEL_ID = 'aliceai-llm-flash';
if (process.argv.includes('--modes')||process.argv.includes('--planner')) {
  throw Error('Команда сравнивает Alice, правила и BM25. Для других режимов используйте run.mjs.');
}
process.argv.push('--modes','baseline,rules,agent','--planner','evaluation/v2/check-alice.mjs');
if(!process.argv.includes('--out')) process.argv.push('--out','evaluation/v2/results/alice-local');
await import('./run.mjs');
