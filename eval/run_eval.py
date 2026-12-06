"""Measure how much catalog metadata is worth to a text-to-SQL model.

Twelve business questions are asked twice against the same warehouse:

  bare       table and column names with their types, and nothing else
  governed   the same tables, plus the column comments and table descriptions
             dbt wrote into the DuckDB catalog

Nothing else differs — same model, same questions, same ground truth. The
ground truth is SQL written before the model was asked, so the score cannot
drift to meet the result.

Needs ANTHROPIC_API_KEY (or an `ant auth login` profile). Without credentials
the script still validates every ground-truth query and says so, which is what
CI does on a fork.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys

import duckdb
import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "warehouse.duckdb")
QUESTIONS = os.path.join(ROOT, "eval", "questions.yml")
MODEL = "claude-opus-5-5"

TABLES = ["fct_flight", "agg_carrier_month", "agg_route_month",
          "agg_delay_cause_month", "agg_hour_of_day", "agg_clt_vs_us"]

INSTRUCTION = (
    "You write DuckDB SQL. Answer the question with a single SELECT statement "
    "against the schema above. Return only the SQL, with no prose and no code "
    "fence. Do not invent columns."
)


# ── schema rendering ──────────────────────────────────────────────────────────

def schema_text(con, with_docs: bool) -> str:
    """The only thing that differs between the two conditions."""
    out = []
    for t in TABLES:
        cols = con.execute("""
            select column_name, data_type, comment
            from duckdb_columns()
            where schema_name = 'marts' and table_name = ?
            order by column_index
        """, [t]).fetchall()
        if with_docs:
            desc = con.execute("""
                select comment from duckdb_tables()
                where schema_name = 'marts' and table_name = ?
            """, [t]).fetchone()
            if desc and desc[0]:
                out.append(f"-- {' '.join(desc[0].split())}")
        out.append(f"CREATE TABLE marts.{t} (")
        lines = []
        for name, typ, comment in cols:
            line = f"  {name} {typ}"
            if with_docs and comment:
                line += f"  -- {' '.join(comment.split())}"
            lines.append(line)
        out.append(",\n".join(lines) if not with_docs else "\n".join(
            l + ("," if i < len(lines) - 1 else "") for i, l in enumerate(lines)))
        out.append(");\n")
    return "\n".join(out)


# ── result comparison ─────────────────────────────────────────────────────────

def norm(rows, ordered: bool):
    """Normalise a result set so two correct answers compare equal.

    Floats are rounded to two decimals, dates become ISO strings, and values
    within a row are sorted so a different column order is not counted wrong.
    Row order is preserved only when the question asked for a ranking.
    """
    def cell(v):
        if isinstance(v, float):
            return round(v, 2)
        if isinstance(v, (dt.date, dt.datetime)):
            return str(v)[:10]
        if isinstance(v, bool):
            return v
        if v is None:
            return None
        return v
    out = [tuple(sorted((str(cell(v)) for v in r))) for r in rows]
    return out if ordered else sorted(out)


def grade(truth, got, ordered: bool) -> str:
    t, g = norm(truth, ordered), norm(got, ordered)
    if t == g:
        return "correct"
    # The right numbers, carried in a result of a different shape: extra columns,
    # extra rows, or a ranking returned unranked. Worth separating from plain wrong.
    flat_t = {v for row in t for v in row}
    flat_g = {v for row in g for v in row}
    if flat_t and flat_t <= flat_g:
        return "partial"
    return "wrong"


def clean_sql(text: str) -> str:
    text = re.sub(r"^\s*```(?:sql)?\s*|\s*```\s*$", "", text.strip(), flags=re.I)
    return text.strip().rstrip(";")


# ── model ─────────────────────────────────────────────────────────────────────

def ask(client, schema: str, question: str) -> str:
    resp = client.beta.messages.create(
        model=MODEL,
        max_tokens=4000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "low"},
        system=[{
            "type": "text",
            "text": f"{schema}\n{INSTRUCTION}",
            # The schema is identical across all twelve questions in a condition,
            # so it is cached rather than re-sent and re-billed each time.
            "cache_control": {"type": "ephemeral"},
        }],
        messages=[{"role": "user", "content": question}],
    )
    if resp.stop_reason == "refusal":
        raise RuntimeError("model declined the request")
    return "".join(b.text for b in resp.content if b.type == "text")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--conditions", default="bare,governed")
    ap.add_argument("--dry-run", action="store_true",
                    help="validate the ground truth only, call no model")
    args = ap.parse_args()

    questions = yaml.safe_load(open(QUESTIONS, encoding="utf-8"))["questions"]
    con = duckdb.connect(DB, read_only=True)

    truths = {}
    for q in questions:
        truths[q["id"]] = con.execute(q["sql"]).fetchall()
    print(f"ground truth: {len(truths)}/{len(questions)} queries ran")

    have_key = bool(os.environ.get("ANTHROPIC_API_KEY") or
                    os.environ.get("ANTHROPIC_AUTH_TOKEN"))
    if args.dry_run or not have_key:
        print("no model run: " + ("--dry-run" if args.dry_run else "no API credentials"))
        return 0

    import anthropic
    client = anthropic.Anthropic()

    results, summary = [], {}
    for cond in args.conditions.split(","):
        schema = schema_text(con, with_docs=(cond == "governed"))
        tally = {"correct": 0, "partial": 0, "wrong": 0, "error": 0}
        print(f"\n── {cond} ({len(schema):,} chars of schema) ──")
        for q in questions:
            row = {"id": q["id"], "question": q["question"], "condition": cond}
            try:
                sql = clean_sql(ask(client, schema, q["question"]))
                row["sql"] = sql
                got = con.execute(sql).fetchall()
                row["verdict"] = grade(truths[q["id"]], got, q.get("ordered", False))
            except Exception as exc:
                row["verdict"] = "error"
                row["error"] = str(exc)[:300]
            tally[row["verdict"]] += 1
            results.append(row)
            print(f"  {q['id']}  {row['verdict']}")
        summary[cond] = tally
        print(f"  => {tally}")

    payload = {
        "ran_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "model": MODEL,
        "questions": len(questions),
        "summary": summary,
        "results": results,
    }
    out = os.path.join(ROOT, "docs", "data", "eval.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    json.dump(payload, open(out, "w", encoding="utf-8"), indent=1, default=str)
    print(f"\nwrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
