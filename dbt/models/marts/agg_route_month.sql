-- Grain: one row = the other end of the route x direction x month.
-- `other_airport` is whichever airport is not CLT, so a route reads the same
-- whether the leg was inbound or outbound.

select
    flight_month                                                        as month,
    other_airport,
    any_value(case when direction = 'departure' then dest_city else origin_city end)
                                                                        as other_city,
    any_value(case when direction = 'departure' then dest_state else origin_state end)
                                                                        as other_state,
    direction,
    count(*)                                                            as flights,
    count(*) filter (where is_cancelled)                                as cancelled,
    count(*) filter (where is_completed and is_late_arrival)            as late_arrivals,
    round(100.0 * count(*) filter (where is_completed and not is_late_arrival)
          / nullif(count(*) filter (where is_completed), 0), 2)         as on_time_rate_pct,
    round(avg(arr_delay_min) filter (where is_completed), 1)            as avg_arr_delay_min,
    round(any_value(distance_miles))                                    as distance_miles
from {{ ref('fct_flight') }}
group by 1, 2, 5
