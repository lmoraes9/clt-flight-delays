-- One row per CLT flight leg, typed and given the derived fields every mart needs.
-- Scheduled times arrive as an HHMM integer (2015 means 20:15), and 2400 is a real
-- value in this feed meaning midnight, so the hour is taken modulo 24.

with source as (
    select * from {{ source('raw', 'flights') }}
),

renamed as (
    select
        flight_date,
        date_trunc('month', flight_date)                        as flight_month,
        carrier_code,
        flight_number,
        nullif(tail_number, '')                                 as tail_number,

        origin,
        trim(split_part(origin_city, ',', 1))                   as origin_city,
        origin_state,
        dest,
        trim(split_part(dest_city, ',', 1))                     as dest_city,
        dest_state,

        case when origin = 'CLT' then 'departure' else 'arrival' end as direction,
        case when origin = 'CLT' then dest else origin end      as other_airport,

        sched_dep_hhmm,
        (sched_dep_hhmm / 100)::int % 24                        as sched_dep_hour,
        sched_arr_hhmm,
        (sched_arr_hhmm / 100)::int % 24                        as sched_arr_hour,

        dep_delay_min,
        arr_delay_min,
        taxi_out_min,
        taxi_in_min,
        distance_miles,

        coalesce(is_cancelled, false)                           as is_cancelled,
        coalesce(is_diverted, false)                            as is_diverted,
        coalesce(is_late_arrival, false)                        as is_late_arrival,
        nullif(cancellation_code, '')                           as cancellation_code,

        -- BTS only attributes cause minutes when a flight arrives 15+ late;
        -- on every other row these are null, which is not the same as zero.
        carrier_delay_min,
        weather_delay_min,
        nas_delay_min,
        security_delay_min,
        late_aircraft_delay_min
    from source
)

select * from renamed
