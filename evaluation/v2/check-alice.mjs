import {createYandexPlannerFromEnv} from '../../model/yandex-node.mjs';
import {blankFilters} from '../../backend/catalog.mjs';

export async function createNodePlanner(){
  const planner=createYandexPlannerFromEnv(process.env);
  const first=await planner({message:'Ищу сериал про сад.',previous:{turn:0},knownFilters:blankFilters()});
  if(first.model!=='aliceai-llm-flash'||!first.filters) throw Error('Не удалось получить план Alice AI Flash.');
  console.log('Alice AI Flash вернула план для вымышленного контрольного запроса. Контрольный вызов входит в локальный лимит.');
  return planner;
}
