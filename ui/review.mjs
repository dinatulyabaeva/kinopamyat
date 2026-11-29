const byId = id => document.getElementById(id);
const decisions = [...document.querySelectorAll('[name=decision]')];
let rows = [], index = 0;
const answered = row => typeof row.relevant === 'boolean' && row.reason.trim().length > 0;

function load(value) {
  if (!Array.isArray(value) || !value.length || value.some(row =>
    !row || typeof row.token !== 'string' || !Array.isArray(row.turns) || !row.turns.every(t => typeof t === 'string') ||
    !row.card || typeof row.card.title !== 'string' || typeof row.card.description !== 'string' ||
    !Array.isArray(row.card.genres) || typeof row.criterion !== 'string' ||
    (row.relevant !== null && typeof row.relevant !== 'boolean') || typeof row.reason !== 'string') ||
    new Set(value.map(row => row.token)).size !== value.length) throw Error('Нужен JSON с карточками, критериями и уникальными идентификаторами из этой серии.');
  rows = value;
  index = Math.max(0, rows.findIndex(row => !answered(row)));
  byId('status').textContent = '';
  draw();
}
function progress() {
  const done = rows.filter(answered).length;
  byId('progress').max = rows.length;
  byId('progress').value = done;
  byId('progress-text').textContent = 'Карточка ' + (index + 1) + ' из ' + rows.length + ' · Оценено ' + done + ' из ' + rows.length;
  byId('download').textContent = done === rows.length ? 'Скачать итоговые оценки' : 'Скачать черновик';
}
function draw() {
  const row = rows[index];
  const card = row.card;
  byId('task').hidden = false;
  byId('turns').replaceChildren(...row.turns.map(text => {
    const li = document.createElement('li'); li.textContent = text; return li;
  }));
  byId('criterion').textContent = row.criterion;
  byId('title').textContent = card.title;
  byId('meta').textContent = [card.kind === 'series' ? 'Сериал' : 'Фильм',card.year,...card.genres].filter(Boolean).join(' · ');
  byId('description').textContent = card.description;
  for (const button of decisions) button.checked = row.relevant === (button.value === 'yes');
  byId('reason').value = row.reason;
  byId('previous').disabled = index === 0;
  byId('next').disabled = index === rows.length - 1;
  progress();
}
for (const button of decisions) button.addEventListener('change', () => {
  rows[index].relevant = button.value === 'yes'; progress();
});
byId('reason').addEventListener('input', event => { rows[index].reason = event.target.value; progress(); });
byId('previous').addEventListener('click', () => { index--; draw(); });
byId('next').addEventListener('click', () => { index++; draw(); });
byId('download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(rows,null,2)], {type:'application/json'}));
  const a = document.createElement('a'); a.href = url;
  a.download = rows.every(answered) ? 'ratings-human.json' : 'ratings-draft.json';
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
byId('file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try { load(JSON.parse(await file.text())); }
  catch (error) { byId('status').textContent = 'Загрузить файл не удалось. ' + error.message; }
});
try {
  const response = await fetch('/evaluation/fresh/blind.json');
  if (!response.ok) throw Error('HTTP ' + response.status);
  load(await response.json());
} catch {
  byId('progress-text').textContent = 'Задания не загрузились. Откройте сохранённый JSON ниже.';
}
