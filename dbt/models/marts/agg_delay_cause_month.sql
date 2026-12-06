-- Grain: one row = month x delay cause, in attributed minutes.
--
-- BTS attributes cause minutes only to flights that arrived 15 or more minutes
-- late, and a single flight can be split across several causes. So these minutes
-- explain late flights; they are not a decomposition of all delay everywhere.

with unpivoted as (
    select flight_month as month, 'Carrier'              as cause, carrier_delay_min       as minutes from {{ ref('fct_flight') }}
    union all
    select flight_month,           'Weather',                      weather_delay_min                 from {{ ref('fct_flight') }}
    union all
    select flight_month,           'National Air System',          nas_delay_min                     from {{ ref('fct_flight') }}
    union all
    select flight_month,           'Security',                     security_delay_min                from {{ ref('fct_flight') }}
    union all
    select flight_month,           'Late-arriving aircraft',       late_aircraft_delay_min           from {{ ref('fct_flight') }}
)

select
    month,
    cause,
    count(*) filter (where minutes > 0)     as flights_affected,
    sum(minutes)                            as delay_minutes,
    round(avg(minutes) filter (where minutes > 0), 1) as avg_minutes_when_present
from unpivoted
where minutes is not null
group by 1, 2
