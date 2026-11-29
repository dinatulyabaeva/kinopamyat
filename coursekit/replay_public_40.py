"""Compare a separately supplied, authorized course tool against the public synthetic benchmark.

This independent script contains no course source code or data. It reads one allowlisted
ZIP member and invokes the public API of the actual tool. Run outside the published project.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


MEMBER = "Поисковый_ассистент/tools/catalog_tools.py"
EXPECTED_TOOL = "1bd1fa6f7e1585328f0f08242bdb0c64a5b59f3d37921ec0bddc27942c4a6bb6"
EXPECTED_PUBLIC = {
    "data/catalog.json": "79ea9600062f9681ca2e6d8f7bf17c19e4ebc9473cdfc75bfbcdfca0a7bb16a3",
    "evaluation/cases.json": "e24e2aa121922a6d36efee38f03c3db623927203a04f7f5359054f6c4e2cefa9",
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_inputs(project):
    for name, expected in EXPECTED_PUBLIC.items():
        if digest((project / name).read_bytes()) != expected:
            raise ValueError("Unexpected public fixture revision: " + name)
    cards = json.loads((project / "data/catalog.json").read_text())
    cases = json.loads((project / "evaluation/cases.json").read_text())
    run_dir = project / "evaluation/results/llm"
    archive = run_dir / "responses.jsonl.gz"
    with gzip.open(archive, "rt", encoding="utf8") as f:
        transcripts = [json.loads(line) for line in f]
    baseline = {t["id"]: t for t in transcripts if t["mode"] == "baseline"}
    if len(cards) != 48 or len(cases) != len(baseline) or len(cases) != 40:
        raise ValueError("Unexpected benchmark dimensions")
    for c in cases:
        history = []
        for utterance, event in zip(c["turns"], baseline[c["id"]]["events"], strict=True):
            history.append(utterance)
            if event["role"] != "user" or event["input"] != " ".join(history):
                raise ValueError("Cannot establish the released baseline query: " + c["id"])
    return cards, cases, baseline, digest(archive.read_bytes())


def load_ranker(archive_path, temporary):
    with ZipFile(archive_path) as archive:
        # Only this explicit path is accessed; no enumeration, extraction of data, examples or gold.
        data = archive.read(MEMBER)
    if digest(data) != EXPECTED_TOOL:
        raise ValueError("Course tool revision differs; review the contract before repeating this audit")
    file = temporary / "course_catalog_tools.py"
    file.write_bytes(data)
    file.chmod(0o600)
    module_spec = importlib.util.spec_from_file_location("course_ranker_audit", file)
    course = importlib.util.module_from_spec(module_spec)
    module_spec.loader.exec_module(course)
    return course


def convert(card):
    return {
        "card_id": card["id"], "title": card["title"], "description": card["description"],
        "original_title": "", "aliases": [], "year": card["year"],
        "is_series": card["kind"] == "series", "genres": card["genres"],
    }


def canonical_genre(value):
    return value.lower().replace("ё", "е")


def keep_card(card, filters):
    if filters.get("kind") and card["kind"] != filters["kind"]:
        return False
    if filters.get("yearMin") is not None and card["year"] < filters["yearMin"]:
        return False
    if filters.get("yearMax") is not None and card["year"] > filters["yearMax"]:
        return False
    genres = {canonical_genre(g) for g in card["genres"]}
    include = {canonical_genre(g) for g in filters.get("genres", [])}
    exclude = {canonical_genre(g) for g in filters.get("excludeGenres", [])}
    return include <= genres and not (genres & exclude)


def solved(case, mode_status, selected, catalog):
    if case["expected"] == "empty":
        return mode_status == "empty" and not selected
    return bool(mode_status == "results" and any(
        row in case["relevant_ids"] and keep_card(catalog[row], case["mandatory"])
        for row in selected[:3]
    ))


def inputs_from_release(event):
    calls = [t for t in event["response"]["trace"] if t["method"] == "tools/call" and t["name"] == "search_catalog"]
    if len(calls) != 1 or calls[0]["params"]["arguments"]["limit"] != 10:
        raise ValueError("Unexpected released MCP search contract")
    return calls[0]["params"]["arguments"], calls[0]["result"]["structuredContent"]["candidates"]


def replay(course, cards, cases, baseline, *, include_keywords):
    catalog = {c["id"]: c for c in cards}
    mapped = [convert(c) for c in cards]
    if set(course.validate_catalog(mapped)) != set(catalog):
        raise ValueError("Official validator did not accept the full catalogue")
    enrichment = [{"card_id": c["id"], "phrases": c["keywords"]} for c in cards] if include_keywords else None
    ranker = course.LexicalIndex(mapped, enrichments=enrichment)
    rows = []
    for case in cases:
        original = baseline[case["id"]]
        turns = []
        for event in original["events"]:
            args, old_candidates = inputs_from_release(event)
            filters = args["filters"]
            # Ask for all 48 BEFORE applying genres; filtering only the first ten would
            # unfairly drop lower-ranked relevant cards. Relative official ranking is preserved.
            ranked = ranker.search(args["query"], k=len(cards), kind=filters.get("kind"),
                                   year_min=filters.get("yearMin"), year_max=filters.get("yearMax"))
            ids = [r["card_id"] for r in ranked if keep_card(catalog[r["card_id"]], filters)][:10]
            if len(ids) != len(set(ids)):
                raise ValueError("Non-unique official search results")
            status = "results" if ids else "empty"
            old_ids = [r["id"] for r in old_candidates]
            if [c["id"] for c in event["response"]["cards"]] != old_ids[:3]:
                raise ValueError("Released display differs from the recorded candidates")
            turns.append({"typed": event["input"], "search_query": args["query"], "parsed_filters": filters,
                          "project_top3": old_ids[:3], "course_top3": ids[:3],
                          "course_top10": ids, "course_status": status})
        last = turns[-1]
        course_ok = solved(case, last["course_status"], last["course_top3"], catalog)
        baseline_ok = solved(case, original["events"][-1]["response"]["status"], last["project_top3"], catalog)
        if original["scores"]["success"] != baseline_ok:
            raise ValueError("Released metric could not be reproduced for " + case["id"])
        rows.append({"id": case["id"], "family": case["family"], "expected": case["expected"],
                     "goal_ids": case["relevant_ids"], "project_solved": baseline_ok, "course_solved": course_ok,
                     "first_course_solved": solved(case, turns[0]["course_status"], turns[0]["course_top3"], catalog)
                     if len(case["turns"]) == 1 else None, "turns": turns})
    return rows


def metrics(rows):
    first = [r for r in rows if r["first_course_solved"] is not None]
    found = [r for r in rows if r["expected"] == "cards"]
    absent = [r for r in rows if r["expected"] == "empty"]
    groups = {}
    for family, count in Counter(r["family"] for r in rows).items():
        group = [r for r in rows if r["family"] == family]
        groups[family] = {"tasks": count, "solved": sum(r["course_solved"] for r in group)}
    return {
        "tasks": len(rows), "typed_inputs": sum(len(r["turns"]) for r in rows),
        "solved": sum(r["course_solved"] for r in rows), "first_scored": len(first),
        "first_solved": sum(r["first_course_solved"] for r in first),
        "released_project_solved": sum(r["project_solved"] for r in rows),
        "found_target_top3": sum(r["course_solved"] for r in found), "target_tasks": len(found),
        "found_target_top10": sum(bool(set(r["goal_ids"]) & set(r["turns"][-1]["course_top10"])) for r in found),
        "expected_empty_tasks": len(absent), "correct_empty": sum(r["course_solved"] for r in absent),
        "gained_vs_project": [r["id"] for r in rows if r["course_solved"] and not r["project_solved"]],
        "lost_vs_project": [r["id"] for r in rows if r["project_solved"] and not r["course_solved"]],
        "same_final_top3_in_order": sum(r["turns"][-1]["project_top3"] == r["turns"][-1]["course_top3"] for r in rows),
        "questions": 0, "llm_calls": 0, "by_family": groups,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--course-zip", type=Path, required=True)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    options = parser.parse_args()
    os.umask(0o077)
    sys.dont_write_bytecode = True
    cards, cases, baseline, release_hash = read_inputs(options.project)
    with TemporaryDirectory(prefix="course-ranker-audit-") as tmp:
        course = load_ranker(options.course_zip, Path(tmp))
        equal_fields = replay(course, cards, cases, baseline, include_keywords=True)
        plain_fields = replay(course, cards, cases, baseline, include_keywords=False)
    result = {
        "scope": "Local compatibility audit on independently authored public synthetic data; not a real-catalog evaluation",
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "python": sys.version.split()[0],
        "provenance": {"course_member": MEMBER, "course_tool_sha256": EXPECTED_TOOL,
                       "released_fixtures_sha256": EXPECTED_PUBLIC, "released_responses_gzip_sha256": release_hash},
        "method": [
            "Replay the 46 released no-chat baseline calls for the 40 frozen tasks. Six user updates use the concatenation of all supplied replies, exactly as in the release.",
            "Feed the official unchanged LexicalIndex the recorded parser query, kind and year bounds. All items are synthetic. Convert project id and kind to card_id and is_series; no invented alternative titles.",
            "Search across the full rank list (k=48), retain original order, apply the released positive and negative genre constraints, then truncate to ten for candidates and three for display.",
            "Primary maps the same synthetic thematic keywords to official optional enrichment phrases. Sensitivity arm turns enrichment off. Neither arm alters tokenizer, weighting, scoring, tie-breaking or query normalization inside the course ranker.",
            "The shared application query parser, explicit filters and user-turn policy are held fixed. Measures the substituted ranker with this integration, not raw unfiltered natural-language CLI retrieval, complete released agent, or a teacher-supplied ground truth.",
            "Four no-match tasks require an explicit empty final search. No app/LLM/transport latency or hosting cost is claimed from this isolated Python replay.",
        ],
        "course_with_same_keywords": metrics(equal_fields), "course_without_extra_keywords": metrics(plain_fields),
        "details_same_keywords": equal_fields, "details_no_extra_keywords": plain_fields,
    }
    options.out.parent.mkdir(parents=True, exist_ok=True)
    options.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    print(json.dumps({k: result[k] for k in ["course_with_same_keywords","course_without_extra_keywords"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
