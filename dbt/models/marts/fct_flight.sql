-- Grain: one row = one scheduled flight leg touching CLT (departure or arrival).
-- This is the table the text-to-SQL benchmark points at, so every column it carries
-- is described in _marts.yml and every flag is unambiguous.

with base as (
    select * from {{ ref('stg_flights') }}
)

select
    -- Natural key of a scheduled leg. Date + carrier + flight number is not
    -- enough on its own: a few flight numbers are reused on two routes in one
    -- day, so origin, destination and scheduled departure are in the hash too.
    md5(concat_ws('|', flight_date, carrier_code, flight_number,
                  origin, dest, sched_dep_hhmm))                as flight_key,
    flight_date,
    flight_month,
    extract(year from flight_date)                              as flight_year,
    dayname(flight_date)                                        as day_name,
    carrier_code,
    flight_number,
    tail_number,
    direction,
    origin,
    origin_city,
    origin_state,
    dest,
    dest_city,
    dest_state,
    other_airport,
    sched_dep_hour,
    sched_arr_hour,
    distance_miles,

    dep_delay_min,
    arr_delay_min,
    taxi_out_min,
    taxi_in_min,

    is_cancelled,
    is_diverted,
    is_late_arrival,
    cancellation_code,
    case cancellation_code
        when 'A' then 'Carrier'
        when 'B' then 'Weather'
        when 'C' then 'National Air System'
        when 'D' then 'Security'
    end                                                         as cancellation_reason,

    -- A flight counts as completed when it was neither cancelled nor diverted.
    -- Rates in this project are always taken over completed flights unless the
    -- measure is the cancellation rate itself.
    (not is_cancelled and not is_diverted)                      as is_completed,

    carrier_delay_min,
    weather_delay_min,
    nas_delay_min,
    security_delay_min,
    late_aircraft_delay_min
from base
