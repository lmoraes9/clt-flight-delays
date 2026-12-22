"""Read the built warehouse and write the JSON the published dashboard reads.

The dashboard is a static page on GitHub Pages with no backend, so every figure it
shows has to exist as a file here. Each query below is deliberately small: the point
is a page that loads instantly, not a browser-side analytics engine.
"""
from __future__ import annotations

import datetime as dt
import json
import os

import duckdb

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "warehouse.duckdb")
OUT = os.path.join(ROOT, "docs", "data")


def rows(con, sql: str) -> list[dict]:
    cur = con.execute(sql)
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def write(name: str, payload) -> None:
    path = os.path.join(OUT, name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), default=str)
    print(f"  {name}: {os.path.getsize(path):,} bytes")


def main() -> int:
    os.makedirs(OUT, exist_ok=True)
    con = duckdb.connect(DB, read_only=True)

    window = con.execute("""
        select min(flight_month), max(flight_month), count(*)
        from marts.fct_flight
    """).fetchone()
    first, last, total = window

    # Headline figures are always the most recent complete month, and the month is
    # named on the page, because "on-time rate 78%" with no period is not a fact.
    head = rows(con, f"""
        select
            '{last}'                                                     as month,
            count(*)                                                     as flights,
            round(100.0 * count(*) filter (where is_completed and not is_late_arrival)
                  / nullif(count(*) filter (where is_completed), 0), 1)  as on_time_pct,
            round(100.0 * count(*) filter (where is_cancelled)
                  / nullif(count(*), 0), 2)                              as cancel_pct,
            round(avg(arr_delay_min) filter (where is_completed), 1)      as avg_arr_delay,
            round(quantile_cont(arr_delay_min, 0.9) filter (where is_completed), 0)
                                                                          as p90_arr_delay,
            count(distinct other_airport)                                 as destinations,
            count(distinct carrier_code)                                  as carriers
        from marts.fct_flight
        where flight_month = '{last}'
    """)[0]

    write("meta.json", {
        "built_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "window_start": str(first),
        "window_end": str(last),
        "months": con.execute("select count(distinct flight_month) from marts.fct_flight").fetchone()[0],
        "flights": total,
        "source": "US DOT / Bureau of Transportation Statistics, Reporting Carrier On-Time Performance",
        "airport": "CLT — Charlotte Douglas International",
    })
    write("headline.json", head)
    write("clt_vs_us.json", rows(con, "select * from marts.agg_clt_vs_us order by month"))
    write("hour_of_day.json", rows(con, "select * from marts.agg_hour_of_day order by hour, direction"))
    write("delay_cause.json", rows(con, """
        select cause, sum(delay_minutes) as delay_minutes, sum(flights_affected) as flights_affected
        from marts.agg_delay_cause_month group by 1 order by 2 desc, 1
    """))
    write("delay_cause_month.json", rows(con, "select * from marts.agg_delay_cause_month order by month, cause"))

    # Carriers are ranked over the whole window, not the last month, so a single bad
    # month of weather cannot reorder the table.
    write("carriers.json", rows(con, """
        select
            carrier_code,
            sum(flights)                                                        as flights,
            round(100.0 * sum(flights - cancelled - late_arrivals)
                  / nullif(sum(flights - cancelled), 0), 1)                     as on_time_pct,
            round(100.0 * sum(cancelled) / nullif(sum(flights), 0), 2)          as cancel_pct,
            round(round(sum(avg_arr_delay_min * completed) / nullif(sum(completed), 0), 6), 1)
                                                                                as avg_arr_delay
        from marts.agg_carrier_month
        group by 1
        having sum(flights) >= 500
        order by on_time_pct desc, carrier_code
    """))
    write("carrier_month.json", rows(con, """
        select month, carrier_code, flights, on_time_rate_pct, avg_arr_delay_min
        from marts.agg_carrier_month
        where carrier_code in (
            select carrier_code from marts.agg_carrier_month
            group by 1 order by sum(flights) desc, carrier_code limit 6
        )
        order by month, carrier_code
    """))

    # A route needs real volume before its on-time rate means anything. Twenty flights
    # a month over the window is the floor; below it, one bad week dominates.
    write("routes.json", rows(con, """
        select
            other_airport,
            max(other_city)                                               as city,
            max(other_state)                                              as state,
            sum(flights)                                                        as flights,
            round(100.0 * sum(flights - cancelled - late_arrivals)
                  / nullif(sum(flights - cancelled), 0), 1)                     as on_time_pct,
            round(max(distance_miles))                                    as distance_miles
        from marts.agg_route_month
        group by 1
        having sum(flights) >= 500
        order by flights desc, other_airport
        limit 40
    """))

    # Averages are rounded twice on purpose. A parallel float sum varies in its last
    # bits, and Trenton sits exactly on 15.25: one run published 15.2, the next 15.3,
    # and the daily job committed a change that had not happened.
    #
    # The globe wants every destination, not just the ranked table's top slice, and it
    # needs no floor: a thin route is a thin arc rather than a misleading percentage.
    write("route_map.json", rows(con, """
        select
            other_airport,
            max(other_city)                                               as city,
            sum(flights)                                                        as flights,
            round(100.0 * sum(flights - cancelled - late_arrivals)
                  / nullif(sum(flights - cancelled), 0), 1)                     as on_time_pct,
            round(100.0 * sum(cancelled) / nullif(sum(flights), 0), 2)          as cancel_pct,
            round(round(sum(avg_arr_delay_min * (flights - cancelled))
                  / nullif(sum(flights - cancelled), 0), 6), 1)                 as avg_delay_min,
            round(max(distance_miles))                                          as distance_miles,
            count(distinct month)                                               as months
        from marts.agg_route_month
        group by 1
        order by flights desc, other_airport
    """))

    con.close()
    print(f"publish: {total:,} flights, {first} .. {last}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
