import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createYandexFetch} from './yandex-transport.mjs';
import {createYandexPlanner, createYandexUsagePlannerFromEnv, YandexPlannerError} from './yandex.mjs';

const run = promisify(execFile);

function tokenFromCli() {
  let value;
  let refreshAfter = 0;
  return async signal => {
    if (value && Date.now() < refreshAfter) return value;
    // Explicit opt-in by the owner; run only this fixed command without a shell.
    const {stdout} = await run('yc', ['iam', 'create-token'], {signal, timeout: 10000, maxBuffer: 16384});
    value = stdout.trim();
    refreshAfter = Date.now() + 45 * 60 * 1000;
    return value;
  };
}

export function createYandexPlannerFromEnv(env, options = {}) {
  const getToken = options.getToken ?? (env.YANDEX_IAM_TOKEN ? () => env.YANDEX_IAM_TOKEN :
    env.YANDEX_USE_CLI === '1' ? tokenFromCli() : null);
  if (!getToken) throw new YandexPlannerError('configuration', 'Укажите YANDEX_IAM_TOKEN или явно включите YANDEX_USE_CLI=1 в пользовательском профиле.', 503);
  return createYandexPlanner({
    folderId: env.YANDEX_FOLDER_ID, model: env.YANDEX_MODEL,
    maxCalls: env.YANDEX_MAX_CALLS, timeoutMs: env.YANDEX_TIMEOUT_MS,
    ...options, getToken, fetchImpl: options.fetchImpl ?? createYandexFetch(env)
  });
}

export function createNodeUsagePlanner(env, options = {}) {
  return createYandexUsagePlannerFromEnv(env, {fetchImpl: options.fetchImpl ?? createYandexFetch(env)});
}

// Compatible with evaluation/run.mjs --planner model/yandex-node.mjs.
export function createNodePlanner() {
  if (process.env.YANDEX_BILLING === 'usage') return createNodeUsagePlanner(process.env);
  if (process.env.YANDEX_BILLING && process.env.YANDEX_BILLING !== 'subscription') {
    throw new YandexPlannerError('configuration', 'Укажите режим subscription или usage в YANDEX_BILLING.', 503);
  }
  return createYandexPlannerFromEnv(process.env);
}
