/* An orthographic globe with every CLT route on it, drawn on a 2D canvas.
   No mapping library: the projection is nine lines of trigonometry, the
   coastline is a decoded TopoJSON committed as plain rings, and the arcs are
   spherical interpolation between two unit vectors. Drag to spin it. */
(function () {
  const cv = document.getElementById("globe");
  if (!cv || !cv.getContext) return;
  const ctx = cv.getContext("2d");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const RAD = Math.PI / 180;
  const COL = {
    ocean: "#0f0f12", grat: "#1b1b1f", land: "#1e1e23", coast: "#3a3a42",
    dim: "#8e8e89", ink: "#f2f0ec", accent: "#e4322b", good: "#3ad18b", warn: "#c9a227",
  };

  let land = [], routes = [], W = 0, H = 0, R = 0, cx = 0, cy = 0;
  let lam = 88 * RAD, phi = 31 * RAD;       // rotation: Charlotte facing the viewer
  let spin = true, dragging = false, last = null, hover = null;

  /* ── projection ───────────────────────────────────────────────────────── */
  const vec = (lon, lat) => {
    const a = lon * RAD, b = lat * RAD, c = Math.cos(b);
    return [c * Math.cos(a), c * Math.sin(a), Math.sin(b)];
  };
  function project(p) {
    const cl = Math.cos(lam), sl = Math.sin(lam), cp = Math.cos(phi), sp = Math.sin(phi);
    const x1 = p[0] * cl - p[1] * sl, y1 = p[0] * sl + p[1] * cl;
    const x2 = x1 * cp + p[2] * sp, z2 = -x1 * sp + p[2] * cp;
    return [cx + R * y1, cy - R * z2, x2];   // third value > 0 means front-facing
  }
  function slerp(a, b, t) {
    const d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const w = Math.acos(d);
    if (w < 1e-6) return a;
    const s = Math.sin(w), k1 = Math.sin((1 - t) * w) / s, k2 = Math.sin(t * w) / s;
    return [a[0] * k1 + b[0] * k2, a[1] * k1 + b[1] * k2, a[2] * k1 + b[2] * k2];
  }

  /* ── drawing ──────────────────────────────────────────────────────────── */
  function strokeRings(rings, style, width, fill) {
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.fillStyle = fill || style;
    for (const ring of rings) {
      let open = false;
      ctx.beginPath();
      for (const pt of ring) {
        const q = project(pt.v);
        if (q[2] <= 0) { open = false; continue; }
        if (!open) { ctx.moveTo(q[0], q[1]); open = true; } else ctx.lineTo(q[0], q[1]);
      }
      if (fill) ctx.fill();
      ctx.stroke();
    }
  }

  function graticule() {
    ctx.strokeStyle = COL.grat; ctx.lineWidth = 1;
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath(); let open = false;
      for (let lon = -180; lon <= 180; lon += 4) {
        const q = project(vec(lon, lat));
        if (q[2] <= 0) { open = false; continue; }
        open ? ctx.lineTo(q[0], q[1]) : (ctx.moveTo(q[0], q[1]), open = true);
      }
      ctx.stroke();
    }
    for (let lon = -180; lon < 180; lon += 30) {
      ctx.beginPath(); let open = false;
      for (let lat = -80; lat <= 80; lat += 4) {
        const q = project(vec(lon, lat));
        if (q[2] <= 0) { open = false; continue; }
        open ? ctx.lineTo(q[0], q[1]) : (ctx.moveTo(q[0], q[1]), open = true);
      }
      ctx.stroke();
    }
  }

  // Arcs are coloured by on-time rate, so the picture carries the same number
  // the tables below it do rather than being decoration bolted on top.
  // Below ~200 flights in the window a percentage is noise, so a thin route stays
  // neutral rather than being painted red on the strength of a handful of legs.
  const rateColor = r => r.flights < 200 ? COL.dim
    : r.on_time_pct >= 80 ? COL.good : r.on_time_pct >= 75 ? COL.warn : COL.accent;

  function drawRoutes(now) {
    for (const r of routes) {
      const lit = hover === r;
      ctx.lineWidth = lit ? 2.2 : Math.min(2, 0.35 + r.weight * 1.5);
      ctx.strokeStyle = lit ? COL.ink : rateColor(r);
      ctx.globalAlpha = lit ? 1 : 0.18 + r.weight * 0.5;
      ctx.beginPath();
      let open = false;
      for (let i = 0; i < r.pts.length; i++) {
        const q = project(r.pts[i]);
        if (q[2] <= 0) { open = false; continue; }
        open ? ctx.lineTo(q[0], q[1]) : (ctx.moveTo(q[0], q[1]), open = true);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      /* One aircraft per route that actually carries traffic — drawing all 132 at once
         turns the middle of the map into static. The phase is offset per route so they
         do not all leave Charlotte on the same tick. */
      if (!r.busy && !lit) continue;
      const t = ((now / r.period) + r.phase) % 1;
      const i = Math.min(r.pts.length - 2, Math.floor(t * (r.pts.length - 1)));
      const a = project(r.pts[i]), b = project(r.pts[i + 1]);
      if (a[2] > 0 && b[2] > 0) {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        ctx.save();
        ctx.translate(a[0], a[1]);
        ctx.rotate(ang);
        ctx.fillStyle = lit ? COL.ink : "#f2f0ec";
        ctx.globalAlpha = lit ? 1 : 0.85;
        ctx.beginPath();                 // a small arrowhead reads as a plane at this size
        ctx.moveTo(5.4, 0); ctx.lineTo(-3.8, 3.3); ctx.lineTo(-1.8, 0); ctx.lineTo(-3.8, -3.3);
        ctx.closePath(); ctx.fill();
        ctx.restore();
        ctx.globalAlpha = 1;
      }
    }
  }

  function drawAirports() {
    for (const r of routes) {
      const q = project(r.end);
      if (q[2] <= 0) continue;
      r.sx = q[0]; r.sy = q[1];
      ctx.fillStyle = hover === r ? COL.ink : COL.dim;
      ctx.beginPath();
      ctx.arc(q[0], q[1], hover === r ? 3.4 : 1.6, 0, 7);
      ctx.fill();
    }
    const c = project(CLT);
    if (c[2] > 0) {
      ctx.strokeStyle = COL.accent; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(c[0], c[1], 7, 0, 7); ctx.stroke();
      ctx.fillStyle = COL.accent;
      ctx.beginPath(); ctx.arc(c[0], c[1], 3.2, 0, 7); ctx.fill();
      ctx.fillStyle = COL.ink;
      ctx.font = "700 11px ui-monospace, monospace";
      ctx.fillText("CLT", c[0] + 12, c[1] + 4);
    }
  }

  let CLT = vec(-80.943, 35.214);

  function frame(now) {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = COL.ocean;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill();
    ctx.strokeStyle = "rgba(242,240,236,.10)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.stroke();
    graticule();
    strokeRings(land, COL.coast, 1, COL.land);
    drawRoutes(now);
    drawAirports();
  }

  /* ── interaction ──────────────────────────────────────────────────────── */
  function pick(mx, my) {
    let best = null, bd = 18 * 18;
    for (const r of routes) {
      if (r.sx == null) continue;
      const d = (r.sx - mx) ** 2 + (r.sy - my) ** 2;
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }
  const tip = document.getElementById("globetip");
  cv.addEventListener("pointermove", e => {
    const b = cv.getBoundingClientRect();
    const mx = (e.clientX - b.left) * (W / b.width), my = (e.clientY - b.top) * (H / b.height);
    if (dragging && last) {
      lam += (e.clientX - last.x) * 0.006;
      phi = Math.max(-1.2, Math.min(1.2, phi - (e.clientY - last.y) * 0.006));
      last = { x: e.clientX, y: e.clientY };
      if (!running) frame(performance.now());
      return;
    }
    const h = pick(mx, my);
    if (h !== hover) {
      hover = h;
      cv.style.cursor = h ? "pointer" : "grab";
      if (tip) tip.innerHTML = h
        ? `<b>CLT &rarr; ${h.code}</b> ${h.city || ""} &middot; ${h.flights.toLocaleString("en-US")} flights${h.flights >= 200 ? ` &middot; ${h.on_time_pct}% on time` : ""} &middot; ${h.distance_miles.toLocaleString("en-US")} mi`
        : defaultTip;
    }
  });
  cv.addEventListener("pointerdown", e => {
    dragging = true; spin = false; last = { x: e.clientX, y: e.clientY };
    cv.setPointerCapture(e.pointerId); cv.style.cursor = "grabbing";
  });
  const stopDrag = () => { dragging = false; last = null; cv.style.cursor = "grab"; };
  cv.addEventListener("pointerup", stopDrag);
  cv.addEventListener("pointercancel", stopDrag);
  cv.addEventListener("pointerleave", () => {
    stopDrag(); hover = null; if (tip) tip.innerHTML = defaultTip;
  });

  let defaultTip = "";

  /* ── sizing ───────────────────────────────────────────────────────────── */
  function size() {
    const b = cv.getBoundingClientRect();
    const d = Math.min(devicePixelRatio || 1, 2);
    W = b.width; H = b.height;
    cv.width = Math.max(1, W * d); cv.height = Math.max(1, H * d);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    cx = W / 2; cy = H / 2; R = Math.min(W, H) / 2 - 10;
  }

  /* ── boot ─────────────────────────────────────────────────────────────── */
  let running = false;
  (async function () {
    const J = async n => (await fetch("data/" + n)).json();
    let apts, rts;
    try {
      [land, apts, rts] = await Promise.all([J("land.json"), J("airports.json"), J("route_map.json")]);
    } catch { cv.remove(); return; }

    land = land.map(r => r.map(p => ({ v: vec(p[0], p[1]) })));

    const clt = apts.CLT;
    if (clt) CLT = vec(clt[0], clt[1]);
    const maxF = Math.max(...rts.map(r => r.flights)) || 1;

    routes = rts.filter(r => apts[r.other_airport]).map((r, i) => {
      const a = apts[r.other_airport];
      const end = vec(a[0], a[1]);
      /* The arc is lifted off the sphere — the height scaled to the leg's length —
         so a flight path reads as a flight path and not as a line drawn on the map. */
      const lift = 0.05 + 0.13 * Math.min(1, r.distance_miles / 2200);
      const pts = [];
      for (let k = 0; k <= 40; k++) {
        const t = k / 40, v = slerp(CLT, end, t), h = 1 + lift * Math.sin(Math.PI * t);
        pts.push([v[0] * h, v[1] * h, v[2] * h]);
      }
      return {
        code: r.other_airport, city: a[2], flights: r.flights,
        on_time_pct: r.on_time_pct, distance_miles: r.distance_miles,
        weight: r.flights / maxF, busy: i < 45,                 // route_map.json is ordered by volume
        pts,
        period: 5200 + r.distance_miles * 2.2,   // longer legs take longer to fly
        phase: (i * 0.618) % 1,
        end, sx: null, sy: null,
      };
    });

    defaultTip = `${routes.length} routes &middot; arcs coloured by on-time rate &middot; drag to spin`;
    if (tip) tip.innerHTML = defaultTip;

    size();
    addEventListener("resize", () => { size(); frame(performance.now()); });
    frame(performance.now());
    if (reduce) return;

    let visible = true;
    if ("IntersectionObserver" in window)
      new IntersectionObserver(e => { visible = e[0].isIntersecting; }).observe(cv);

    running = true;
    let prev = 0;
    (function loop(now) {
      if (visible && !document.hidden && now - prev > 33) {   // 30fps is plenty
        prev = now;
        if (spin && !dragging) lam += 0.0012;
        frame(now);
      }
      requestAnimationFrame(loop);
    })(0);
  })();
})();
