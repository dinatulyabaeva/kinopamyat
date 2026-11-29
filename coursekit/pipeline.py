"""Private benchmark CLI. Inputs, annotations and outputs stay on the operator's machine."""
import argparse
import hashlib
import importlib.util
import json
import os
import random
import secrets
import statistics
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
MODULE = "Поисковый_ассистент/tools/catalog_tools.py"
TOOL_HASH = "1bd1fa6f7e1585328f0f08242bdb0c64a5b59f3d37921ec0bddc27942c4a6bb6"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def file_hash(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def private(path):
    path = Path(path).resolve()
    if path == ROOT or ROOT in path.parents:
        raise ValueError("Приватные файлы должны находиться за пределами исходного проекта")
    return path


def read(path):
    return json.loads(private(path).read_text(encoding="utf-8"))


def dump(path, data):
    path = private(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.open("x", encoding="utf-8") as out:
        json.dump(data, out, indent=2, ensure_ascii=False, allow_nan=False)
        out.write("\n")


def rows(path):
    path = private(path)
    with path.open(encoding="utf-8-sig") as src:
        return [json.loads(x) for x in src if x.strip()]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def by_id(items):
    result = {item["id"]: item for item in items}
    require(len(result) == len(items) and all(isinstance(k, str) and k for k in result),
            "Пустой или повторный ID")
    return result


def load_course(archive, tmp):
    with ZipFile(private(archive)) as z:
        source = z.read(MODULE)
    require(digest(source) == TOOL_HASH, "Изменилась версия исходного модуля. Проверьте контракт и контрольную сумму.")
    path = Path(tmp) / "catalog_tools.py"
    path.write_bytes(source)
    spec = importlib.util.spec_from_file_location("approved_course_ranker", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def adapted(source):
    cards = []
    omitted = Counter()
    for row in source:
        if row.get("is_series") is None or row.get("year") is None:
            if row.get("is_series") is None: omitted["missing_kind"] += 1
            if row.get("year") is None: omitted["missing_year"] += 1
            continue
        tags = list(dict.fromkeys(filter(None, [row.get("original_title"), *(row.get("aliases") or [])])))
        cards.append({"id": row["card_id"], "title": row["title"], "description": row.get("description") or "",
                      "kind": "series" if row["is_series"] else "film", "year": row["year"],
                      "genres": row.get("genres") or [], "keywords": tags})
    require(cards, "После проверки метаданных не осталось допустимых карточек")
    return cards, omitted


def prepare(a):
    source = rows(a.catalog)
    with tempfile.TemporaryDirectory() as tmp:
        validator = load_course(a.course_zip, tmp)
        validator.validate_catalog(source)
    cards, omitted = adapted(source)
    out = private(a.out)
    dump(out/"catalog.json", cards)
    dump(out/"coverage.json", {"source_sha256":file_hash(a.catalog), "included_sha256":file_hash(out/"catalog.json"),
                              "rows":len(source), "included":len(cards), "excluded":len(source)-len(cards),
                              "reasons_can_overlap":dict(omitted), "course_tool_sha256":TOOL_HASH})


def native_dev(a):
    # The teacher's judgment scales and ranking metrics stay inside its implementation.
    source, queries = rows(a.catalog), rows(a.queries)
    with tempfile.TemporaryDirectory() as tmp:
        course = load_course(a.course_zip, tmp)
        ids = course.validate_catalog(source)
        course.validate_queries(queries)
        predictions = course.predict(course.LexicalIndex(source), queries, k=3)
        manifests = {}
        for name, location in (("human", a.human), ("llm", a.llm)):
            if location is None:
                continue
            judgments = rows(location)
            metrics = course.evaluate(queries, judgments, predictions, k=3, relevant_at_least=2, card_ids=ids)
            manifests[name] = {"file_sha256":file_hash(location), "metrics":metrics,
                               "actual_sources":sorted({row["label_source"] for row in judgments})}
        if "llm" in manifests:
            require(not set(manifests["llm"]["actual_sources"]) & set(manifests["human"]["actual_sources"]),
                    "Укажите отдельные источники оценок человека и LLM")
    dump(a.out, {"scope":"dev, оригинальный инструмент и нативные поля, k=3, relevance>=2",
                 "catalog_sha256":file_hash(a.catalog),"queries_sha256":file_hash(a.queries),
                 "course_tool_sha256":TOOL_HASH,"references":manifests,"predictions":predictions})


def clean(text):
    return " ".join(text.lower().replace("ё","е").split()).strip(" .!?")


def validate_tasks(tasks):
    by_id(tasks)
    groups, texts = set(), set()
    for task in tasks:
        require(set(task) <= {"id","group","turns","clarification_reply"}, "В файл сценариев попали дополнительные поля")
        require(isinstance(task.get("group"),str) and clean(task["group"]), "Требуется семейство общего сюжета/цели")
        require(isinstance(task.get("turns"),list) and 0 < len(task["turns"]) <= 20, "Некорректные реплики")
        require(all(isinstance(t,str) and clean(t) and len(t)<=1200 for t in task["turns"]), "Некорректный текст")
        require(isinstance(task.get("clarification_reply"), str) and 0<len(task["clarification_reply"])<=1200,
                "Нужен заранее подготовленный ответ на уточнение")
        groups.add(clean(task["group"]))
        texts.add(tuple(clean(t) for t in task["turns"]))
    return groups,texts


def freeze(a):
    dev,hold,gold = read(a.dev), read(a.holdout), read(a.gold)
    require(dev and hold, "Нужны непустые dev и holdout")
    dg,dt = validate_tasks(dev)
    hg,ht = validate_tasks(hold)
    require(not(dg & hg or dt & ht or by_id(dev).keys() & by_id(hold).keys()),
            "У dev и holdout совпадают группа, задача или последовательность реплик")
    require(set(by_id(gold))==set(by_id(hold)), "Эталон должен покрыть каждую задачу holdout ровно один раз")
    for g in gold:
        require(g.get("expected") in {"cards","empty"} and isinstance(g.get("criterion"),str) and g["criterion"].strip(),
                "Для каждого запроса нужны ожидаемый тип ответа и заданное человеком правило")
    out = private(a.out)
    dump(out/"tasks.json",hold)
    dump(out/"lock.json",{"tasks_sha256":file_hash(out/"tasks.json"), "dev_sha256":file_hash(a.dev),
                          "gold_sha256":file_hash(a.gold), "catalog_sha256":file_hash(private(a.catalog)),
                          "dev_count":len(dev),"holdout_count":len(hold)})


def check_run(a):
    cohort, lock, result = read(a.tasks),read(a.lock),read(a.run)
    require(file_hash(private(a.tasks))==lock["tasks_sha256"]==result["tasks_sha256"],"Изменились запросы")
    require(result["catalog_sha256"]==lock["catalog_sha256"], "Подменён каталог")
    require(set(by_id(cohort))==set(by_id(result["tasks"])),"Неполный парный прогон")
    return cohort,lock,result


def genres_match(card,f):
    norm=lambda g: g.lower().replace("ё","е")
    g={norm(x) for x in (card.get("genres") or [])}
    return {norm(x) for x in f.get("genres",[])} <= g and not (g & {norm(x) for x in f.get("excludeGenres",[])})


def official(a):
    _,lock,run=check_run(a)
    source=rows(a.catalog)
    coverage=read(a.coverage)
    require(coverage["source_sha256"]==file_hash(a.catalog) and coverage["included_sha256"]==lock["catalog_sha256"],
            "Нужен исходный каталог той же версии, что у сервиса")
    included=[r for r in source if r.get("is_series") is not None and r.get("year") is not None]
    by_card={r["card_id"]:r for r in included}
    with tempfile.TemporaryDirectory() as tmp:
        course=load_course(a.course_zip,tmp)
        index=course.LexicalIndex(included)
        for task in run["tasks"]:
            timeline=[]
            for event in task["baseline"]:
                args=event.get("search")
                require(isinstance(args,dict),"Нет сохранённого входа простого поиска. Повторите парный прогон")
                f=args["filters"]
                start=time.perf_counter()
                hits=index.search(args["query"], k=len(included), kind=f.get("kind"),
                                  year_min=f.get("yearMin"), year_max=f.get("yearMax"))
                ids=[hit["card_id"] for hit in hits if genres_match(by_card[hit["card_id"]],f)][:3]
                timeline.append({"status":"results" if ids else "empty","ids":ids,"ranker_ms":(time.perf_counter()-start)*1000,
                                 "search":args,"question":None})
            task["course_bm25"]=timeline
    run["course_tool_sha256"]=TOOL_HASH
    dump(a.out,run)


ARMS=("baseline","course_bm25","agent")


def blind(a):
    tasks,lock,run=check_run(a)
    gold=by_id(read(a.gold))
    require(file_hash(private(a.gold))==lock["gold_sha256"],"Изменился закрытый эталон")
    require(file_hash(private(a.catalog))==lock["catalog_sha256"],"Изменился каталог")
    cards=by_id(read(a.catalog))
    pool,keys=[],[]
    runs=by_id(run["tasks"])
    for task in tasks:
        qid=task["id"]
        pooled={i for arm in ARMS for i in runs[qid][arm][-1]["ids"][:3]}
        for cid in sorted(pooled):
            token=secrets.token_hex(16)
            require(cid in cards,"В выдаче неизвестный ID")
            card=cards[cid]
            pool.append({"token":token,"turns":task["turns"],"if_asked":task["clarification_reply"],
                         "criterion":gold[qid]["criterion"], "card":{k:card[k] for k in ("title","kind","genres","year","description")},
                         "relevant":None,"reason":""})
            keys.append({"token":token,"task":qid,"card":cid})
    random.SystemRandom().shuffle(pool)
    out=private(a.out)
    dump(out/"review.json",pool)
    dump(out/"sealed-key.json",{"run_sha256":file_hash(private(a.run)),"pairs":keys})


def score(a):
    tasks,lock,run=check_run(a)
    key=read(a.key)
    gold=by_id(read(a.gold))
    require(file_hash(private(a.gold))==lock["gold_sha256"] and key["run_sha256"]==file_hash(private(a.run)),
            "Изменился эталон или прогон, по которому собрана разметка")
    review=read(a.review)
    answer={r["token"]:r for r in review}
    keys=key["pairs"]
    require(len(answer)==len(review)==len(keys) and set(answer)=={k["token"] for k in keys},
            "Список оценок неполон или содержит повторы")
    judged={}
    for k in keys:
        r=answer[k["token"]]
        require(type(r["relevant"]) is bool and isinstance(r.get("reason"),str) and r["reason"].strip(),
                "Разметчик должен оценить каждую пару и записать причину")
        require(not (r["relevant"] and gold[k["task"]]["expected"]=="empty"),
                "Нашлась релевантная карточка для исхода empty. Нужны арбитраж и новая версия эксперимента.")
        judged[k["task"],k["card"]]=r["relevant"]
    report={}
    detail={}
    for arm in ARMS:
        solved=[]; questions=[]; durations=[]; usage=[]; errors=0
        for task in run["tasks"]:
            events=task[arm]
            last=events[-1]
            expected=gold[task["id"]]["expected"]
            ids=last["ids"][:3]
            ok=last["status"]=="empty" and not ids if expected=="empty" else (
                last["status"]=="results" and any(judged[task["id"],i] for i in ids))
            errors+=sum(e["status"]=="error" for e in events)
            solved.append(ok)
            detail.setdefault(task["id"],{})[arm]={"solved":ok,"status":last["status"],"top3":ids}
            questions.append(sum(bool(e.get("question")) for e in events))
            durations.append(sum(e.get("ranker_ms",e.get("metrics",{}).get("latency_ms",0)) for e in events))
            if arm=="agent":
                usage.extend([e.get("observed_usage") for e in events])
        report[arm]={"solved":sum(solved),"tasks":len(solved),"success_rate":sum(solved)/len(solved),
                     "questions_per_task":statistics.mean(questions),"error_turns":errors,
                     ("median_ranker_only_ms" if arm=="course_bm25" else "median_task_ms"):statistics.median(durations)}
        if arm=="agent":
            known=all(u and all(type(u.get(k)) is int and u[k]>=0 for k in ("input_tokens","output_tokens")) for u in usage)
            tokens=({k:sum(u[k] for u in usage) for k in ("input_tokens","output_tokens")} if known else None)
            cost=None
            if tokens and a.rub_in is not None and a.rub_out is not None:
                cost=(tokens["input_tokens"]*a.rub_in+tokens["output_tokens"]*a.rub_out)/1000
            report[arm].update({"observed_tokens":tokens,"rubles_for_tokens":cost,
                                "rubles_for_tokens_per_task":cost/len(solved) if cost is not None else None})
    require((a.rub_in is None)==(a.rub_out is None) and all(v is None or v>=0 for v in [a.rub_in,a.rub_out]),
            "Тариф задаётся двумя неотрицательными значениями")
    paired=Counter((s["agent"]["solved"],s["course_bm25"]["solved"]) for s in detail.values())
    dump(a.out,{"cohort":lock,"service":run["service"],"runtime":run["runtime"],"tool_sha256":run["course_tool_sha256"],
                "rub_per_1000":{"input":a.rub_in,"output":a.rub_out}, "metrics":report,
                "agent_vs_course":{"both":paired[True,True],"agent_only":paired[True,False],
                                   "course_only":paired[False,True],"neither":paired[False,False]},"per_task":detail})


def main():
    os.umask(0o077)
    sys.dont_write_bytecode=True
    p=argparse.ArgumentParser(description=__doc__)
    sub=p.add_subparsers(required=True)
    for name,method,params in [
        ("prepare",prepare,["course-zip","catalog","out"]),
        ("native-dev",native_dev,["course-zip","catalog","queries","human","out"]),
        ("freeze",freeze,["dev","holdout","gold","catalog","out"]),
        ("official",official,["tasks","lock","run","catalog","coverage","course-zip","out"]),
        ("blind",blind,["tasks","lock","run","gold","catalog","out"]),
        ("score",score,["tasks","lock","run","gold","key","review","out"])]:
        parser=sub.add_parser(name)
        for arg in params: parser.add_argument("--"+arg,required=True,type=Path)
        if name=="native-dev": parser.add_argument("--llm",type=Path)
        if name=="score":
            parser.add_argument("--rub-in",type=float);parser.add_argument("--rub-out",type=float)
        parser.set_defaults(method=method)
    args=p.parse_args()
    args.method(args)


if __name__=="__main__":
    main()
