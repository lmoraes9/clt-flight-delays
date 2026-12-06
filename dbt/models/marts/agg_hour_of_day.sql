-- Grain: one row = scheduled hour x direction, pooled over the whole window.
-- The point of this table is the shape: delay compounds through the day as
-- aircraft fall behind, so a 06:00 departure and a 21:00 departure are not the
-- same product even on the same route.

select
    sched_dep_hour                                                      as hour,
    direction,
    count(*)                                                            as flights,
    round(100.0 * count(*) filter (where is_completed and not is_late_arrival)
          / nullif(count(*) filter (where is_completed), 0), 2)         as on_time_rate_pct,
    round(avg(dep_delay_min) filter (where is_completed), 1)            as avg_dep_delay_min,
    round(avg(arr_delay_min) filter (where is_completed), 1)            as avg_arr_delay_min,
    round(100.0 * count(*) filter (where is_cancelled) / nullif(count(*), 0), 2)
                                                                        as cancel_rate_pct
from {{ ref('fct_flight') }}
where sched_dep_hour is not null
group by 1, 2
