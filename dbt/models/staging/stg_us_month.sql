-- National baseline: every US domestic departure, already aggregated at ingest
-- to airport x carrier x month. Departures only, so no flight is counted twice.

select
    month,
    airport,
    carrier_code,
    flights,
    cancelled,
    diverted,
    late_arrivals,
    arr_delay_minutes,
    dep_delay_minutes
from {{ source('raw', 'us_month') }}
