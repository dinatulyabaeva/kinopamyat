import {createNodePlanner as createConfiguredPlanner} from '../../model/yandex-node.mjs';
import {blankFilters} from '../../backend/catalog.mjs';

export async function createNodePlanner(){
  const planner=createConfiguredPlanner();
  const first=await planner({message:'Ищу сериал про сад.',previous:{turn:0},knownFilters:blankFilters()});
  if(first.model!=='aliceai-llm-flash'||!first.filters) throw Error('Не удалось получить план Alice AI Flash.');
  const usage = first.usage;
  console.log('Контрольный запрос к Alice AI Flash учтён в лимите отдельно от оценочных задач. Токены на входе и выходе:',
    usage?.input_tokens ?? 'неизвестно', '/', usage?.output_tokens ?? 'неизвестно');
  return planner;
}
