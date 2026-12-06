import {describeConditions, describeOffer, watchExplanation} from './watch.mjs';

// One local record per open search. No text or review is sent over the network.
export function practiceRecord(message,result,mode){
  return {
    message, mode:result.planFallback === 'invalid_reply' ? 'Поиск по правилам после отклонённого плана Алисы' : (result.metrics?.model || mode), status:result.status,
    titles:(result.cards||[]).map(card=>card.title),
    watchConditions: result.watch ? describeConditions(result.watch.filters) : null,
    watchResults: (result.cards || []).filter(card=>card.watch).flatMap(card=>{
      if (card.watch.status !== 'match') return [card.title+' — '+watchExplanation(card.watch)];
      return card.watch.offers.map(offer=>{
        const {link,checked} = describeOffer(offer);
        return [card.title,offer.provider,link,checked].filter(Boolean).join(' · ');
      });
    }),
    question:result.question || null, milliseconds:result.metrics?.latency_ms ?? null,
    tools:(result.trace||[]).filter(event=>event.method==='tools/call').map(event=>event.name)
  };
}
export function practiceText(turns,notes){
  const rows=turns.map((turn,i)=>{
    const answer=turn.titles.length?turn.titles.join(', '):turn.status==='empty'?'совпадений нет':turn.status;
    return [`### Реплика ${i+1}`,turn.message,`Получено: ${answer}.`,
      turn.watchConditions && 'Условия просмотра · '+turn.watchConditions,
      ...(turn.watchResults || []),
      turn.question && 'Уточнение: '+turn.question,`Режим или модель: ${turn.mode}.`,
      turn.tools.length && 'MCP: '+turn.tools.join(', ')+'.',
      Number.isFinite(turn.milliseconds) && 'Обработка реплики: '+Math.round(turn.milliseconds)+' мс.'].filter(Boolean).join('\n\n');
  });
  return ['## Как пользовались проектом',...rows,'### Личные наблюдения',notes.trim()].join('\n\n')+'\n';
}
