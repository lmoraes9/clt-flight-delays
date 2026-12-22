/* Charts are hand-drawn SVG. The whole page is six small JSON files, so pulling in
   a charting library would cost more than the data it draws. */
(async function () {
  const J = async n => (await fetch("data/" + n + "?v=" + Date.now())).json();
  const el = id => document.getElementById(id);
  const num = n => Number(n).toLocaleString("en-US");
  const MONTH = s => {
    const d = new Date(s);
    return d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  };
  const svg = (w, h, body) =>
    `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" role="img">${body}</svg>`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const [meta, head, vs, carriers, hours, causes, routes] = await Promise.all(
    ["meta.json", "headline.json", "clt_vs_us.json", "carriers.json",
     "hour_of_day.json", "delay_cause.json", "routes.json"].map(J));

  /* ── stamp ─────────────────────────────────────────────────────────────── */
  el("stamp").innerHTML =
    `${esc(meta.airport)} &middot; ${num(meta.flights)} flights over ${meta.months} months ` +
    `(${MONTH(meta.window_start)} – ${MONTH(meta.window_end)}) &middot; last rebuilt <b>${esc(meta.built_at)}</b>`;

  el("monthlede").textContent =
    `Everything in this block is ${MONTH(head.month)}, the most recent month the DOT has published. ` +
    `It lands about two months after the fact, which is the cadence of the source, not of the pipeline.`;

  /* ── KPIs ──────────────────────────────────────────────────────────────── */
  const latest = vs[vs.length - 1] || {};
  const better = latest.clt_on_time_pct >= latest.us_on_time_pct;
  el("kpis").innerHTML = [
    [num(head.flights), "flights in the month", ""],
    [head.on_time_pct + "%", "arrived on time", better ? "good" : "bad"],
    [head.cancel_pct + "%", "cancelled", ""],
    [head.avg_arr_delay + "m", "average arrival delay", ""],
    [head.p90_arr_delay + "m", "90th percentile delay", ""],
    [head.destinations, "airports served", ""],
  ].map(([n, k, c]) => `<div class="kpi"><span class="n ${c}">${n}</span><span class="k">${k}</span></div>`).join("");

  /* ── CLT vs US line chart ──────────────────────────────────────────────── */
  (function () {
    const W = 1000, H = 300, P = { t: 24, r: 14, b: 34, l: 44 };
    const xs = vs.length - 1 || 1;
    const all = vs.flatMap(d => [d.clt_on_time_pct, d.us_on_time_pct]);
    const lo = Math.floor((Math.min(...all) - 1) / 10) * 10, hi = Math.ceil((Math.max(...all) + 1) / 10) * 10;
    const X = i => P.l + (i / xs) * (W - P.l - P.r);
    const Y = v => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
    const path = key => vs.map((d, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(d[key]).toFixed(1)}`).join("");
    let g = "";
    for (let v = lo; v <= hi; v += 10) {
      g += `<line class="gridline" x1="${P.l}" y1="${Y(v)}" x2="${W - P.r}" y2="${Y(v)}"/>` +
           `<text x="${P.l - 8}" y="${Y(v) + 3.5}" text-anchor="end">${v}%</text>`;
    }
    const step = Math.max(1, Math.ceil(vs.length / 10));
    vs.forEach((d, i) => {
      if (i % step === 0 || i === vs.length - 1)
        g += `<text x="${X(i)}" y="${H - 12}" text-anchor="middle">${MONTH(d.month)}</text>`;
    });
    g += `<path d="${path("us_on_time_pct")}" fill="none" stroke="#8e8e89" stroke-width="1.6" stroke-dasharray="4 3"/>`;
    g += `<path d="${path("clt_on_time_pct")}" fill="none" stroke="#e4322b" stroke-width="2.4"/>`;
    vs.forEach((d, i) => { g += `<circle cx="${X(i)}" cy="${Y(d.clt_on_time_pct)}" r="2.6" fill="#e4322b"/>`; });
    // Both series end on nearly the same value, so a legend reads better than end labels.
    g += `<line x1="${W - 212}" y1="8" x2="${W - 190}" y2="8" stroke="#e4322b" stroke-width="2.4"/>` +
         `<text x="${W - 184}" y="12">Charlotte</text>` +
         `<line x1="${W - 112}" y1="8" x2="${W - 90}" y2="8" stroke="#8e8e89" stroke-width="1.6" stroke-dasharray="4 3"/>` +
         `<text x="${W - 84}" y="12">US average</text>`;
    el("vsus").innerHTML = svg(W, H, g);
  })();

  /* ── carriers table ────────────────────────────────────────────────────── */
  const NAME = { AA: "American", OH: "PSA", MQ: "Envoy", DL: "Delta", "9E": "Endeavor", UA: "United",
    WN: "Southwest", NK: "Spirit", F9: "Frontier", B6: "JetBlue", YX: "Republic", OO: "SkyWest" };
  el("carriers-body").innerHTML = carriers.map(c => `
    <tr><td class="name">${esc(NAME[c.carrier_code] || c.carrier_code)}<small>${esc(c.carrier_code)}</small></td>
      <td>${num(c.flights)}</td>
      <td><i class="bar" style="width:${(c.on_time_pct * 0.6).toFixed(0)}px"></i>${c.on_time_pct.toFixed(1)}%</td>
      <td>${c.cancel_pct.toFixed(2)}%</td><td>${c.avg_arr_delay.toFixed(1)}m</td></tr>`).join("");

  /* ── hour of day ───────────────────────────────────────────────────────── */
  (function () {
    const dep = hours.filter(h => h.direction === "departure" && h.flights >= 500).sort((a, b) => a.hour - b.hour);
    if (!dep.length) return;
    const W = 560, H = 260, P = { t: 14, r: 10, b: 34, l: 34 };
    const hi = Math.ceil(Math.max(...dep.map(d => d.avg_arr_delay_min)) / 5) * 5 || 5;
    const bw = (W - P.l - P.r) / dep.length;
    const Y = v => P.t + (1 - v / hi) * (H - P.t - P.b);
    let g = "";
    for (let v = 0; v <= hi; v += Math.max(5, Math.round(hi / 4 / 5) * 5)) {
      g += `<line class="gridline" x1="${P.l}" y1="${Y(v)}" x2="${W - P.r}" y2="${Y(v)}"/>` +
           `<text x="${P.l - 7}" y="${Y(v) + 3.5}" text-anchor="end">${v}m</text>`;
    }
    dep.forEach((d, i) => {
      const x = P.l + i * bw, h = Math.max(1, Y(0) - Y(d.avg_arr_delay_min));
      g += `<rect x="${x + 1.5}" y="${Y(d.avg_arr_delay_min)}" width="${bw - 3}" height="${h}" fill="${d.hour >= 17 ? "#e4322b" : "#3a3a3f"}"><title>${d.hour}:00 — ${d.avg_arr_delay_min} min, ${num(d.flights)} flights</title></rect>`;
      if (d.hour % 4 === 0) g += `<text x="${x + bw / 2}" y="${H - 12}" text-anchor="middle">${d.hour}h</text>`;
    });
    el("hours").innerHTML = svg(W, H, g);
  })();

  /* ── delay causes ──────────────────────────────────────────────────────── */
  (function () {
    const tot = causes.reduce((s, c) => s + c.delay_minutes, 0) || 1;
    const col = { "Late-arriving aircraft": "#e4322b", "Carrier": "#c9a227",
                  "National Air System": "#3ad18b", "Weather": "#5b8def", "Security": "#8e8e89" };
    el("causes").innerHTML = causes.map(c => {
      const p = (100 * c.delay_minutes / tot);
      return `<div style="margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;font:400 13px/1.5 var(--mono)">
          <span>${esc(c.cause)}</span><span>${p.toFixed(1)}%</span></div>
        <div style="height:10px;background:#1a1a1d;margin-top:5px">
          <div style="height:10px;width:${p.toFixed(1)}%;background:${col[c.cause] || "#8e8e89"}"></div></div>
        <div style="font:400 11px/1.6 var(--mono);color:var(--dim)">${num(Math.round(c.delay_minutes))} minutes over ${num(c.flights_affected)} flights</div>
      </div>`;
    }).join("");
  })();

  /* ── routes ────────────────────────────────────────────────────────────── */
  el("routes-body").innerHTML = routes.slice(0, 14).map(r => `
    <tr><td class="name">${esc(r.other_airport)}<small>${esc(r.city || "")}</small></td>
      <td>${num(r.flights)}</td><td>${r.on_time_pct.toFixed(1)}%</td><td>${num(r.distance_miles)}</td></tr>`).join("");

  /* ── eval, when a run exists ───────────────────────────────────────────── */
  try {
    const ev = await J("eval.json");
    const row = (label, t) => {
      const n = t.correct + t.partial + t.wrong + t.error;
      const seg = (k, c) => t[k] ? `<div style="height:14px;width:${100 * t[k] / n}%;background:${c}" title="${k}: ${t[k]}"></div>` : "";
      return `<div style="margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;font:400 12.5px/1.6 var(--mono)">
          <span>${label}</span><span><b style="color:var(--signal)">${t.correct}</b> / ${n} correct</span></div>
        <div style="display:flex;height:14px;background:#1a1a1d;margin-top:4px">
          ${seg("correct", "#3ad18b")}${seg("partial", "#c9a227")}${seg("wrong", "#e4322b")}${seg("error", "#5a5a5f")}</div>
      </div>`;
    };
    el("evalbox").innerHTML =
      (ev.summary.bare ? row("Bare column names", ev.summary.bare) : "") +
      (ev.summary.governed ? row("With catalog comments", ev.summary.governed) : "") +
      `<p class="note" style="margin:10px 0 0">${esc(ev.model)} &middot; ${ev.questions} questions &middot; run ${esc(ev.ran_at)}</p>`;
  } catch {
    el("evalbox").innerHTML =
      `<p class="note" style="margin:0"><span class="muted">The benchmark has not been run against this
       build yet. It needs an API key, so it runs on demand rather than on every scheduled rebuild:
       <code>python eval/run_eval.py</code>.</span></p>`;
  }

  el("links").innerHTML = [
    `<a href="lineage/index.html">dbt lineage and model docs &#8599;</a>`,
    `<a href="https://github.com/lmoraes9/clt-flight-delays/actions" target="_blank" rel="noopener">every scheduled run &#8599;</a>`,
    `<a href="https://github.com/lmoraes9/clt-flight-delays/tree/main/dbt/models" target="_blank" rel="noopener">the models and their tests &#8599;</a>`,
    `<a href="https://github.com/lmoraes9/clt-flight-delays/blob/main/eval/questions.yml" target="_blank" rel="noopener">the twelve questions and their ground truth &#8599;</a>`,
  ].join(" &nbsp;·&nbsp; ");
})();
