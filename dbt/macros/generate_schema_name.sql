{#
  dbt's default prefixes a custom schema with the target schema, giving main_marts.
  This warehouse is a single file that nobody shares, so the prefix buys nothing and
  costs readability: a question should be answerable as `select … from marts.fct_flight`.
#}
{% macro generate_schema_name(custom_schema_name, node) -%}
    {%- if custom_schema_name is none -%}
        {{ target.schema }}
    {%- else -%}
        {{ custom_schema_name | trim }}
    {%- endif -%}
{%- endmacro %}
