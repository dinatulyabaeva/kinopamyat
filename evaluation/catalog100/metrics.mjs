import {quantile, respects} from '../score.mjs';

const sum = numbers => numbers.reduce((a, b) => a + b, 0);
const rounded = value => value == null ? null : Number(value.toFixed(5));
const fraction = (n, d) => d > 0 ? rounded(n / d) : null;

export function wilson(k, n) {
  if (!n) return null;
  const z = 1.959963984540054, p = k / n, d = 1 + z * z / n;
  const mid = (p + z * z / (2 * n)) / d;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [rounded(Math.max(0, mid - half)), rounded(Math.min(1, mid + half))];
}

// Two-sided, exact conditional McNemar test, including all discordant pairs.
export function mcnemar(gains, losses) {
  const n = gains + losses;
  if (!n) return 1;
  let probability = 2 ** -n, cumulative = probability;
  for (let k = 1; k <= Math.min(gains, losses); k++) {
    probability *= (n - k + 1) / k;
    cumulative += probability;
  }
  return Math.min(1, cumulative * 2);
}

function rankOfTarget(c, t, catalog) {
  const rank = t.ids.slice(0, 3).findIndex(id => c.relevant_ids.includes(id)
    && catalog.has(id) && respects(catalog.get(id), c.mandatory));
  return rank < 0 ? 0 : rank + 1;
}

function answerScore(c, t, catalog) {
  return c.relevant_ids.length
    ? t.status === 'results' && rankOfTarget(c, t, catalog) > 0
    : t.status === 'empty' && t.ids.length === 0;
}

function hasConditions(f) {
  return f.kind != null || f.yearMin != null || f.yearMax != null
    || Boolean(f.genres?.length || f.excludeGenres?.length);
}

function compare(a, b) {
  const gain = [], loss = [], bothPass = [], bothFail = [];
  for (const [id, before] of a) {
    const after = b.get(id);
    if (before && after) bothPass.push(id);
    else if (before) loss.push(id);
    else if (after) gain.push(id);
    else bothFail.push(id);
  }
  return {n:a.size, gained:gain, lost:loss, both_solved:bothPass.length, neither_solved:bothFail.length,
    difference_pp:rounded(100 * (gain.length - loss.length) / a.size),
    mcnemar_exact_two_sided_p:mcnemar(gain.length, loss.length)};
}

function tokenTotal(turns, field) {
  const modelTurns = turns.filter(t => t.calls > 0);
  if (modelTurns.some(t => !Number.isInteger(t[field]) || !t.model)) return null;
  return sum(modelTurns.map(t => t[field]));
}

function summarize(items, catalog, prices) {
  const mode = items[0].row.mode;
  const n = items.length, outcomes = new Map(), asked = [], turnTimes = [], sessionTimes = [];
  const allTurns = [], rates = {hit1:0, hit3:0, rr:0};
  let positives=0, negatives=0, correctEmpty=0, errorCases=0, invalidCards=0, checked=0;
  let matchedFilters=0, checkedFilterCases=0, totalQuestions=0, solvedTurns=0, first=0;
  for (const {c, row} of items) {
    const turns = row.turns, final = turns.at(-1), solved = answerScore(c, final, catalog);
    outcomes.set(c.id, solved);
    if (solved) solvedTurns += turns.length;
    const rank = final.status === 'results' ? rankOfTarget(c, final, catalog) : 0;
    if (c.relevant_ids.length) {
      positives++;
      rates.hit1 += rank === 1;
      rates.hit3 += rank > 0;
      rates.rr += rank ? 1 / rank : 0;
    } else {
      negatives++;
      correctEmpty += solved;
    }
    if (hasConditions(c.mandatory) && final.ids.length) {
      const bad = final.ids.filter(id => !catalog.has(id) || !respects(catalog.get(id), c.mandatory)).length;
      invalidCards += bad;
      checked += final.ids.length;
      checkedFilterCases++;
      matchedFilters += bad === 0;
    }
    first += answerScore(c, turns[0], catalog);
    errorCases += turns.some(t => t.status === 'error');
    const durations = turns.map(t => t.ms);
    turnTimes.push(...durations);
    sessionTimes.push(sum(durations));
    allTurns.push(...turns);
    for (let i=0; i<turns.length; i++) {
      const t = turns[i];
      if (t.status !== 'clarify') continue;
      totalQuestions++;
      const next = turns[i + 1];
      // Cards under “Варианты для уточнения” are visible even on a question.
      // Compare retrieval of the same hidden target immediately around the answer.
      const before = c.relevant_ids.length > 0 ? rankOfTarget(c, t, catalog) : null;
      const after = next?.role === 'clarification' && before != null ? rankOfTarget(c, next, catalog) : null;
      asked.push({id:c.id, question:t.question, planner_requested:t.suggested_clarification??null, reply:next?.role === 'clarification' ? next.utterance : null,
        before_rank:before, after_rank:after});
    }
  }
  const solved = [...outcomes.values()].filter(Boolean).length;
  const input = tokenTotal(allTurns, 'input_tokens'), output = tokenTotal(allTurns, 'output_tokens');
  const calls = sum(allTurns.map(t => t.calls));
  let rub = mode === 'alice' ? null : 0;
  if (mode === 'alice' && prices.input_per_million != null && prices.output_per_million != null && input != null && output != null) {
    rub = (prices.input_per_million * input + prices.output_per_million * output) / 1e6;
  }
  const contrasts = asked.filter(a => a.before_rank != null && a.after_rank != null);
  const wins = contrasts.filter(a => !a.before_rank && a.after_rank).length;
  const losses = contrasts.filter(a => a.before_rank && !a.after_rank).length;
  const nAsked = new Set(asked.map(a => a.id)).size;
  const stats = {tasks:n, solved, success_rate:fraction(solved,n), success_wilson95:wilson(solved,n),
    first_turn_success:first, first_turn_success_rate:fraction(first,n), positive_cases:positives,
    hit1_count:rates.hit1, hit3_count:rates.hit3, hit1:fraction(rates.hit1,positives),
    hit3:fraction(rates.hit3,positives), mrr3:fraction(rates.rr,positives),
    negative_cases:negatives, correct_empty:correctEmpty, error_cases:errorCases,
    error_rate:fraction(errorCases,n), filter_checked_cases:checkedFilterCases,
    filter_checked_cards:checked, filter_violations:invalidCards, filter_card_accuracy:fraction(checked-invalidCards,checked),
    filter_all_cards_ok_rate:fraction(matchedFilters,checkedFilterCases), questions:totalQuestions,
    asked_cases:nAsked, clarification_rate:fraction(nAsked,n), questions_per_case:fraction(totalQuestions,n),
    total_turns:allTurns.length, turns_per_case:fraction(allTurns.length,n), turns_per_solved_case:fraction(solvedTurns,solved),
    turn_ms_p50:rounded(quantile(turnTimes,0.5)), turn_ms_p95:rounded(quantile(turnTimes,0.95)),
    session_ms_p50:rounded(quantile(sessionTimes,0.5)), session_ms_p95:rounded(quantile(sessionTimes,0.95)),
    model_calls:calls, input_tokens:input, output_tokens:output, model_cost_rub:rounded(rub),
    model_cost_per_solved_rub:rub == null ? null : fraction(rub,solved),
    clarification:{turns_with_planner_suggestion:allTurns.filter(t=>t.suggested_clarification).length,
      questions_matching_planner_field:asked.filter(a=>(a.planner_requested==='kind' && /фильм или сериал/i.test(a.question))
        || (a.planner_requested==='genre' && /жанр/i.test(a.question))).length,
      paired_replies:contrasts.length, before_hit3:contrasts.filter(a=>a.before_rank>0).length,
      after_hit3:contrasts.filter(a=>a.after_rank>0).length, gains:wins, losses,
      change_pp:contrasts.length ? rounded(100*(wins-losses)/contrasts.length) : null, examples:asked}};
  return {stats, outcomes};
}

export function makeReport(cases, records, cards, prices={}) {
  const byId = new Map(cases.map(c=>[c.id,c])), byMode = new Map(), catalog = new Map(cards.map(c=>[c.id,c]));
  if (!records.length || byId.size !== cases.length || catalog.size !== cards.length) throw Error('Empty run or duplicate fixture IDs');
  for (const row of records) {
    if (!byId.has(row.id) || !row.turns?.length) throw Error('Invalid record ' + row.id);
    if (!byMode.has(row.mode)) byMode.set(row.mode,new Map());
    const group = byMode.get(row.mode);
    if (group.has(row.id)) throw Error('Duplicate record '+row.mode+'/'+row.id);
    for (const t of row.turns) {
      if (!Array.isArray(t.ids) || t.ids.length > 3 || new Set(t.ids).size !== t.ids.length ||
        t.ids.some(id=>!catalog.has(id)) || !['results','empty','error','clarify'].includes(t.status)
        || !Number.isFinite(t.ms) || t.ms < 0 || !Number.isInteger(t.calls) || t.calls < 0)
        throw Error('Invalid turn '+row.mode+'/'+row.id);
    }
    group.set(row.id,row);
  }
  for (const [mode,group] of byMode) if (group.size!==cases.length) throw Error('Incomplete series '+mode);
  const by_difficulty = {}, paired = {}, by_family = {};
  function summarizeGroup(members) {
    const results = {}, comparisons = {}, sets = new Map();
    for (const [mode,group] of byMode) {
      const {stats,outcomes} = summarize(members.map(c=>({c,row:group.get(c.id)})),catalog,prices);
      results[mode]=stats;
      for (const [earlier,base] of sets) comparisons[earlier+'_vs_'+mode]=compare(base,outcomes);
      sets.set(mode,outcomes);
    }
    return {results,comparisons};
  }
  for (const group of ['all','easy','hard']) {
    const members = group === 'all' ? cases : cases.filter(c=>c.difficulty===group);
    const {results,comparisons} = summarizeGroup(members);
    by_difficulty[group]=results;
    paired[group]=comparisons;
  }
  for (const family of new Set(cases.map(c=>c.family))) {
    const members = cases.filter(c=>c.family===family);
    by_family[family]=Object.fromEntries([...byMode].map(([mode,group])=>[mode,{
      cases:members.length,solved:members.filter(c=>answerScore(c,group.get(c.id).turns.at(-1),catalog)).length}]));
  }
  return {by_difficulty, paired, by_family};
}
