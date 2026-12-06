-- Grain: one row = carrier x month at CLT, both directions pooled.

select
    flight_month                                                        as month,
    carrier_code,
    count(*)                                                            as flights,
    count(*) filter (where is_completed)                                as completed,
    count(*) filter (where is_cancelled)                                as cancelled,
    count(*) filter (where is_diverted)                                 as diverted,
    count(*) filter (where is_completed and is_late_arrival)            as late_arrivals,
    round(100.0 * count(*) filter (where is_cancelled) / nullif(count(*), 0), 2)
                                                                        as cancel_rate_pct,
    round(100.0 * count(*) filter (where is_completed and not is_late_arrival)
          / nullif(count(*) filter (where is_completed), 0), 2)         as on_time_rate_pct,
    round(avg(arr_delay_min) filter (where is_completed), 1)            as avg_arr_delay_min,
    round(avg(dep_delay_min) filter (where is_completed), 1)            as avg_dep_delay_min,
    round(quantile_cont(arr_delay_min, 0.9) filter (where is_completed), 1)
                                                                        as p90_arr_delay_min
from {{ ref('fct_flight') }}
group by 1, 2
