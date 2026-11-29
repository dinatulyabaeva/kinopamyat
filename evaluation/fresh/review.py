"""Rebuild a blind ranking pool on a public fictional catalogue, then score complete ratings."""
import argparse
import hashlib
import json
import os
import random
import statistics
import sys
import tempfile
import time
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'coursekit'))
from replay_public_40 import EXPECTED_TOOL, convert, keep_card, load_ranker

MODES = ('baseline', 'course_bm25', 'rules', 'agent')


def read(path):
    return json.loads(Path(path).read_text())


def save(path, value):
    with open(path, 'x', encoding='utf-8') as out:
        print(json.dumps(value, ensure_ascii=False, indent=2), file=out)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def token(qid, cid):
    return hashlib.sha256(f'pool-fresh-1/{qid}/{cid}'.encode()).hexdigest()[:20]


def inputs(path):
    run = read(path)
    for file in ('data/catalog.json', 'evaluation/fresh/cases.json'):
        if run['hashes'][file] != sha(ROOT / file):
            raise ValueError('The recorded run belongs to another fixture: ' + file)
    return run, read(HERE / 'cases.json'), read(ROOT / 'data/catalog.json')


def prepare(args):
    run, tasks, cards = inputs(args.run)
    by_card = {card['id']:card for card in cards}
    mapped = [convert(c) for c in cards]
    enrichments = [dict(card_id=c['id'], phrases=c['keywords']) for c in cards]
    course_rows = []
    with tempfile.TemporaryDirectory() as directory:
        course = load_ranker(args.course_zip, Path(directory))
        course.validate_catalog(mapped)
        ranker = course.LexicalIndex(mapped, enrichments=enrichments)
        for row in run['rows']:
            if row['mode'] != 'baseline':
                continue
            turns = []
            for turn in row['turns']:
                search = turn['search']
                filters = search['filters']
                start = time.perf_counter()
                hits = ranker.search(search['query'], k=len(cards), kind=filters.get('kind'),
                                     year_min=filters.get('yearMin'), year_max=filters.get('yearMax'))
                ids = [r['card_id'] for r in hits if keep_card(by_card[r['card_id']], filters)][:3]
                duration = (time.perf_counter() - start)*1000
                turns.append(dict(message=turn['message'], ids=ids, status='results' if ids else 'empty',
                                  elapsed_ms=round(duration, 4), question=None, model_calls=0,
                                  input_tokens=0, output_tokens=0))
            course_rows.append(dict(task=row['task'], mode='course_bm25', turns=turns))
    args.out.mkdir(parents=True, exist_ok=True)
    save(args.out/'course.json', dict(tool_sha256=EXPECTED_TOOL, rows=course_rows))
    rows = run['rows'] + course_rows
    pool = []
    for task in tasks:
        qid = task['id']
        ids = {i for row in rows if row['task']==qid for i in row['turns'][-1]['ids']}
        for cid in sorted(ids):
            c = by_card[cid]
            pool.append(dict(token=token(qid, cid), turns=task['turns'], criterion=task['criterion'],
                             card={k:c[k] for k in ('title','year','kind','genres','description')},
                             relevant=None, reason=''))
    random.Random(167921).shuffle(pool)
    save(args.out/'blind.json', pool)


def mark(args):
    """Interactive, resumable human review. The rater sees only the blind sheet."""
    sheet = read(args.blind)
    if args.out.resolve() == args.blind.resolve():
        raise ValueError('Выберите отдельный путь для своих оценок')
    ratings = read(args.out) if args.out.exists() else sheet
    immutable = lambda row: {key:value for key,value in row.items() if key not in ('relevant','reason')}
    if [immutable(r) for r in ratings] != [immutable(r) for r in sheet]:
        raise ValueError('Файл оценок относится к другому заданию')
    for i, row in enumerate(ratings, 1):
        if type(row.get('relevant')) is bool and row.get('reason','').strip():
            continue
        card = row['card']
        print(f"\n{i}/{len(ratings)}. " + " → ".join(row['turns']))
        print(row['criterion'])
        print(f"{card['title']} ({card['year']}, {card['kind']}) · " + ", ".join(card['genres']))
        print(card['description'])
        while True:
            value = input("Подходит [д/н], сохранить и выйти [в]? ").strip().casefold()
            if value in ('в','q'):
                return
            if value in ('д','н','y','n'):
                break
        reason = ''
        while not reason:
            reason = input('Какое поле карточки обосновывает ваш ответ? ').strip()
        row.update(relevant=value in ('д','y'), reason=reason)
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=args.out.parent, delete=False) as f:
            print(json.dumps(ratings, ensure_ascii=False, indent=2), file=f)
            temp = f.name
        os.replace(temp, args.out)
    print(f"Готово. Оценено пар: {len(ratings)}. Результат: {args.out}")


def q95(values):
    return sorted(values)[(95 * len(values) + 99)//100-1]


def score(args):
    run, cases, cards = inputs(args.run)
    archive = read(args.course)
    if archive['tool_sha256'] != EXPECTED_TOOL:
        raise ValueError('Unexpected course code hash')
    modes = list(MODES)
    joins = {(r['mode'],r['task']):r for r in run['rows'] + archive['rows']}
    if len(joins) != len(run['rows']) + len(archive['rows']) or set(joins) != {(m,t['id']) for m in modes for t in cases}:
        raise ValueError('Duplicate or incomplete arms or tasks')
    labels = read(args.labels)
    answers = {}
    for item in labels:
        if type(item['relevant']) is not bool or not item['reason'].strip() or item['token'] in answers:
            raise ValueError('Every pair requires a unique binary rating and reason')
        answers[item['token']] = item['relevant']
    expected_tokens = {token(task,cid) for (_,task), row in joins.items() for cid in row['turns'][-1]['ids']}
    if expected_tokens != set(answers):
        raise ValueError('Incomplete or extra labels')
    source_cards = {c['id']:c for c in cards}
    source_tasks = {c['id']:c for c in cases}
    rated_rows = {item['token']:item for item in labels}
    for (_, qid), row in joins.items():
        for cid in row['turns'][-1]['ids']:
            card = {k:source_cards[cid][k] for k in ('title','year','kind','genres','description')}
            rating = rated_rows[token(qid,cid)]
            if (rating['card'] != card or rating['turns'] != source_tasks[qid]['turns']
                    or rating['criterion'] != source_tasks[qid]['criterion']):
                raise ValueError('Published rating belongs to a modified question or card')
    metrics = {}
    per_task = defaultdict(dict)
    for mode in modes:
        all_times, top_hits, mrr, precision3 = [],[],[],[]
        shown = relevant = success = questions = calls = input_tokens = output_tokens = 0
        for c in cases:
            row = joins[mode,c['id']]
            turns = row['turns']
            if len(turns) != len(c['turns']):
                raise ValueError('Inconsistent completed dialogue')
            last = turns[-1]
            ids = last['ids']
            if len(ids)>3 or len(set(ids))!=len(ids):
                raise ValueError('Invalid ranking')
            judgements = [answers[token(c['id'], cid)] for cid in ids]
            ranks = [i for i,v in enumerate(judgements, 1) if v]
            if c['expected'] == 'empty':
                if ranks:
                    raise ValueError('Source pool contradicts a preregistered absence, please arbitrate')
                solved = last['status']=='empty' and not ids
            else:
                solved = last['status']=='results' and bool(ranks)
                top_hits.append(bool(ranks))
                mrr.append(1/ranks[0] if ranks else 0)
                precision3.append(sum(judgements)/3)
            relevant += sum(judgements)
            shown += len(ids)
            success += solved
            all_times.append(sum(t['elapsed_ms'] for t in turns))
            questions += sum(bool(t['question']) for t in turns)
            calls += sum(t['model_calls'] for t in turns)
            input_tokens += sum(t['input_tokens'] for t in turns)
            output_tokens += sum(t['output_tokens'] for t in turns)
            per_task[c['id']][mode] = dict(status=last['status'], top3=ids, relevant=judgements, solved=solved)
        metrics[mode] = dict(tasks=len(cases), solved=success, questions=questions,
            card_tasks=len(top_hits), hit_tasks=sum(top_hits), hit_at_3=round(statistics.mean(top_hits),4),
            mrr_at_3=round(statistics.mean(mrr),4), precision_at_3=round(statistics.mean(precision3),4),
            shown_cards=shown, relevant_shown=relevant, questions_per_task=round(questions/len(cases),3),
            p50_task_ms=round(statistics.median(all_times),2),p95_task_ms=round(q95(all_times),2),
            timing_scope='ranker only' if mode=='course_bm25' else 'all turns over loopback',
            model_calls=calls,input_tokens=input_tokens,output_tokens=output_tokens,external_api_rub=0)
    save(args.out, dict(rater_type=args.rater, labels_sha256=sha(args.labels),cases_sha256=sha(HERE/'cases.json'),
        run_sha256=sha(args.run),course_output_sha256=sha(args.course),pairs=len(answers),methods=metrics,
        sensitivity_without_ambiguous_F10={mode:dict(solved=sum(vals[mode]['solved'] for qid,vals in per_task.items() if qid!='F10'), tasks=len(cases)-1) for mode in modes},
        per_task=per_task))


if __name__=='__main__':
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(required=True)
    for name,fn,fields in [('prepare',prepare,['run','course-zip','out']),('score',score,['run','course','labels','out']),('mark',mark,['blind','out'])]:
        child = sub.add_parser(name)
        for field in fields:
            child.add_argument('--'+field,type=Path,required=True)
        if name=='score':
            child.add_argument('--rater',choices=('llm','human'),required=True)
        child.set_defaults(run_fn=fn)
    args=p.parse_args()
    args.run_fn(args)
