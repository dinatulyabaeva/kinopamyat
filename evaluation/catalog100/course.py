"""Replay the released project BM25 queries through the course's own ranker."""
import argparse
import gzip
import json
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "coursekit"))
from replay_public_40 import convert, keep_card, load_ranker


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def replay(course, cases, records, cards, watch_cards):
    catalog = {c["id"]: c for c in cards}
    indexes = {}
    for scope, source in [("catalog", cards), ("watch", watch_cards)]:
        mapped = [convert(c) for c in source]
        if set(course.validate_catalog(mapped)) != {c["id"] for c in source}:
            raise ValueError(f"Course tool rejected the {scope} catalogue")
        enrichments = [{"card_id": c["id"], "phrases": c.get("keywords", [])} for c in source]
        indexes[scope] = course.LexicalIndex(mapped, enrichments=enrichments)
    by_id = {r["id"]: r for r in records if r["mode"] == "bm25"}
    if set(by_id) != {c["id"] for c in cases}:
        raise ValueError("The matched project BM25 run is incomplete")
    for case in cases:
        turns = []
        for original in by_id[case["id"]]["turns"]:
            args = original["search"]
            if not args:
                raise ValueError(f"Missing project search in {case['id']}")
            scope = "watch" if args.get("scope") == "watch" else "catalog"
            f = args["filters"]
            excluded = set(args.get("excludeIds", []))
            start = time.perf_counter_ns()
            ranked = indexes[scope].search(args["query"], k=len(catalog), kind=f.get("kind"),
                                            year_min=f.get("yearMin"), year_max=f.get("yearMax"))
            ids = []
            for item in ranked:
                cid = item["card_id"]
                if cid not in excluded and keep_card(catalog[cid], f):
                    ids.append(cid)
                    if len(ids) == 3:
                        break
            ms = (time.perf_counter_ns() - start) / 1e6
            turns.append({**{k: original[k] for k in ("role", "message", "utterance")},
                          "status": "results" if ids else "empty", "ids": ids, "question": None,
                          "filters": f, "search": args, "tools": [], "ms": round(ms, 3),
                          "calls": 0, "input_tokens": 0, "output_tokens": 0, "model": None})
        yield {"id": case["id"], "mode": "course", "turns": turns}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--records", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    cards, wiki, watch = (read_json(ROOT / "data" / f)
                           for f in ["catalog.json", "wikidata-catalog.json", "watch-catalog.json"])
    unified = list({c["id"]: c for c in [*cards, *wiki, *watch]}.values())
    cases = read_json(ROOT / "evaluation/catalog100/cases.json")
    with gzip.open(args.records, "rt", encoding="utf-8") as f:
        records = [json.loads(line) for line in f]
    with TemporaryDirectory() as tmp:
        module = load_ranker(args.archive, Path(tmp))
        rows = list(replay(module, cases, records, unified, watch))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    data = "".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in rows)
    args.out.write_bytes(gzip.compress(data.encode(), mtime=0))


if __name__ == "__main__":
    main()
