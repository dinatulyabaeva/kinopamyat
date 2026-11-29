// One local record per open search. No text or review is sent over the network.
export function practiceRecord(message,result,mode){
  return {
    message, mode:result.metrics?.model || mode, status:result.status,
    titles:(result.cards||[]).map(card=>card.title),
    question:result.question || null, milliseconds:result.metrics?.latency_ms ?? null,
    tools:(result.trace||[]).filter(event=>event.method==='tools/call').map(event=>event.name)
  };
}
export function practiceText(turns,notes){
  const rows=turns.map((turn,i)=>{
    const answer=turn.titles.length?turn.titles.join(', '):turn.status==='empty'?'совпадений нет':turn.status;
    return [`### Реплика ${i+1}`,turn.message,`Получено: ${answer}.`,
      turn.question && 'Уточнение: '+turn.question,`Режим или модель: ${turn.mode}.`,
      turn.tools.length && 'MCP: '+turn.tools.join(', ')+'.',
      Number.isFinite(turn.milliseconds) && 'Обработка реплики: '+Math.round(turn.milliseconds)+' мс.'].filter(Boolean).join('\n\n');
  });
  return ['## Как пользовались проектом',...rows,'### Личные наблюдения',notes.trim()].join('\n\n')+'\n';
}
