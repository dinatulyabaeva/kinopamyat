"""Run a protected, synthetic Alice-compatible workflow with a genuine *local* Qwen.

The fixtures and scripted reviewer here are invented. A course archive is read
only to import its verified code member. This program never reads its data files.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

from pipeline import ROOT, dump, private, read


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--course-zip",required=True,type=Path)
    p.add_argument("--local-model",required=True,type=Path)
    p.add_argument("--report",required=True,type=Path)
    a=p.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="cinema-synthetic-") as temp:
        d=Path(temp)
        catfile=d/"synthetic.jsonl"
        cards=[
          ("z1","Фаянсовая орбита",False,2020,["драма"],"Керамист очищает фарфоровую сферу."),
          ("z2","Сапфировый мост",True,2021,["детектив"],"Сыщик осматривает виадук в тумане."),
          ("z3","Тонкая тропа",False,2000,["комедия"],"Курьер собирает почту."),
          ("z4","Без года",False,None,["драма"],"Учебный пример пропуска года."),
        ]
        with catfile.open("w") as out:
            for cid,title,series,year,genres,desc in cards:
                out.write(json.dumps(dict(card_id=cid,title=title,is_series=series,year=year,genres=genres,
                                          description=desc,aliases=[],original_title=""),ensure_ascii=False)+"\n")
        tasks=[
          {"id":"T1","group":"фарфор","turns":["Найди «Фаянсовая орбита»."],"clarification_reply":"Про керамиста."},
          {"id":"T2","group":"нет решения","turns":["Телепортация верблюда в стратосферу"],"clarification_reply":"Про верблюда."},
          {"id":"T3","group":"виадук","turns":["Сапфировый мост","Только сериал после 2019 года"],"clarification_reply":"Помню виадук."},
        ]
        target={"T1":"Фаянсовая орбита","T2":None,"T3":"Сапфировый мост"}
        gold=[{"id":t["id"],"expected":"empty" if target[t["id"]] is None else "cards",
               "criterion":("Нет совпадающего сюжета во всей маленькой фикстуре." if target[t["id"]] is None else
                            "Подходит "+target[t["id"]]+", с учётом условий всех реплик.")} for t in tasks]
        dev=[{"id":"D1","group":"курьер","turns":["Курьер собирает почту"],"clarification_reply":"Это комедия."}]
        dump(d/"dev",dev);dump(d/"hold",tasks);dump(d/"gold",gold)
        def cli(stage,*args,fails=False):
            run=subprocess.run([sys.executable,str(ROOT/"coursekit/pipeline.py"),stage,*map(str,args)],
                               capture_output=True,text=True,cwd=ROOT)
            if (run.returncode!=0)!=fails: raise RuntimeError(stage+" "+run.stderr)
        zip_path=private(a.course_zip)
        def write_jsonl(name, items):
            (d/name).write_text("".join(json.dumps(row,ensure_ascii=False)+"\n" for row in items),encoding="utf-8")
        write_jsonl("devqueries",[{"query_id":"D1","text":"курьер"}])
        for origin in ("human","llm"):
            write_jsonl(origin,[{"query_id":"D1","card_id":"z3","relevance":2,"label_source":origin}])
        cli("native-dev","--course-zip",zip_path,"--catalog",catfile,"--queries",d/"devqueries",
            "--human",d/"human","--llm",d/"llm","--out",d/"dev-metrics")
        assert set(read(d/"dev-metrics")["references"])=={"human","llm"}
        cli("prepare","--course-zip",zip_path,"--catalog",catfile,"--out",d/"data")
        coverage=read(d/"data/coverage.json")
        assert coverage["excluded"]==1 and coverage["included"]==3
        freeze_args=["--holdout",d/"hold","--gold",d/"gold","--catalog",d/"data/catalog.json","--out",d/"frozen"]
        cli("freeze","--dev",d/"hold",*freeze_args,fails=True)
        cli("freeze","--dev",d/"dev",*freeze_args)
        args=["--tasks",d/"frozen/tasks.json","--lock",d/"frozen/lock.json"]
        with socket.socket() as s:
            s.bind(("127.0.0.1",0));port=s.getsockname()[1]
        host=f"http://127.0.0.1:{port}"
        env={k:v for k,v in os.environ.items() if not k.startswith(("LLM_","YANDEX_","ALICE_"))}
        env.update(PRIVATE_ACCESS_PASSWORD=secrets.token_urlsafe(24),DATA_CATALOG_PATH=str(d/"data/catalog.json"),
                   QWEN_LOCAL="1",QWEN_MODEL_DIR=str(a.local_model.resolve()),QWEN_THREADS="2",
                   LLM_ENABLED="0",HF_HUB_OFFLINE="1")
        server=subprocess.Popen(["node","server.mjs","--port",str(port),"--host","127.0.0.1"],cwd=ROOT,
                                env=env,stdout=subprocess.DEVNULL)
        try:
            end=time.monotonic()+120
            while True:
                try: urllib.request.urlopen(host+"/api/private-manifest",timeout=3)
                except urllib.error.HTTPError as err:
                    if err.code==401: break
                    raise
                except urllib.error.URLError:
                    if time.monotonic()>=end or server.poll() is not None: raise
                    time.sleep(.25);continue
                raise AssertionError("Закрытый адрес ответил без аутентификации")
            subprocess.run(["node","coursekit/run-paired.mjs",host,str(args[1]),str(args[3]),str(d/"paired")],
                           cwd=ROOT,env=env,check=True,timeout=240)
        finally:
            server.terminate();server.wait(timeout=30)
        cli("official",*args,"--run",d/"paired","--catalog",catfile,"--coverage",d/"data/coverage.json",
            "--course-zip",zip_path,"--out",d/"combined")
        cli("blind",*args,"--run",d/"combined","--gold",d/"gold","--catalog",d/"data/catalog.json","--out",d/"reviewer")
        blind=read(d/"reviewer/review.json")
        assert all(set(x)=={"token","turns","if_asked","criterion","card","relevant","reason"} for x in blind)
        score_args=[*args,"--run",d/"combined","--gold",d/"gold","--key",d/"reviewer/sealed-key.json",
                    "--review",d/"reviewer/review.json","--out",d/"score"]
        cli("score",*score_args,fails=True)
        ids={tuple(t["turns"]):t["id"] for t in tasks}
        for x in blind:
            x["relevant"]=x["card"]["title"]==target[ids[tuple(x["turns"])]]
            x["reason"]="Автотест сравнил с известным названием вымышленного примера."
        (d/"reviewer/review.json").write_text(json.dumps(blind,ensure_ascii=False),encoding="utf-8")
        cli("score",*score_args)
        report=read(d/"score");paired=read(d/"paired")
        assert all(event["status"]!="error" and event["metrics"]["model_calls"]==1 for t in paired["tasks"] for event in t["agent"])
        assert all(any(x["method"]=="tools/call" for x in event["trace"]) for t in paired["tasks"] for event in t["agent"])
        assert all(report["metrics"][arm]["tasks"]==3 for arm in ["baseline","course_bm25","agent"])
        assert report["metrics"]["course_bm25"]["solved"]==3
        safe={"scope":"Техническая проверка закрытого процесса на вымысле с программными тестовыми оценками. Это не оценка качества на рабочем каталоге.",
              "synthetic_coverage":{"original":4,"included":3,"missing_year":1},
              "checks":["anonymous access denied","cross-split leakage rejected","blank judgments rejected",
                        "catalog and gold hashes verified","native-dev human/LLM scores separated","real local model and MCP for every agent turn","official ranker loaded"],
              "paired_agent_turns":sum(len(t["agent"]) for t in paired["tasks"]),
              "mcp_search_tool_calls":sum(x.get("name")=="search_catalog" and x["method"]=="tools/call" for t in paired["tasks"] for e in t["agent"] for x in e["trace"]),
              "model":paired["service"]["serverModel"],"sample_size":len(tasks),
              "metrics":report["metrics"],"paired":report["agent_vs_course"],"course_tool_sha256":report["tool_sha256"]}
        dump(a.report,safe)
        print(json.dumps(safe,ensure_ascii=False))


if __name__=="__main__": main()
