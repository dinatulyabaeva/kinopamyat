// One preflight + at most 28 fixed and 24 conditional model turns on 24 cases.
// The same planner counts every provider attempt against a single process cap.
if (process.env.YANDEX_BILLING && process.env.YANDEX_BILLING !== 'subscription') {
  throw Error('Для этого прогона требуется подписка. Проверьте YANDEX_BILLING.');
}
process.env.YANDEX_MAX_CALLS ??= '53';
process.env.EVAL_PRICE_MODE = 'unknown';
process.env.EVAL_CURRENCY = 'RUB';
process.env.EVAL_MODEL_ID = 'aliceai-llm-flash';
if (process.argv.includes('--modes')||process.argv.includes('--planner')) {
  throw Error('Команда сравнивает Alice, правила и BM25. Для других режимов используйте run.mjs.');
}
process.argv.push('--modes','baseline,rules,agent','--planner','evaluation/v2/check-alice.mjs');
if(!process.argv.includes('--out')) process.argv.push('--out','evaluation/v2/results/alice-local');
await import('./run.mjs');
