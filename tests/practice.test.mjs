import test from 'node:test';
import assert from 'node:assert/strict';
import {practiceRecord,practiceText} from '../ui/practice.mjs';
test('personal note preserves what was shown, including zero MCP calls on error',()=>{
  const turn=practiceRecord('Сюжет', {metrics:{latency_ms:13.9,model:'фактическая модель'},status:'error',trace:[]},'запасная');
  const file=practiceText([turn],'Мне пришлось повторить запрос.');
  assert.match(file,/фактическая модель/);assert.match(file,/14 мс/);
  assert.match(file,/Мне пришлось повторить запрос/);assert.doesNotMatch(file,/MCP:/);
});
