"""Download one month of US DOT on-time performance data and land two Parquet files.

The source is the Bureau of Transportation Statistics "Reporting Carrier On-Time
Performance" extract, published monthly with roughly a two-month lag. Each monthly
zip is ~30 MB and holds every domestic flight in the United States, which is far
more than this project needs, so nothing is kept whole:

  flights/YYYY-MM.parquet    one row per flight that touched CLT, 26 columns
  us_month/YYYY-MM.parquet   the whole country, aggregated to airport x carrier

The aggregate exists so CLT can be read against a national baseline without
storing 570,000 rows a month to do it.
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import os
import shutil
import sys
import tempfile
import urllib.request
import zipfile

import duckdb

URL = ("https://transtats.bts.gov/PREZIP/"
       "On_Time_Reporting_Carrier_On_Time_Performance_1987_present_{y}_{m}.zip")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AIRPORT = "CLT"

# A month BTS has not published yet is served as a ~108 KB stub rather than a 404,
# so size is the only reliable signal that the data is really there.
MIN_BYTES = 1_000_000


def month_range(start: str, end: str):
    y, m = (int(x) for x in start.split("-"))
    ey, em = (int(x) for x in end.split("-"))
    while (y, m) <= (ey, em):
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def download(year: int, month: int, dest: str) -> bool:
    url = URL.format(y=year, m=month)
    req = urllib.request.Request(url, headers={"User-Agent": "clt-flight-delays/1.0"})
    with urllib.request.urlopen(req, timeout=300) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f)
    size = os.path.getsize(dest)
    if size < MIN_BYTES:
        os.remove(dest)
        print(f"  {year}-{month:02d} not published yet ({size:,} bytes)")
        return False
    print(f"  {year}-{month:02d} downloaded ({size:,} bytes)")
    return True


FLIGHT_SQL = """
COPY (
  SELECT
    CAST(FlightDate AS DATE)                      AS flight_date,
    CAST(Reporting_Airline AS VARCHAR)            AS carrier_code,
    CAST(Flight_Number_Reporting_Airline AS INT)  AS flight_number,
    CAST(Tail_Number AS VARCHAR)                  AS tail_number,
    CAST(Origin AS VARCHAR)                       AS origin,
    CAST(OriginCityName AS VARCHAR)               AS origin_city,
    CAST(OriginState AS VARCHAR)                  AS origin_state,
    CAST(Dest AS VARCHAR)                         AS dest,
    CAST(DestCityName AS VARCHAR)                 AS dest_city,
    CAST(DestState AS VARCHAR)                    AS dest_state,
    CAST(CRSDepTime AS INT)                       AS sched_dep_hhmm,
    CAST(DepDelayMinutes AS DOUBLE)               AS dep_delay_min,
    CAST(TaxiOut AS DOUBLE)                       AS taxi_out_min,
    CAST(TaxiIn AS DOUBLE)                        AS taxi_in_min,
    CAST(CRSArrTime AS INT)                       AS sched_arr_hhmm,
    CAST(ArrDelayMinutes AS DOUBLE)               AS arr_delay_min,
    CAST(ArrDel15 AS DOUBLE) = 1                  AS is_late_arrival,
    CAST(Cancelled AS DOUBLE) = 1                 AS is_cancelled,
    CAST(CancellationCode AS VARCHAR)             AS cancellation_code,
    CAST(Diverted AS DOUBLE) = 1                  AS is_diverted,
    CAST(Distance AS DOUBLE)                      AS distance_miles,
    CAST(CarrierDelay AS DOUBLE)                  AS carrier_delay_min,
    CAST(WeatherDelay AS DOUBLE)                  AS weather_delay_min,
    CAST(NASDelay AS DOUBLE)                      AS nas_delay_min,
    CAST(SecurityDelay AS DOUBLE)                 AS security_delay_min,
    CAST(LateAircraftDelay AS DOUBLE)             AS late_aircraft_delay_min
  FROM read_csv_auto('{csv}', ignore_errors = true, all_varchar = true)
  WHERE Origin = '{ap}' OR Dest = '{ap}'
) TO '{out}' (FORMAT PARQUET, COMPRESSION ZSTD);
"""

# Grain: one row per airport x carrier x month, counting departures only, so a
# flight is attributed once and the national totals do not double-count.
US_SQL = """
COPY (
  SELECT
    DATE_TRUNC('month', CAST(FlightDate AS DATE))             AS month,
    CAST(Origin AS VARCHAR)                                   AS airport,
    CAST(Reporting_Airline AS VARCHAR)                        AS carrier_code,
    COUNT(*)                                                  AS flights,
    SUM(CASE WHEN CAST(Cancelled AS DOUBLE) = 1 THEN 1 ELSE 0 END)  AS cancelled,
    SUM(CASE WHEN CAST(Diverted AS DOUBLE) = 1 THEN 1 ELSE 0 END)   AS diverted,
    SUM(CASE WHEN CAST(ArrDel15 AS DOUBLE) = 1 THEN 1 ELSE 0 END)   AS late_arrivals,
    SUM(CAST(ArrDelayMinutes AS DOUBLE))                      AS arr_delay_minutes,
    SUM(CAST(DepDelayMinutes AS DOUBLE))                      AS dep_delay_minutes
  FROM read_csv_auto('{csv}', ignore_errors = true, all_varchar = true)
  GROUP BY 1, 2, 3
) TO '{out}' (FORMAT PARQUET, COMPRESSION ZSTD);
"""


def process(year: int, month: int, force: bool = False) -> bool:
    tag = f"{year}-{month:02d}"
    fl_out = os.path.join(ROOT, "data", "raw", "flights", f"{tag}.parquet")
    us_out = os.path.join(ROOT, "data", "raw", "us_month", f"{tag}.parquet")
    os.makedirs(os.path.dirname(fl_out), exist_ok=True)
    os.makedirs(os.path.dirname(us_out), exist_ok=True)
    if os.path.exists(fl_out) and os.path.exists(us_out) and not force:
        print(f"  {tag} already landed, skipping")
        return False

    work = tempfile.mkdtemp(prefix="bts-")
    try:
        zpath = os.path.join(work, "m.zip")
        if not download(year, month, zpath):
            return False
        with zipfile.ZipFile(zpath) as z:
            name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
            z.extract(name, work)
        csv = os.path.join(work, name).replace("\\", "/")
        con = duckdb.connect()
        con.execute(FLIGHT_SQL.format(csv=csv, ap=AIRPORT, out=fl_out.replace("\\", "/")))
        con.execute(US_SQL.format(csv=csv, out=us_out.replace("\\", "/")))
        rows = con.execute(
            f"SELECT COUNT(*) FROM read_parquet('{fl_out}')".replace("\\", "/")).fetchone()[0]
        con.close()
        print(f"  {tag} landed: {rows:,} CLT flights")
        return True
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--start", help="first month, YYYY-MM")
    p.add_argument("--end", help="last month, YYYY-MM")
    p.add_argument("--latest", type=int, metavar="N",
                   help="try the N months ending three months ago (the publication lag)")
    p.add_argument("--force", action="store_true", help="re-land months already on disk")
    a = p.parse_args()

    if a.latest:
        today = dt.date.today().replace(day=1)
        end = today - dt.timedelta(days=1)          # last day of previous month
        for _ in range(2):                           # step back over the BTS lag
            end = end.replace(day=1) - dt.timedelta(days=1)
        start = end.replace(day=1)
        for _ in range(a.latest - 1):
            start = (start - dt.timedelta(days=1)).replace(day=1)
        months = list(month_range(f"{start:%Y-%m}", f"{end:%Y-%m}"))
    elif a.start and a.end:
        months = list(month_range(a.start, a.end))
    else:
        p.error("give --start and --end, or --latest N")

    print(f"ingest: {len(months)} month(s), {months[0]} .. {months[-1]}")
    landed = 0
    for y, m in months:
        try:
            landed += process(y, m, a.force)
        except Exception as exc:                     # one bad month must not stop a backfill
            print(f"  {y}-{m:02d} FAILED: {exc}", file=sys.stderr)
    print(f"ingest: {landed} new month(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
