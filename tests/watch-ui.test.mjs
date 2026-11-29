import test from 'node:test';
import assert from 'node:assert/strict';
import {describeOffer,describeConditions,watchExplanation} from '../ui/watch.mjs';
import {practiceRecord,practiceText} from '../ui/practice.mjs';

test('separate audio, subtitles, and unknown territory in the viewer-facing explanation',()=>{
  const offer={provider:'RUTUBE',url:'https://rutube.ru/video/example/',source:'https://rutube.ru/video/example/',
    maxHeight:720, free:true,audio:null,subtitles:['ru'],regions:null,checkedAt:'2026-11-29'};
  const view=describeOffer(offer);
  const facts=Object.fromEntries(view.labels);
  assert.equal(facts['Доступ'],'Бесплатно');
  assert.equal(facts['Качество по источнику'],'720p');
  assert.equal(facts['Звук'],'Нет сведений');
  assert.equal(facts['Субтитры'],'русский');
  assert.equal(facts['Регионы'],'Нет сведений');
  assert.match(view.checked,/2026/);
  assert.equal(view.link,offer.url);
  assert.equal(describeOffer({...offer, url:'javascript:alert(1)'}).link,'');
  const conditions=describeConditions({free:true,subtitles:'ru',region:'KZ',minHeight:720});
  assert.match(conditions,/субтитры — русский/);
  assert.match(conditions,/Казахстан/);
  assert.match(conditions,/720p/);
  assert.match(watchExplanation({status:'unknown',unknownFields:['region']}),/регион/);
});

test('personal review keeps the observed viewing decision and dated platform link',()=>{
  const watch={status:'match', offers:[{provider:'RUTUBE',url:'https://rutube.ru/video/example/',checkedAt:'2026-11-29'}]};
  const turn=practiceRecord('Где посмотреть?',{status:'results',cards:[{title:'Пример',watch}],watch:{filters:{free:true}},trace:[]},'Поиск по правилам');
  const note=practiceText([turn],'Проверила ссылку.');
  assert.match(note,/бесплатно/);
  assert.match(note,/RUTUBE · https:\/\/rutube.ru\/video\/example\/ · 29 ноября 2026/);
});

test('the viewer sees alternative languages and excluded providers',()=>{
  assert.equal(describeConditions({audio:'en',subtitles:'ru',languageMatch:'any',excludeProviders:['RUTUBE','YouTube']}),
    'звук — английский или субтитры — русский · кроме RUTUBE, YouTube');
  assert.equal(describeConditions({audio:'en',subtitles:'ru'}),'звук — английский и субтитры — русский');
});
