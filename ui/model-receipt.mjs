// Export only diagnostics the viewer can share without disclosing the conversation or catalog.
export function aliceRunReceipt(result, exportedAt = new Date()) {
  const metrics = result.metrics;
  if (metrics?.model !== 'aliceai-llm-flash' || metrics.model_calls < 1 ||
      !['results', 'clarify', 'empty'].includes(result.status)) return null;
  const steps = result.trace ?? [];
  if (!steps.some(step => step.method === 'model/plan' && step.name === metrics.model && step.result)) return null;
  const tools = steps
    .filter(step => step.method === 'tools/call' && step.result && !step.result.error && !step.result.isError)
    .map(step => step.name)
    .filter(name => ['search_catalog', 'get_cards', 'get_watch_offers'].includes(name));
  if (!tools.includes('search_catalog')) return null;
  return {
    format: 'kinopamyat-model-run/1', exportedAt: exportedAt.toISOString(),
    model: metrics.model, modelCalls: metrics.model_calls,
    inputTokens: metrics.input_tokens ?? null, outputTokens: metrics.output_tokens ?? null,
    latencyMs: metrics.latency_ms, status: result.status, cardsReturned: result.cards?.length ?? 0,
    mcpTools: tools
  };
}
