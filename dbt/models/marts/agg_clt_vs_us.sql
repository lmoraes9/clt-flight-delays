-- Grain: one row = month. CLT read against the national baseline.
--
-- Both sides are departures only, taken from the same source month, so the
-- comparison is like for like: the national figure includes CLT's own departures,
-- which is the honest version — the baseline is the country as it actually is.

with clt as (
    select
        month,
        sum(flights)            as flights,
        sum(late_arrivals)      as late_arrivals,
        sum(cancelled)          as cancelled,
        sum(arr_delay_minutes)  as arr_delay_minutes
    from {{ ref('stg_us_month') }}
    where airport = 'CLT'
    group by 1
),

usa as (
    select
        month,
        sum(flights)            as flights,
        sum(late_arrivals)      as late_arrivals,
        sum(cancelled)          as cancelled,
        sum(arr_delay_minutes)  as arr_delay_minutes
    from {{ ref('stg_us_month') }}
    group by 1
)

select
    clt.month,
    clt.flights                                                             as clt_flights,
    round(100.0 * (clt.flights - clt.late_arrivals - clt.cancelled)
          / nullif(clt.flights - clt.cancelled, 0), 2)                      as clt_on_time_pct,
    round(100.0 * clt.cancelled / nullif(clt.flights, 0), 2)                as clt_cancel_pct,
    round(clt.arr_delay_minutes / nullif(clt.flights - clt.cancelled, 0), 1) as clt_avg_arr_delay_min,
    usa.flights                                                             as us_flights,
    round(100.0 * (usa.flights - usa.late_arrivals - usa.cancelled)
          / nullif(usa.flights - usa.cancelled, 0), 2)                      as us_on_time_pct,
    round(100.0 * usa.cancelled / nullif(usa.flights, 0), 2)                as us_cancel_pct,
    round(usa.arr_delay_minutes / nullif(usa.flights - usa.cancelled, 0), 1) as us_avg_arr_delay_min
from clt
join usa using (month)
