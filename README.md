# CLT Flight Delays — a governed analytics pipeline that runs itself

**[See the dashboard →](https://lmoraes9.github.io/clt-flight-delays/)**  ·
[lineage and model docs](https://lmoraes9.github.io/clt-flight-delays/lineage/) ·
[every scheduled run](https://github.com/lmoraes9/clt-flight-delays/actions)

Every domestic flight into and out of **Charlotte Douglas (CLT)**, taken from the US DOT
on-time performance feed, modelled in **DuckDB and dbt** with tests and lineage, and
republished as a static dashboard by a scheduled job. There is no manual step between the
government's zip file and the page.

It also ships a test of something I keep arguing about: **how much a documented catalog is worth to
an AI that writes SQL.** It has not been run against the current build yet. Twelve business questions are asked twice over the same warehouse —
once with bare column names, once with the column comments dbt wrote into the catalog — and
scored against SQL answers written before the model was asked.

---

## Why this project exists

Most data portfolios are a notebook and a screenshot. Nothing in them runs tomorrow.

This one is built the way a small production pipeline is built, because that is the part
that is hard to fake: a scheduled job that finds its own new data, a model layer with tests
that block a bad publish, metadata that lives in the catalog rather than in a README, and a
dashboard that is a side effect of the pipeline rather than a thing someone exports.

---

## How it works

```
  US DOT monthly zip  ──►  ingest.py  ──►  data/raw/*.parquet  ──►  dbt  ──►  warehouse.duckdb
   (~30 MB, 570k rows)      filter to CLT       committed            build       (not committed)
                            + US aggregate                           + test
                                                                       │
                      docs/  ◄── publish.py ◄──── marts ◄──────────────┤
                   (the page)      JSON                                │
                                                                       ▼
                                                            dbt docs ──► docs/lineage/
```

**Ingest.** `pipeline/ingest.py` downloads one month at a time. The source file holds every
domestic US flight, which is far more than this needs, so nothing is kept whole: one Parquet
of the rows that touched CLT (26 columns), and one national aggregate at airport × carrier ×
month so CLT can be read against a baseline without storing 570,000 rows a month to do it.
A month that is not published yet is served as a ~108 KB stub rather than a 404, so size is
the signal, not the status code.

**Model.** `dbt/` is two staging views and six marts. The warehouse is a DuckDB file rebuilt
from the committed Parquet, so `dbt build` on a fresh clone reproduces it exactly — no
credentials, no cloud account, no setup.

**Test.** 33 data tests run on every build: not-null and unique on the keys, accepted values on
every enum, range checks on the percentages, and a composite uniqueness test on each
aggregate's declared grain. If any of them fail the job stops and nothing is published.

**Publish.** `pipeline/publish.py` writes six small JSON files. The dashboard is static HTML
with hand-drawn SVG — no charting library, because the library would weigh more than the data.

---

## Governance, and why it is testable

Every column in `fct_flight` carries a description, and dbt is configured with
`persist_docs` so those descriptions are written into the DuckDB catalog as **real column
comments**. That distinction is the whole point: documentation that exists only in a
repository cannot help anything that queries the warehouse.

The conventions that decide a number are written down with them:

> A flight is **completed** when it was neither cancelled nor diverted. On-time rate is taken
> over completed flights. Cancellation rate is taken over all scheduled flights. A flight is
> **late** when it arrived 15 or more minutes after schedule — the DOT definition, not a
> choice made here.

Those three sentences are not decoration. Each one is a fork where two defensible readings
give different answers, and a reader who picks the other one is not wrong, just
uncoordinated. Writing them into the catalog is how the coordination happens.

### The benchmark

`eval/run_eval.py` asks the same twelve questions twice. Nothing differs between the two runs
except the schema in the prompt:

| | what the model sees |
|---|---|
| **bare** | table and column names with their types |
| **governed** | the same, plus the catalog's column comments and table descriptions |

The questions are in [`eval/questions.yml`](eval/questions.yml) with the correct answer
written as SQL *before* any model was asked — without that, evaluating text-to-SQL is
guesswork, because every plausible number looks right. Several questions are deliberately
answerable two ways and only the written convention picks the right one. For example:

- *"What is the cancellation rate?"* is the one measure whose denominator is all scheduled
  flights rather than completed ones. A model that carries the on-time convention across
  gets a defensible, wrong answer.
- *"Which five destinations have the most departures?"* fails quietly if both directions are
  pooled: every route doubles and the ranking still looks sensible.
- *"How many airports does CLT connect to?"* is one count over `other_airport`. Counting
  origins and destinations separately double-counts every city.

Grading is execution accuracy: the model's SQL is run and its result compared to the ground
truth, with floats rounded and column order ignored. A result that contains the right numbers
in the wrong shape scores **partial** rather than correct.

The benchmark needs an API key, so it runs on demand rather than on every rebuild:

```bash
ANTHROPIC_API_KEY=... python eval/run_eval.py
```

Without a key it still validates all twelve ground-truth queries and says so, which is what
CI does on a fork.

---

## Running it

```bash
pip install -r requirements.txt

python pipeline/ingest.py --latest 3          # or --start 2024-01 --end 2026-09
cd dbt && dbt deps && dbt build --profiles-dir . && cd ..
python pipeline/publish.py
```

`dbt build` is the one that matters: it builds every model and runs every test, and fails the
whole command if a single test fails.

---

## Layout

```
pipeline/ingest.py        download a month, keep what matters, write Parquet
pipeline/publish.py       warehouse → the JSON the dashboard reads
dbt/models/staging/       typing and derived fields, nothing filtered
dbt/models/marts/         fct_flight + five aggregates, each with a declared grain
dbt/models/**/_*.yml      descriptions and tests — persisted into the catalog
eval/questions.yml        twelve questions, ground truth written first
eval/run_eval.py          bare vs governed, execution accuracy
docs/                     the published dashboard (GitHub Pages)
data/raw/                 committed Parquet, ~300 KB a month
.github/workflows/        the daily job
```

---

## Notes and limits

- **The data lags.** The DOT publishes monthly, roughly two months after the fact. The daily
  schedule is not pretending the data is daily; it is how the pipeline finds out that a new
  month exists, since the DOT announces nothing.
- **CLT only, by design.** Row-level data is kept for flights touching Charlotte. Anything
  national is answered from the aggregate, which is departures only so no flight is counted
  twice.
- **Cause minutes explain late flights, not all delay.** The DOT attributes cause only to
  flights that arrived 15+ minutes late, and splits one flight across several causes. A null
  there is not a zero, and the column comments say so.
- **The national baseline includes CLT.** Removing it would flatter Charlotte slightly; the
  honest baseline is the country as it actually is.

Flight data: US DOT, Bureau of Transportation Statistics — public domain.
Globe geometry: coastlines from [Natural Earth](https://www.naturalearthdata.com/) (public domain,
via the `world-atlas` TopoJSON build); airport coordinates from
[OpenFlights](https://openflights.org/data) (ODbL). `pipeline/geo.py` decodes the TopoJSON
itself and writes plain rings, so the page loads no mapping library.
