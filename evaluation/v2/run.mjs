// The original and confirmatory fixtures use the same paired protocol.
if (process.argv.includes('--suite')) throw Error('Run evaluation/run.mjs to select another fixture.');
process.argv.push('--suite', 'evaluation/v2');
if (!process.argv.includes('--out')) process.argv.push('--out','evaluation/v2/results/local');
await import('../run.mjs');
