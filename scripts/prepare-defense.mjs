import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const dir=fileURLToPath(new URL('../',import.meta.url));
const toPath=file=>path.join(dir,file);
const readJSON=file=>JSON.parse(readFileSync(toPath(file),'utf8'));
const report=readJSON('evaluation/report.json');
const v2=readJSON('evaluation/v2/report.json');
const revised=readJSON('evaluation/v2/report-v21.json');
const course=readJSON('coursekit/public-40-summary.json');
const watch=readJSON('evaluation/watch/report-current.json');
const logicBefore=readJSON('evaluation/watch/before-logic.json');
const logic=readJSON('evaluation/watch/report-logic.json');
const fresh=readJSON('evaluation/fresh/report.json');
const cards=readJSON('data/catalog.json');
const wikidataCards=readJSON('data/wikidata-catalog.json');
const watchCards=readJSON('data/watch-catalog.json');
const watchOffers=readJSON('data/watch-offers.json');
const file=toPath('site/defense.html');
const source=readFileSync(file,'utf8');
const marker=/<script type="application\/json" id="measurements">([^<]*)<\/script>/;
const current=JSON.parse(source.match(marker)?.[1]??'{}');
const mode=report.by_mode.agent?'agent':'rules';
const cases={};
for(const e of report.examples??[]){
  if(e.observed)cases[e.id]={baseline:e.observed.baseline?.success??null,agent:e.observed[mode]?.success??null};
}
const rows=Object.fromEntries(Object.entries(report.by_mode).filter(([id])=>['baseline','agent','no_questions','rules','rules_no_questions'].includes(id)));
const compared=['baseline','agent','rules'];
const v2Rows=Object.fromEntries(compared.map(key=>{
  const {solved,tasks,questions,median_session_ms,raw_format_correct,raw_format_total}=v2.by_mode[key];
  return [key,{solved,tasks,questions,median_session_ms,raw_format_correct,raw_format_total}];
}));
const archive={with_words:course.course_with_same_keywords.solved,without_words:course.course_without_extra_keywords.solved,
  tasks:course.course_with_same_keywords.tasks,...course.comparison_release_v1};
if(v2.examples!==revised.examples || v2.fixtures_sha256!==revised.fixtures_sha256) throw Error('Два прогона v2 должны сравнивать одинаковые задачи');
const snapshot={rows,mode,paired:report.paired,case_count:report.case_count,cases,expense:report.expense,
  v2:{rows:v2Rows,paired:v2.paired['baseline→agent'],revision_agent:revised.by_mode.agent.solved,examples:v2.examples,
    fixture:v2.fixtures_sha256,model:v2.model},archive,liveUrl:process.env.PUBLIC_SITE_URL??current.liveUrl??null};
if(snapshot.liveUrl){
  const u=new URL(snapshot.liveUrl);
  if(!['https:','http:'].includes(u.protocol))throw Error('PUBLIC_SITE_URL must be a web URL');
}

const embedded=JSON.stringify(snapshot).replace(/</g,'\\u003c');
const poster=readFileSync(toPath('ui/assets/polar-night.webp')).toString('base64');
let result=source.replace(marker,()=>`<script type="application/json" id="measurements">${embedded}</script>`)
  .replace(/--poster:url\([^)]*\)/,'--poster:url(data:image/webp;base64,'+poster+')');
function insert(name,html){
  const start='<!--'+name+'-->',end='<!--/'+name+'-->';
  const i=result.indexOf(start),j=result.indexOf(end);
  if(i<0||j<i)throw Error('Нет секции презентации '+name);
  result=result.slice(0,i+start.length)+html+result.slice(j);
}
const watchModes=[
  ['title_and_links','BM25 со всеми ссылками первой карточки'],
  ['rules','правила с проверкой условий'],
  ['agent', watch.revision ? 'агент с Qwen' : 'агент с '+(watch.model || 'LLM')]
];
insert('watch-comparison','Задачи поиска показа. ' + watchModes.map(([key,label])=>{
  const row=watch.summary[key];
  if(!Number.isInteger(row?.solved)||!Number.isInteger(row?.total)||row.total<1)throw Error('Нет замеров для режима '+key);
  return label+' — '+row.solved+' из '+row.total;
}).join(', ')+'.');
const names={baseline:'Простой поиск',agent:'Агент с Qwen',rules:'Агент по правилам'};
const number=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
if(logicBefore.hashes['evaluation/watch/logic.json']!==logic.hashes['evaluation/watch/logic.json'])throw Error('Разные задачи в контрольных диалогах до и после исправления');
const ratio=(done,total)=>done+' / '+total;
const tableRow=cells=>'<tr>'+cells.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>';
const logicModes=[['title_and_links','Простой поиск и ссылки'],['rules','Правила'],['agent','Агент с Qwen']];
insert('logic-rows',logicModes.map(([key,label])=>{
  const before=logicBefore.summary[key],after=logic.summary[key];
  return tableRow([label,ratio(before.solved,before.total),ratio(after.solved,after.total)]);
}).join(''));
const beforeAgent=logicBefore.summary.agent,afterAgent=logic.summary.agent;
insert('logic-turns','У Qwen подтверждены '+ratio(beforeAgent.correctTurns,beforeAgent.evaluatedTurns)+' реплик до исправления и '+ratio(afterAgent.correctTurns,afterAgent.evaluatedTurns)+' после. Семь диалогов составлены по известным сбоям.');
const freshModes=[['course_bm25','BM25 из учебного архива'],['baseline','BM25 проекта'],['rules','Правила'],['agent','Агент с Qwen']];
if(fresh.rater_type!=='llm')throw Error('Проверьте описание автора свежей разметки');
insert('fresh-pool','Четыре метода получили одни и те же '+fresh.methods.agent.tasks+' запросов. Из их выдачи собраны '+fresh.pairs+' уникальных пар «запрос и карточка». Модель оценила их в случайном порядке без названия метода и места в выдаче.');
insert('fresh-rows',freshModes.map(([key,label])=>{
  const r=fresh.methods[key];
  return tableRow([label,ratio(r.solved,r.tasks),number.format(100*r.hit_at_3)+' %',number.format(100*r.precision_at_3)+' %']);
}).join(''));
const totalCards=cards.length+wikidataCards.length+watchCards.length;
insert('catalog-size','В поиске '+number.format(totalCards)+' карточек. Из них '+number.format(wikidataCards.length)+' из Wikidata, '+cards.length+' учебных и '+watchCards.length+' произведений с проверенными ссылками. К этим '+watchCards.length+' произведениям привязаны '+watchOffers.length+' официальных страниц просмотра.');
insert('v2-rows',compared.map(key=>{
  const r=v2Rows[key];
  return '<tr><td>'+names[key]+'</td><td>'+r.solved+' / '+r.tasks+'</td><td>'+r.questions+'</td><td>'+number.format(r.median_session_ms)+' мс</td></tr>';
}).join(''));
const pair=snapshot.v2.paired;
insert('v2-takeaway','Агент с Qwen исправил '+pair.gains.length+ ' ответа простого поиска. Ещё '+pair.losses.length+' задачу решил только простой поиск в этой паре. Правила и Qwen нашли ответ в одних и тех же задачах.');
insert('v2-detail','Первичная проверка v2.0. Qwen распознала запрошенный формат в '+v2Rows.agent.raw_format_correct+' из '+v2Rows.agent.raw_format_total+' реплик до проверки кодом. После правки обработки дат повтор на этих же задачах дал '+revised.by_mode.agent.solved+' / '+revised.examples+' у агента.');
insert('course-rich',archive.with_words+' / '+archive.tasks);
insert('course-plain',archive.without_words+' / '+archive.tasks);
insert('course-reference','На тех же '+archive.tasks+' задачах простой поиск приложения решил '+archive.project_bm25_solved+', историческая версия агента с Qwen — '+archive.qwen_agent_solved+'.');
if(result!==source)writeFileSync(file,result);
console.log('Defense snapshot:',report.case_count,'historical tasks,',v2.examples,'v2 tasks,',fresh.methods.agent.tasks,'blind queries,',logic.summary.agent.total,'viewing regressions.');
