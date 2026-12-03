import test from 'node:test';
import assert from 'node:assert/strict';
import {createCatalog} from '../catalog.mjs';

test('Wikidata records can be indexed alongside course and watch records',()=>{
 const cards=[
  {id:'f01',title:'Синтетический пример',kind:'film',year:2020,genres:['драма'],description:'Учебная карточка'},
  {id:'wd_Q123',title:'Реальный пример',kind:'film',year:2014,genres:['драма'],description:'Описание из Wikidata',aliases:['Real Example'],keywords:['Real Example'],externalIds:{wikidata:'Q123'}},
  {id:'w01',title:'Бриллиантовая рука',kind:'film',year:1968,genres:['комедия'],description:'Турист и контрабандисты'}
 ];
 const index=createCatalog(cards);
 assert.equal(index.search('Real Example',{},5).candidates[0].id,'wd_Q123');
 assert.equal(index.get(['wd_Q123']).cards[0].externalIds.wikidata,'Q123');
});
