#!/usr/bin/env node
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const arg=(name,fallback)=>{const i=process.argv.indexOf(name);return i<0?fallback:process.argv[i+1]};
const limit=Math.max(1,Math.min(1000,Number(arg('--limit','1000'))||1000));
const endpoint='https://query.wikidata.org/sparql';
const query=`SELECT ?item ?itemLabel ?itemAltLabel ?itemDescription ?kind (MIN(YEAR(?date)) AS ?year) (GROUP_CONCAT(DISTINCT ?genreLabel; separator="|") AS ?genres) (SAMPLE(?imdb) AS ?imdbId) WHERE { { ?item wdt:P31/wdt:P279* wd:Q11424 . BIND("film" AS ?kind) } UNION { ?item wdt:P31/wdt:P279* wd:Q5398426 . BIND("series" AS ?kind) } ?item wdt:P577 ?date . FILTER(YEAR(?date) >= 1888 && YEAR(?date) <= YEAR(NOW()) + 2) OPTIONAL { ?item wdt:P136 ?genre . } OPTIONAL { ?item wdt:P345 ?imdb . } SERVICE wikibase:label { bd:serviceParam wikibase:language "ru,en". } } GROUP BY ?item ?itemLabel ?itemAltLabel ?itemDescription ?kind ORDER BY ?item LIMIT ${limit}`;
const url=new URL(endpoint);url.searchParams.set('query',query);url.searchParams.set('format','json');
const response=await fetch(url,{headers:{accept:'application/sparql-results+json','user-agent':'KinopamyatCourseProject/1.0 (public metadata import)'}});
if(!response.ok)throw new Error('Wikidata SPARQL HTTP '+response.status);
const payload=await response.json();const rows=payload.results?.bindings;if(!Array.isArray(rows))throw new Error('Некорректный ответ Wikidata');
const text=(row,key)=>row[key]?.value??'';const byId=new Map();
for(const row of rows){
 const qid=text(row,'item').match(/Q\d+$/)?.[0];const title=text(row,'itemLabel').trim();const year=Number(text(row,'year'));
 if(!qid||!title||!Number.isInteger(year))continue;
 const id='wd_'+qid;const current=byId.get(id)??{id,title,kind:text(row,'kind')==='series'?'series':'film',year,genres:[],description:text(row,'itemDescription').trim()||'Описание сюжета отсутствует в источнике Wikidata.',keywords:[],aliases:[],externalIds:{wikidata:qid}};
 const alt=text(row,'itemAltLabel').split(',').map(x=>x.trim()).filter(x=>x&&x!==title);
 const genres=text(row,'genres').split('|').map(x=>x.trim()).filter(Boolean);
 current.aliases=[...new Set([...current.aliases,...alt])].slice(0,20);current.genres=[...new Set([...current.genres,...genres])].slice(0,12);current.keywords=[...new Set([...current.keywords,...alt])].slice(0,30);
 const imdb=text(row,'imdbId');if(imdb)current.externalIds.imdb=imdb;byId.set(id,current);
}
const cards=[...byId.values()].sort((a,b)=>a.title.localeCompare(b.title,'ru'));
if(cards.length<Math.min(100,limit))throw new Error('Получено слишком мало карточек ('+cards.length+'). Выходной файл не перезаписан.');
const retrievedAt=new Date().toISOString();
await writeFile(path.join(root,'data/wikidata-catalog.json'),JSON.stringify(cards,null,2)+'\n');
await writeFile(path.join(root,'data/wikidata-import-manifest.json'),JSON.stringify({source:'Wikidata SPARQL',retrievedAt,count:cards.length,endpoint},null,2)+'\n');
console.log(JSON.stringify({source:'Wikidata SPARQL',retrievedAt,count:cards.length,output:'data/wikidata-catalog.json'},null,2));
