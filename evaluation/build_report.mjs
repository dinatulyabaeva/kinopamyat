// Regenerate the compact public report from one completed run on the public fixture.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
const dir=fileURLToPath(new URL('./',import.meta.url));
const folder=path.resolve(dir,process.argv[2]??'results/llm');
const read=async p=>JSON.parse(await fs.readFile(p,'utf8'));
const summary=await read(path.join(folder,'summary.json'));
const manifest=await read(path.join(folder,'manifest.json'));
const cards=await read(path.join(dir,'../data/catalog.json'));
const cases=await read(path.join(dir,'cases.json'));
let records=[];
let names=await fs.readdir(path.join(folder,'responses')).catch(e=>e.code==='ENOENT'?[]:Promise.reject(e));
if(names.length){
 for(const f of names.filter(n=>n.endsWith('.json')).sort()) records.push(await read(path.join(folder,'responses',f)));
 await fs.writeFile(path.join(folder,'responses.jsonl.gz'),gzipSync(records.map(r=>JSON.stringify(r)).join('\n')+'\n',{level:9}));
}else{
 const raw=gunzipSync(await fs.readFile(path.join(folder,'responses.jsonl.gz'))).toString('utf8');
 records=raw.trim().split('\n').map(s=>JSON.parse(s));
}
if(records.length!==manifest.spec.modes.length*summary.case_count) throw Error('Incomplete evidence');
const defaultMode='agent';
const notes={
 Q01:'Модель добавила формат «сериал» к запросу по точному названию. Искомый фильм отсеялся ещё до чтения карточки.',
 Q07:'Синонимы «папа» и «отец», «звукозапись» и «радиозапись» плохо совпали в лексической выдаче. Поиск по словам и агент пропустили цель в первой тройке.',
 Q19:'Модель добавила фильтр «фильм» к запросу о временной петле без комедии. Подходящий сериал исчез из выдачи.',
 Q26:'Целевой фильм попал в тройку, но выражение «для всей семьи» не стало обязательным жанром. В списке оказался и неподходящий вариант.',
 Q28:'Повторное явное пожелание «сериал» не сохранилось после решения модели снять ограничение. Цель в тройке сохранилась, но рядом появился фильм.',
 Q36:'После вопроса о формате зритель уточнил, что ищет сериал о шахматном тренере. Одна дополнительная реплика вывела нужную карточку на первое место.'
};
const examples=Object.entries(notes).map(([id,interpretation])=>{
 const scenario=cases.find(x=>x.id===id);
 const observed={};
 for(const mode of ['baseline','no_questions','agent']){
  const r=records.find(x=>x.id===id&&x.mode===mode);
  if(!r) continue;
  observed[mode]={success:r.scores.success,status:r.scores.status,questions:r.scores.questions,filter_violations:r.scores.filter_violations,
    cards:r.events.at(-1).response.cards.map(c=>({id:c.id,title:c.title})),
    turns:r.events.map(e=>({input:e.input,decision:e.model_decision,format:e.expected_format,status:e.response.status,
      question:e.response.question,filters:e.response.state?.filters}))};
 }
 return {id,query:scenario?.turns,expected_ids:scenario?.relevant_ids,interpretation,observed};
});
const agent=summary.by_mode[defaultMode];
if(!agent)throw Error('A complete LLM agent run is needed to build this course submission report.');
const confusion={};for(const r of records.filter(x=>x.mode===defaultMode))for(const e of r.events){
 if(e.model_decision){confusion[e.expected_format]??={};confusion[e.expected_format][e.model_decision]=(confusion[e.expected_format][e.model_decision]??0)+1;}
}
const money={
 measured:{date:summary.finished_utc,cost_basis:'Локальная модель, внешний API не вызывался. Железо, трафик и размещение не тарифицировались в этом замере.',model_usage_charge:agent.model_usage_charge,currency:agent.currency,model_calls:agent.model_calls,input_tokens:agent.input_tokens,output_tokens:agent.output_tokens,cumulative_session_ms:agent.cumulative_session_ms,per_session_model_calls:agent.model_calls/agent.tasks},
 projection:{sessions_per_month:1000,model_calls:Math.round(agent.model_calls/agent.tasks*1000),input_tokens:Math.round(agent.input_tokens/agent.tasks*1000),output_tokens:Math.round(agent.output_tokens/agent.tasks*1000),warm_total_seconds:Math.round(agent.cumulative_session_ms/agent.tasks),hosting_RUB_month_assumed:600,support_hours_month_assumed:2,hourly_RUB_assumed:500,hosting_RUB_per_session:0.6,hosting_and_support_RUB_per_session:1.6,development_hours_assumed:48,development_RUB_one_time:24000,notes:'Учебный сценарный расчёт. Хостинг, ставка и трудозатраты — допущения, не тариф и не фактические траты. Счёт за трафик и устройство пользователя зависит от платформы и количества новых загрузок весов.'}
};
const warnings=[
 '48 авторских карточек и 40 синтетических задач; ручной оценки зрителями и независимой человеческой разметки пока нет.',
 'Одно выполнение на режим и задача. Небольшая разница в одну задачу не устанавливает статистически устойчивый выигрыш.',
 'Восемь заранее подготовленных ответов раскрывают скрытое предпочтение на вопрос агента; время чтения и ответа человеком не измерялось.',
 'Оценка качества поиска учитывает одну заданную целевую карточку; выбор из трёх позволяет дать одну верную и несколько слабых рекомендаций.',
 'Полная точность передачи полей карточки не гарантирует релевантность. Ручная оценка смыслового соответствия пояснений остаётся отдельной проверкой.',
 'В классах намерения отсутствуют реплики с эталоном D. Про обработку снятия ограничения по данному эксперименту вывод ограничен.',
 'Измерения времени проведены в Node на CPU через настоящий localhost HTTP. Загрузка весов, холодный старт, внешний хостинг и пользовательские задержки исключены.'
];
const result={...summary,model:manifest.spec.model,hardware:manifest.environment,scenarios:cases.length,catalog_size:cards.length,
 method:'paired synthetic, one catalogue, one BM25, limit 3; up to one optional scripted answer',examples,format_confusion:confusion,expense:money,limitations:warnings};
await fs.writeFile(path.join(dir,'report.json'),JSON.stringify(result,null,2)+'\n');
console.log('Saved report and compressed per-dialogue evidence.',records.length,'records.');
