// Gold labels and metrics are available only in the offline evaluator.
export function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * q;
  const lo = Math.floor(rank), hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

export function respects(card, required) {
  if (required.kind && card.kind !== required.kind) return false;
  if (required.yearMin != null && card.year < required.yearMin) return false;
  if (required.yearMax != null && card.year > required.yearMax) return false;
  const genres = new Set(card.genres ?? []);
  return (required.genres ?? []).every(g => genres.has(g)) &&
    (required.excludeGenres ?? []).every(g => !genres.has(g));
}

function knownClauses(required, session) {
  const observed = session?.filters ?? {};
  const checks = [];
  for (const key of ['kind', 'yearMin', 'yearMax']) {
    if (required[key] != null) checks.push(observed[key] === required[key]);
  }
  for (const key of ['genres', 'excludeGenres']) {
    for (const genre of required[key] ?? []) checks.push((observed[key] ?? []).includes(genre));
  }
  return checks;
}

function scoreAnswer(testCase, result, catalog) {
  if (!result) return false;
  if (testCase.expected === 'empty') return result.status === 'empty' && !(result.cards?.length);
  if (result.status !== 'results') return false;
  return (result.cards ?? []).slice(0, 3).some(row => {
    const card = catalog.get(row.id);
    return card && testCase.relevant_ids.includes(card.id) && respects(card, testCase.mandatory);
  });
}

export function scoreCase(testCase, events, catalog) {
  const first = events[0].response;
  const last = events.at(-1).response;
  const cards = (last.cards ?? []).slice(0, 3);
  const disclosed = testCase.family !== 'ambiguous' || events.some(e => e.role === 'answer_to_agent');
  const known = disclosed ? testCase.mandatory : {};
  const fieldChecks = knownClauses(known, last.state);
  const searches=(last.trace??[]).filter(t=>t.name==='search_catalog');
  const candidates=searches.at(-1)?.result?.structuredContent?.candidates??[];
  const measuredDecisions=events.filter(e=>e.model_decision!=null);
  const goodCardFields = cards.filter(row => {
    const source = catalog.get(row.id);
    return source && ['title','year','kind','description'].every(k => source[k] === row[k]) &&
      JSON.stringify(source.genres) === JSON.stringify(row.genres);
  }).length;
  const modelCalls = events.reduce((n,e) => n+(e.response.metrics?.model_calls ?? 0),0);
  const tokens = field => {
    const invoked = events.filter(e => (e.response.metrics?.model_calls ?? 0) > 0);
    if (invoked.some(e => e.response.metrics?.[field] == null || !e.response.metrics?.model)) return null;
    return invoked.reduce((n,e) => n + e.response.metrics[field],0);
  };
  return {
    success: scoreAnswer(testCase, last, catalog),
    first_success: testCase.turns.length===1 ? scoreAnswer(testCase,first,catalog) : null,
    status:last.status,
    technical_errors: events.filter(e => e.response.status === 'error').length,
    questions: events.filter(e => e.response.status === 'clarify').length,
    user_turns:events.length,
    cards:cards.length,
    target_candidate: testCase.expected==='cards' ? candidates.some(i=>testCase.relevant_ids.includes(i.id)) : null,
    format_decisions:measuredDecisions.length,correct_format:measuredDecisions.filter(e=>e.model_decision===e.expected_format).length,
    unknown_id:cards.filter(row => !catalog.has(row.id)).length,
    cards_with_correct_fields:goodCardFields,
    filter_violations: cards.filter(row => !catalog.has(row.id) || !respects(catalog.get(row.id),known)).length,
    field_conditions:fieldChecks.length,
    retained_conditions:fieldChecks.filter(Boolean).length,
    first_ms:events[0].elapsed_ms,
    session_ms:events.reduce((n,e) => n+e.elapsed_ms,0),
    model_calls: modelCalls,
    input_tokens:tokens('input_tokens'),output_tokens:tokens('output_tokens'),
    mcp_searches:events.flatMap(e => e.response.trace ?? []).filter(t => t.name === 'search_catalog').length,
    mcp_card_reads:events.flatMap(e => e.response.trace ?? []).filter(t => t.name === 'get_cards').length
  };
}

const round = n => n == null ? null : Math.round(n*1000)/1000;
export function summarize(records, price) {
  const n = records.length, s=records.map(r=>r.scores);
  const sum = f => s.reduce((a,x) => a+(x[f] ?? 0),0);
  const ratio = (a,b) => b ? round(a/b) : null;
  const successes = s.filter(x=>x.success).length;
  const first = s.filter(x=>x.first_success != null);
  const turnMs = records.flatMap(r=>r.events.map(e=>e.elapsed_ms));
  const knownTokens = !s.some(x=>x.input_tokens==null || x.output_tokens==null);
  const mCalls = sum('model_calls');
  const input = knownTokens ? sum('input_tokens') : null, output = knownTokens ? sum('output_tokens') : null;
  let cost = mCalls===0 || price.kind==='local' ? 0 : null;
  if(mCalls>0 && price.kind==='usage' && knownTokens) cost=(input*price.input_per_million+output*price.output_per_million)/1e6;
  return {
    tasks:n,solved:successes,success_rate:ratio(successes,n),first_turn_scored:first.length,
    first_turn_success_rate:ratio(first.filter(x=>x.first_success).length,first.length),
    questions:sum('questions'),mean_questions:ratio(sum('questions'),n),
    errors:sum('technical_errors'),empty_answers:s.filter(x=>x.status==='empty').length,
    shown_cards:sum('cards'),filter_violations:sum('filter_violations'),
    filter_violation_rate:ratio(sum('filter_violations'),sum('cards')),
    candidate_hit_at_10:ratio(s.filter(x=>x.target_candidate===true).length,s.filter(x=>x.target_candidate!=null).length),
    classified_turns:sum('format_decisions'),correct_format_decisions:sum('correct_format'),format_accuracy:ratio(sum('correct_format'),sum('format_decisions')),
    unknown_ids:sum('unknown_id'),accurate_card_field_rate:ratio(sum('cards_with_correct_fields'),sum('cards')),
    checked_final_filters:sum('field_conditions'),exact_final_filter_recall:ratio(sum('retained_conditions'),sum('field_conditions')),
    median_turn_ms:round(quantile(turnMs,.5)),p95_turn_ms:round(quantile(turnMs,.95)),
    median_first_response_ms:round(quantile(s.map(x=>x.first_ms),.5)),median_session_ms:round(quantile(s.map(x=>x.session_ms),.5)),
    cumulative_session_ms:round(sum('session_ms')),model_calls:mCalls,input_tokens:input,output_tokens:output,
    model_usage_charge:cost,currency:price.currency,cost_per_task:cost==null||!n?null:cost/n,
    mcp_searches:sum('mcp_searches'),mcp_card_reads:sum('mcp_card_reads')
  };
}
