"""Render the published catalogue benchmark from its scored, recorded runs."""
import gzip
import json
from html import escape
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import PercentFormatter

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = HERE / "results"
NAMES = {
    "bm25": "BM25 проекта", "course": "BM25 из архива курса", "rules": "Агент по правилам",
    "qwen": "Агент с Qwen", "alice": "Агент с Алисой",
    "bm25_matched": "BM25 с репликами Qwen", "bm25_matched_alice": "BM25 с репликами Алисы",
}
FAMILIES = {
    "title": "Известное название", "title_with_filters": "Название с годом или форматом",
    "plot": "Узнаваемый сюжет", "partial_clue": "Неполное описание сюжета",
    "ambiguous": "Подсказка подходит нескольким названиям",
    "fixed_dialogue": "Пользователь добавляет деталь второй репликой",
    "compound_filters": "Несколько ограничений одновременно",
}
GROUPS = {"easy": "Простые", "hard": "Сложные"}


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def dec(value, digits=1):
    if value is None:
        return "—"
    return f"{value:.{digits}f}".replace(".", ",")


def pvalue(value):
    return "1" if value == 1 else f"{value:.3g}".replace(".", ",")


def table(header, rows):
    return "\n".join("| " + " | ".join(map(str, row)) + " |" for row in [header, ["---"] * len(header), *rows])


def load_data():
    cases = {r["id"]: r for r in read(HERE / "cases.json")}
    cards = {r["id"]: r for file in ("catalog", "wikidata-catalog", "watch-catalog")
             for r in read(ROOT / "data" / f"{file}.json")}
    summary = read(OUT / "summary.json")
    stats = summary["by_difficulty"]
    modes = [m for m in NAMES if m in stats["all"]]
    if set(modes) != set(stats["all"]):
        raise ValueError(f"Unknown benchmark modes in {list(stats['all'])}")
    with gzip.open(OUT / "records.jsonl.gz", "rt", encoding="utf-8") as file:
        raw = [json.loads(line) for line in file]
    records = {(r["mode"], r["id"]): r["turns"] for r in raw}
    if len(records) != len(raw) or set(records) != {(m, c) for m in modes for c in cases}:
        raise ValueError("The releases of the summary and the records differ")
    for mode in modes:
        for group in GROUPS:
            ids = [cid for cid, c in cases.items() if c["difficulty"] == group]
            totals = stats[group][mode]
            if (len(ids) != totals["tasks"]
                    or sum(len(records[mode, cid]) for cid in ids) != totals["total_turns"]
                    or sum(t["status"] == "clarify" for cid in ids for t in records[mode, cid]) != totals["questions"]):
                raise ValueError(f"Inconsistent summary for {mode}/{group}")
    return summary, stats, cases, cards, records, modes


def chart(stats, modes):
    display = [m for m in modes if not m.startswith("bm25_matched")]
    cols = {"easy": "#2d6e5f", "hard": "#b14e23"}
    with plt.rc_context({"svg.hashsalt": "kinopamyat-catalogue", "svg.fonttype": "none",
                         "font.family": "DejaVu Sans", "font.size": 10}):
        fig, ax = plt.subplots(figsize=(8, .83 * len(display) + 1.45), layout="constrained")
        for group, delta in [("easy", -.13), ("hard", .13)]:
            for i, mode in enumerate(display):
                s = stats[group][mode]
                y = i + delta
                p = s["success_rate"] * 100
                lo, hi = (v * 100 for v in s["success_wilson95"])
                ax.errorbar(p, y, xerr=[[max(0, p-lo)], [max(0, hi-p)]], fmt="o" if group=="easy" else "s",
                            color=cols[group], capsize=3, markersize=6,
                            label=f"{GROUPS[group]} (n = {s['tasks']})" if not i else "_nolegend_")
                ax.text(hi + 1.4, y, f"{p:.0f}%", va="center", color=cols[group], fontsize=9)
        ax.set(yticks=range(len(display)), yticklabels=[NAMES[m] for m in display],
               xlim=(0, 112), ylim=(len(display) - .5, -.5),
               xticks=range(0, 101, 20), xlabel="Доля решённых задач")
        ax.xaxis.set_major_formatter(PercentFormatter(100))
        ax.grid(axis="x", alpha=.18)
        ax.tick_params(length=0, pad=6)
        for side in ax.spines.values():
            side.set_visible(False)
        fig.suptitle("Поиск по 1 078 карточкам", x=.01, ha="left", fontsize=15, fontweight="bold")
        ax.set_title("Точки — результат, отрезки — 95% интервалы Уилсона", loc="left", fontsize=10)
        ax.legend(loc="upper left", bbox_to_anchor=(0, -.18), frameon=False, ncol=2)
        fig.savefig(OUT / "success.svg", metadata={"Date": None, "Title": "Доля решённых задач по сложности"})
        plt.close(fig)


def update(path, content, marker="catalog100-results"):
    start, end = f"<!-- {marker} -->", f"<!-- /{marker} -->"
    text = path.read_text(encoding="utf-8")
    if text.count(start) != 1 or text.count(end) > 1:
        raise ValueError(f"Missing or duplicate insertion marker in {path}")
    before, _, after = text.partition(start)
    tail = after.partition(end)[2] if end in after else after
    path.write_text(f"{before}{start}\n{content}\n{end}{tail}", encoding="utf-8")


def compare(summary, group, baseline, mode):
    pairs = summary["paired"][group]
    direct = pairs.get(f"{baseline}_vs_{mode}")
    if direct is not None:
        return direct
    reverse = pairs[f"{mode}_vs_{baseline}"]
    return {**reverse, "gained": reverse["lost"], "lost": reverse["gained"],
            "difference_pp": -reverse["difference_pp"]}


def describe_turn(catalog, ids):
    return ", ".join(f"«{catalog[i]['title']}» (`{i}`)" for i in ids) or "пустая выдача"


def pair_table(summary, modes):
    rows = []
    comparisons = [("bm25", m) for m in ("course", "rules", "qwen", "alice") if m in modes]
    comparisons.extend((base, m) for base, m in [("bm25_matched", "qwen"), ("bm25_matched_alice", "alice")]
                       if base in modes and m in modes)
    for group in GROUPS:
        for base, mode in comparisons:
            p = compare(summary, group, base, mode)
            rows.append([GROUPS[group], NAMES[mode], NAMES[base], len(p["gained"]), len(p["lost"]),
                         p["both_solved"], p["neither_solved"], dec(p["difference_pp"], 0),
                         pvalue(p["mcnemar_exact_two_sided_p"])])
    return table(["Группа", "Метод", "С чем сравнили", "Выиграл", "Проиграл", "Оба решили",
                  "Оба пропустили", "Δ, п. п.", "p"], rows)


def example_section(cases, cards, records, stats):
    paragraphs = []
    for cid in ("H17", "H21"):
        turns = records["rules", cid]
        q = next(e for e in stats["hard"]["rules"]["clarification"]["examples"] if e["id"] == cid)
        matched = records["bm25_matched", cid][-1]
        target = cases[cid]["relevant_ids"][0]
        paragraphs.append(f"**{cid}.** «{turns[0]['utterance']}» До вопроса правила показали "
                          f"{describe_turn(cards, turns[0]['ids'])}. После вопроса «{q['question']}» и ответа "
                          f"«{q['reply']}» карточка «{cards[target]['title']}» переместилась с места "
                          f"{q['before_rank']} на {q['after_rank']}. BM25 при тех же сведениях поставил её "
                          f"на место {matched['ids'].index(target)+1}.")
    for cid in ("H18", "H14"):
        target = cases[cid]["relevant_ids"][0]
        turns = records["bm25", cid]
        reasons = []
        for m in ("rules", "qwen", "alice"):
            if (m, cid) not in records:
                continue
            t = records[m, cid][-1]
            pos = t["ids"].index(target)+1 if target in t["ids"] else None
            outcome = f"цель на месте {pos}" if pos else ("пустая выдача" if t["status"]=="empty" else
                                                            f"цели нет в топ-3, статус `{t['status']}`")
            reasons.append(f"{NAMES[m]} — {outcome}")
        paragraphs.append(f"**{cid}.** «{cases[cid]['turns'][0]}» Цель — «{cards[target]['title']}» "
                          f"(`{target}`). BM25 вернул {describe_turn(cards, turns[0]['ids'])}. "
                          + ". ".join(reasons) + ".")
    if ("alice", "H06") in records:
        turns = records["alice", "H06"]
        questions = [t for t in turns if t["status"] == "clarify"]
        if questions and len(turns) > 1:
            target = cases["H06"]["relevant_ids"][0]
            paragraphs.append(f"**H06.** «{turns[0]['utterance']}» Алиса предложила уточнить жанр, "
                              f"агент задал вопрос «{questions[0]['question']}». Пользователь ответил "
                              f"«{turns[1]['utterance']}». В обоих ответах «{cards[target]['title']}» "
                              f"(`{target}`) стоит на первом месте. Этот вопрос добавил ход без изменения выдачи.")
    cid = "H33"
    target = cases[cid]["relevant_ids"][0]
    card = cards[target]
    base = records["bm25", cid][-1]
    rules = records["rules", cid][-1]
    if target in rules["candidate_ids"] and target in base["ids"] and not rules["ids"]:
        paragraphs.append(f"**{cid}.** Пользователь уточнил год версии «Доктора Кто». "
                          f"Инструмент поиска вернул одну подходящую карточку `{target}`. "
                          f"В ней поле года равно {card['year']}, а описание гласит «{card['description']}». "
                          "Эталон и фильтр используют структурированный год. BM25 показал карточку, "
                          "правила отсеяли её после получения кандидатов. По журналу нельзя установить, "
                          "что причиной отсева было именно расхождение в годах.")
    return "\n\n".join(paragraphs)


def render():
    summary, stats, cases, cards, records, modes = load_data()
    chart(stats, modes)
    main = [m for m in modes if not m.startswith("bm25_matched")]
    agent_modes = [m for m in ("rules", "qwen", "alice") if m in modes]
    groups = [(g, m, stats[g][m]) for g in GROUPS for m in modes]
    ne, nh = (stats[g]["bm25"]["tasks"] for g in GROUPS)
    bm = stats["hard"]["bm25"]
    missed = nh - bm["solved"]
    rules = stats["hard"]["rules"]
    pair = compare(summary, "hard", "bm25", "rules")
    rescue = (f"Из {missed} сложных задач, в которых BM25 пропустил цель, правила решили "
              f"{len(pair['gained'])}. Ещё в {len(pair['lost'])} случаях BM25 нашёл цель, а правила её пропустили.")
    hard_cases = [cid for cid, c in cases.items() if c["difficulty"] == "hard"]
    missed_ids = [cid for cid in hard_cases if not set(cases[cid]["relevant_ids"]) &
                  set(records["bm25", cid][-1]["ids"])]
    if len(missed_ids) != missed:
        raise ValueError("Check filters and outcome statuses when naming BM25 misses")
    missed_details = ", ".join(f"`{cid}`" for cid in missed_ids)
    first_comparison = (f"На одной первой реплике BM25 решил {bm['first_turn_success']}/{nh} сложных задач. "
                        f"После всех предусмотренных реплик — {bm['solved']}/{nh}. У правил результат изменился "
                        f"с {rules['first_turn_success']}/{nh} до {rules['solved']}/{nh}. В эту разницу входят и ответы "
                        "на вопросы системы, и реплики, которые пользователь добавлял сам.")
    e = stats["hard"]["rules"]["clarification"]["examples"]
    ranks = {k: next(p for p in e if p["id"] == k) for k in ("H17", "H21")}
    examples = (f"После ответа «Это был фильм» агент по правилам поднял «Секреты Лос-Анджелеса» "
                f"с {ranks['H17']['before_rank']}-го на {ranks['H17']['after_rank']}-е место (H17), "
                f"а «Привет, друзья!» — с {ranks['H21']['before_rank']}-го на "
                f"{ranks['H21']['after_rank']}-е (H21). Обе карточки уже входили в первую тройку.")
    alice_fallbacks = sum(bool(t.get("fallback")) for (mode, cid), turns in records.items()
                          for t in turns if mode == "alice")
    service_note = (f" В {alice_fallbacks} из {stats['all']['alice']['total_turns']} ходов с Алисой "
                    "сервис использовал резервный план по правилам.") if "alice" in modes else ""
    tiny_rows = [[NAMES[m], f"{stats['easy'][m]['solved']}/{ne}", f"{stats['hard'][m]['solved']}/{nh}"]
                 for m in main]
    tiny_header = ["Метод", "Простые", "Сложные"]
    blurb = (f"В эксперименте 9 декабря 2026 года {ne} простых и {nh} сложных сценариев проверили на "
             f"{len(cards):,} карточках. Задача решена, если искомое произведение попало в первые три "
             "результата и удовлетворяет обязательным условиям.").replace("1,078", "1 078")
    update(ROOT/"README.md", blurb + "\n\n" + table(tiny_header, tiny_rows) + "\n\n" + rescue + " " + examples + service_note +
           " [Набор запросов, сравнение при одинаковых репликах и разбор ошибок](evaluation/catalog100/README.md)")
    if "alice" in modes:
        a = stats["all"]["alice"]
        prices = read(OUT / "manifest.json").get("prices", {})
        cost = a["model_cost_rub"]
        avg = cost / a["tasks"] if cost is not None else None
        new_cost = (f"В эксперименте 9 декабря 2026 года Алиса обработала {a['tasks']} сценариев за "
                    f"{a['model_calls']} вызовов. По полю `usage` зарегистрировано "
                    f"{a['input_tokens']} входных и {a['output_tokens']} выходных токенов. "
                    f"Для расчёта использованы {dec(prices.get('input_per_million'), 0)} ₽ за миллион входных "
                    f"и {dec(prices.get('output_per_million'), 0)} ₽ за миллион выходных токенов. "
                    f"Сумма за серию — {dec(cost, 4)} ₽, в среднем за законченный сценарий — "
                    f"{dec(avg, 4)} ₽, за решённую задачу — {dec(a['model_cost_per_solved_rub'], 4)} ₽. "
                    "Расчёт получен из зарегистрированных токенов и опубликованного тарифа. "
                    "[Токены и стоимость по группам](evaluation/catalog100/README.md#время-и-стоимость) · "
                    "[Тарификация AI Studio](https://aistudio.yandex.ru/ru/docs/ai-studio/pricing)")
        readme = ROOT / "README.md"
        text = readme.read_text(encoding="utf-8")
        before, separator, after = text.partition("## Стоимость\n\n")
        if not separator:
            raise ValueError("The README cost section is missing")
        _, sep, rest = after.partition("\n\n")
        readme.write_text(before + separator + new_cost + sep + rest, encoding="utf-8")
        update(ROOT / "site/defense.html",
               f'<div class="tile"><div class="metric">{dec(cost, 4)} ₽</div>'
               f'<h3>100 сценариев с Алисой</h3><p>{a["model_calls"]} вызовов, '
               f'{a["input_tokens"]} входных и {a["output_tokens"]} выходных токенов. '
               f'В среднем {dec(avg, 4)} ₽ за сценарий и {dec(a["model_cost_per_solved_rub"], 4)} ₽ '
               'за решённую задачу.</p></div>', "catalog100-cost")
    html_rows = "".join("<tr>" + "".join(f"<td>{escape(v)}</td>" for v in row) + "</tr>" for row in tiny_rows)
    update(ROOT/"site/defense.html", (
        '<div class="scroll"><table class="metrics"><thead><tr>'
        + "".join(f"<th>{v}</th>" for v in tiny_header) + "</tr></thead><tbody>" + html_rows +
        "</tbody></table></div>"
        f'<p>Из {missed} сложных задач, пропущенных BM25, правила решили {len(pair["gained"])}. '
        f'В H17 вопрос «Фильм или сериал?» поднял «Секреты Лос-Анджелеса» с {ranks["H17"]["before_rank"]}-го '
        f'на {ranks["H17"]["after_rank"]}-е место.</p>'
        '<p><a href="https://github.com/dinatulyabaeva/kinopamyat/tree/main/evaluation/catalog100">Протокол и ответы по каждой задаче</a></p>'))

    families = table(
        ["Сложность", "Тип", "Задач", *[NAMES[m] for m in main]],
        [[GROUPS[next(c["difficulty"] for c in cases.values() if c["family"] == f)],
          FAMILIES[f], scores["bm25"]["cases"], *[scores[m]["solved"] for m in main]]
         for f, scores in summary["by_family"].items()])
    ranks_table = table(["Группа", "Метод", "Решено", "95% ДИ, %", "На 1-м месте", "В тройке", "MRR@3",
                         "Решено с 1-й реплики"],
                        [[GROUPS[g], NAMES[m], f"{s['solved']}/{s['tasks']}",
                          "–".join(dec(x*100) for x in s["success_wilson95"]),
                          f"{s['hit1_count']}/{s['positive_cases']}", f"{s['hit3_count']}/{s['positive_cases']}",
                          dec(s["mrr3"], 3), f"{s['first_turn_success']}/{s['tasks']}"] for g, m, s in groups])
    filter_table = table(
        ["Группа", "Метод", "Проверено выдач", "Карточек с нарушением / проверено",
         "Все карточки соблюдают условия, %", "Задач с ошибкой сервиса"],
        [[GROUPS[g], NAMES[m], s["filter_checked_cases"], f"{s['filter_violations']}/{s['filter_checked_cards']}",
          dec(100 * s["filter_all_cards_ok_rate"]) if s["filter_all_cards_ok_rate"] is not None else "—",
          f"{s['error_cases']}/{s['tasks']}"] for g, m, s in groups])
    dialogue_rows = []
    for g, m, s in groups:
        if m not in agent_modes:
            continue
        d = s["clarification"]
        n_pairs = d["paired_replies"]
        dialogue_rows.append([
            GROUPS[g], NAMES[m], f"{s['asked_cases']}/{s['tasks']}", s["questions"],
            f"{d['turns_with_planner_suggestion']}/{s['total_turns']}" if m!="rules" else "—",
            f"{d['questions_matching_planner_field']}/{s['questions']}" if m!="rules" and s["questions"] else "—",
            n_pairs, f"{d['before_hit3']} → {d['after_hit3']}" if n_pairs else "—",
            f"{d['gains']} / {d['losses']}" if n_pairs else "—"])
    dialogue = table(["Группа", "Метод", "Задачи с вопросом", "Вопросов",
                      "Предложение модели / ходов", "Тот же вопрос / задано", "Пар",
                      "Цель в тройке до → после", "Появилась / исчезла"], dialogue_rows)
    timing = table(["Группа", "Метод", "Ходов", "Вопросов на задачу", "Ход p50 / p95, мс",
                    "Сценарий p50 / p95, мс", "Вызовов LLM", "Токены вход / выход", "Модель, ₽ за группу"],
                   [[GROUPS[g], NAMES[m], s["total_turns"], dec(s["questions_per_case"], 2),
                     f"{dec(s['turn_ms_p50'])} / {dec(s['turn_ms_p95'])}",
                     f"{dec(s['session_ms_p50'])} / {dec(s['session_ms_p95'])}", s["model_calls"],
                     f"{s['input_tokens']} / {s['output_tokens']}" if s["input_tokens"] is not None and
                     s["output_tokens"] is not None else "—", dec(s["model_cost_rub"], 4)] for g, m, s in groups])
    fallback_rows = []
    for g in GROUPS:
        for mode in ("qwen", "alice"):
            if mode not in modes:
                continue
            members = [cid for cid, c in cases.items() if c["difficulty"] == g]
            events = [(cid, t) for cid in members for t in records[mode, cid] if t.get("fallback")]
            fallback_ids = sorted({cid for cid, _ in events})
            fallback_rows.append([GROUPS[g], NAMES[mode], len(events), len(fallback_ids),
                                  ", ".join(f"`{cid}`" for cid in fallback_ids) or "—"])
    fallback_table = table(["Группа", "Метод", "Ходов с резервным планом", "Сценариев", "ID"], fallback_rows)
    manifest_links = " · ".join(f"[{label}](results/{name})" for name, label in [
        ("free-manifest.json", "Локальные прогоны"),
        ("alice-manifest.json", "Прогон Алисы"),
    ] if (OUT / name).exists())
    report = [f"# Поиск по каталогу из 1 078 произведений\n\n{blurb}",
              "![Доля решённых простых и сложных задач с 95% интервалами](results/success.svg)",
              rescue + " " + examples,
              "## Запросы и разметка",
              "В индексе 1 000 произведений Wikidata, 48 вымышленных произведений и 30 картин из каталога официального просмотра. "
              "Цель каждого сценария — опознать одно конкретное произведение. Для запросов записаны целевой ID, "
              "обязательные ограничения, известные пользователю детали и его ответ на уточнение. При двусмысленном "
              "названии до уточнения могут подходить несколько вариантов. Всем методам доступен весь поисковый каталог. "
              "Эталонные ID нужны только оценщику. [Разметка](cases.json) · [Фиксация файлов по SHA-256](fixture-sha256.json) · "
              "[Состав и происхождение каталога](../../data/README.md)",
              f"В выборке {len({i for c in cases.values() for i in c['relevant_ids']})} разных целей, из них {sum(1 for c in cases.values() if c['relevant_ids'][0].startswith('wd_'))} "
              "из Wikidata. Запросы подготовлены с AI-помощью по публичным карточкам и сверены с их полями. "
              "Независимая пользовательская разметка отсутствует. "
              "Соотношение типов задано для эксперимента. "
              "Доля сложных запросов в настоящем трафике неизвестна. Все цели есть в каталоге, поэтому этот набор "
              "не измеряет правильный отказ на отсутствующее произведение. Такой сценарий есть в отдельном эксперименте. "
              "[Проверка пустых ответов](../../docs/quality-v2.md)",
              "В таблице указано число решённых задач каждого типа.", families,
              "## Результаты",
              "**BM25 проекта** ранжирует карточки по тексту и учитывает извлечённые фильтры. При второй реплике "
              "поиск получает обе фразы целиком. **BM25 из архива курса** получает те же поисковые формулировки, "
              "жанры, формат и годы. Его индекс включает тематические слова карточек. **Агент по правилам** "
              "проверяет кандидатов и может запросить деталь. **Qwen** и **Alice AI Flash** участвуют в планировании "
              "поиска. Дальше работают общий поиск через MCP и проверка карточек. Две дополнительные строки BM25 "
              "повторяют дословно пользовательские реплики из диалога соответствующей модели, в том числе ответы на её вопросы.",
              "Успех оценивается по финальному ходу. Нужен статус выдачи и карточка цели с соблюдёнными обязательными "
              "условиями на позиции 1–3. Поэтому в этой положительной выборке число решённых задач совпадает с Hit@3. "
              "MRR@3 — среднее обратное место цели (1, ½, ⅓ или 0 при промахе). В последнем столбце тот же критерий "
              "применён к первому ответу. Реплика с вопросом ещё не завершает задачу, даже когда верная карточка видна "
              "среди вариантов уточнения. Для доли решённых задач приведён 95% интервал Уилсона.", ranks_table,
              first_comparison,
              "## Дали ли уточнения новые попадания",
              "В десяти сложных сценариях пользователь сам добавляет вторую реплику. Такой ход получают все режимы. "
              "Отдельно учитываются вопросы, которые поиск сам задал по ходу работы. На первый такой вопрос сценарий "
              "отправляет подготовленный ответ о формате или жанре, а при нехватке деталей — нейтральный ответ. "
              "Предложение модели проверяется на найденных кандидатах. Поэтому таблица различает предложенный вопрос, "
              "фактически заданный вопрос и совпадение их тем.", dialogue,
              "Для сравнения «до → после» взяты только фактически заданные вопросы с ответом и известной целью. "
              "Позиция до ответа измерена по карточкам, показанным вместе с вопросом, позиция после — по ближайшей "
              "следующей выдаче. Четыре сложные пары у правил и Qwen включают H17, H21, H36 и H37. Первые две улучшили "
              "место цели. В остальных место осталось прежним. Такая небольшая подгруппа не позволяет оценить пользу "
              "уточнений для всех посетителей.",
              "Например, в H13 («Маленький зверёк лишился жилья…») локальная Qwen предложила уточнить формат. "
              "Поиск выдал одну карточку, «Singularity» (`w20`), и вопрос пользователю не потребовался. "
              "В H17 агент, напротив, спросил о формате после того, как в выдаче оказались и фильм, и сериалы.",
              "## Парное сравнение", 
              "Каждая строка сопоставляет финальные ответы на одни и те же сценарии. Различие в доле решённых задач "
              "считается как «метод минус база». Двусторонний точный тест Мак-Немара использует только случаи, когда "
              "успех различался. Значения p приведены для отдельных сравнений без коррекции на множественность. "
              "Для вклада диалога наиболее показательны строки с BM25, получившим дословно те же реплики, что и агент.",
              pair_table(summary, modes), "## Что происходило в сложных запросах",
              f"Полный список промахов BM25 в сложной группе — {missed_details}. " + rescue,
              example_section(cases, cards, records, stats),
              "## Фильтры и ошибки", 
              "Проверяются все показанные в финале карточки в задачах с обязательным жанром, форматом или периодом. "
              "Пустая выдача не увеличивает знаменатель этой метрики, но считается промахом по основной задаче. "
              "В последнем столбце — задачи, где хотя бы один ход завершился технической ошибкой.", filter_table,
              "Вызов модели может вернуть ответ, который не проходит проверку плана. Тогда сервис "
              "сохраняет полученный usage и продолжает поиск с планом, построенным правилами. "
              "Такие ходы отмечены в сырых записях полем `fallback`. Они считаются частью результата "
              "сервиса с Алисой или Qwen. Метрика успеха в этих случаях относится ко всему приложению. "
              "Технические ошибки и применение резервного плана учитываются отдельно.", fallback_table,
              "## Время и стоимость",
              "Время хода — от передачи текста поиску до результата. Время сценария — сумма ходов без пауз пользователя, "
              "p50 — медиана, p95 — 95-й процентиль. У BM25 проекта, правил и локальной Qwen замер включает MCP на "
              "петлевом HTTP-интерфейсе. Qwen работала на CPU в q8 после отдельного прогрева. У архивного BM25 измерена "
              "только работа готового индекса и фильтра. Для Алисы планировщик обращается к Yandex AI Studio через "
              "удалённый HTTPS-шлюз. Среда эксперимента выполняет обычный поиск и вызывает MCP. "
              "Время включает сетевой запрос к планировщику, а запуск браузера и холодный старт основного сайта "
              "остаются за пределами замера. "
              "Абсолютную скорость между разными средами по этой таблице сравнивать нельзя. "
              "Столбец стоимости учитывает только вызовы модели. Локальный CPU и хостинг в эту сумму не входят.", timing]
    if "alice" in modes:
        a = stats["all"]["alice"]
        report.append(f"За {a['tasks']} задач режим Алисы выполнил {a['model_calls']} вызовов. "
                      f"По зарегистрированным токенам расчёт за серию — {dec(a['model_cost_rub'], 4)} ₽. "
                      f"На один сценарий — {dec(a['model_cost_rub']/a['tasks'], 4) if a['model_cost_rub'] is not None else '—'} ₽, "
                      f"на одну решённую задачу — {dec(a['model_cost_per_solved_rub'], 4)} ₽. "
                      "Это расчёт по тарифу эксперимента. Выписка платёжного аккаунта на этих данных не строилась.")
    report += ["## Воспроизведение",
               "[Ответы по каждому методу и ходу, JSONL gzip](results/records.jsonl.gz) · "
               "[Все значения и списки пар](results/summary.json) · [Среда и версии](results/manifest.json) · "
               "[Формулы](metrics.mjs)" + (" · " + manifest_links if manifest_links else ""),
               "Манифест сохраняет хэши кода на момент измерения. Поле \x60replay_patch\x60 описывает "
               "отдельное исправление вывода CLI после прогона, необходимое для полного сохранения большой сводки.",
               "Чтобы проверить расчёт на опубликованных ответах, достаточно Node.js 22+ и зависимостей проекта. "
               "Перестроение отчёта, SVG и таблиц в презентации требует Python 3 и Matplotlib.",
               "```sh\nnode evaluation/catalog100/run.mjs --replay evaluation/catalog100/results > /tmp/kinopamyat-summary.json\n"
               "diff -u evaluation/catalog100/results/summary.json /tmp/kinopamyat-summary.json\n"
               "python3 evaluation/catalog100/report.py\n```",
               "Новый прогон BM25, правил и локальной модели использует отдельный пустой каталог вывода. "
               "Нужны зависимости локальной модели и доступ к её весам. Для платной модели параметры доступа хранятся "
               "в окружении, а для ранжировщика курса требуется исходный архив. [Загрузка Qwen](../../docs/quality-v2.md) · "
               "[Настройки Алисы](../../docs/yandex.md) · [Ранжировщик курса](../../docs/coursekit.md)",
               "```sh\nnode evaluation/catalog100/run.mjs --modes bm25,rules,qwen --out .local/catalog100-new\n```",
               "Новый оплачиваемый прогон Алисы читает ключ `LLM_API_KEY` и каталог `LLM_PROJECT` из окружения. "
               "Предел 210 вызовов покрывает 110 заранее заданных реплик и до одного ответа на вопрос в каждом "
               "из 100 сценариев. `YANDEX_MAX_CALLS` ограничивает число вызовов. "
               "Цена задаётся в рублях за миллион токенов.",
               "```sh\nYANDEX_BILLING=usage YANDEX_MAX_CALLS=210 EVAL_INPUT_PER_M=100 EVAL_OUTPUT_PER_M=200 "
               "node evaluation/catalog100/run.mjs --modes alice --out .local/catalog100-alice-new\n```",
               "Для повторного расчёта архивным ранжировщиком `COURSE_ARCHIVE` указывает на локальный учебный архив. "
               "Скрипт загружает исходный код BM25 из архива, строит индекс из публичного каталога проекта и "
               "повторяет зафиксированные поисковые формулировки.",
               "```sh\npython3 evaluation/catalog100/course.py --archive \"$COURSE_ARCHIVE\" "
               "--records evaluation/catalog100/results/records.jsonl.gz --out /tmp/kinopamyat-course.jsonl.gz\n```"]
    (HERE/"README.md").write_text("\n\n".join(report) + "\n", encoding="utf-8")


if __name__ == "__main__":
    render()
