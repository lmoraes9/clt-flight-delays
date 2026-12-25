/* Every route out of Charlotte on an orthographic globe, drawn on a 2D canvas.
   No mapping library: the projection is a dozen lines of trigonometry, the
   coastline is a decoded TopoJSON committed as plain rings, and the arcs are
   spherical interpolation. Drag to spin, scroll to zoom, click a plane for the
   route it is flying.

   The portfolio home page loads this same file, so the canvas carries its options:
   data-base (where the JSON lives), data-zoom (starting zoom), data-colors (palette) and data-wheel="ctrl"
   (leave the wheel to the page unless Ctrl or Cmd is held). */
(function () {
  const cv = document.getElementById("globe");
  if (!cv || !cv.getContext) return;
  const ctx = cv.getContext("2d");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const tip = document.getElementById("globetip");
  const panel = document.getElementById("globeinfo");

  const RAD = Math.PI / 180, TAU = Math.PI * 2;
  const COL = {
    ocean: "#101014", grat: "#1b1b1f", coast: "#4a4a53", dot: "#5b5b66",
    dim: "#8e8e89", ink: "#f2f0ec", accent: "#e4322b", good: "#3ad18b", warn: "#c9a227",
    rim: "rgba(242,240,236,.10)",
  };
  if (cv.dataset.colors) Object.assign(COL, JSON.parse(cv.dataset.colors));
  const ZMIN = 1, ZMAX = 7;
  const BASE = cv.dataset.base || "";
  const Z0 = +cv.dataset.zoom || 1;
  const CTRL_WHEEL = cv.dataset.wheel === "ctrl";

  let land = [], dots = [], routes = [], W = 0, H = 0, R = 0, baseR = 0, cx = 0, cy = 0;
  const LAM0 = 88 * RAD, PHI0 = 31 * RAD;
  let lam = LAM0, phi = PHI0, zoom = Z0, sway = 0;
  let spin = true, dragging = false, last = null, hover = null, picked = null;
  let CLT = null;

  /* ── projection ───────────────────────────────────────────────────────── */
  const vec = (lon, lat) => {
    const a = lon * RAD, b = lat * RAD, c = Math.cos(b);
    return [c * Math.cos(a), c * Math.sin(a), Math.sin(b)];
  };
  let cl = 1, sl = 0, cp = 1, sp = 0;
  function setRotation() {
    cl = Math.cos(lam); sl = Math.sin(lam); cp = Math.cos(phi); sp = Math.sin(phi);
  }
  // View space: +x points at the viewer, so x > 0 is the near hemisphere.
  function view(p) {
    const x1 = p[0] * cl - p[1] * sl, y1 = p[0] * sl + p[1] * cl;
    return [x1 * cp + p[2] * sp, y1, -x1 * sp + p[2] * cp];
  }
  const sx = v => cx + R * v[1];
  const sy = v => cy - R * v[2];

  function slerp(a, b, t) {
    const d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const w = Math.acos(d);
    if (w < 1e-9) return a.slice();
    const s = Math.sin(w), k1 = Math.sin((1 - t) * w) / s, k2 = Math.sin(t * w) / s;
    return [a[0] * k1 + b[0] * k2, a[1] * k1 + b[1] * k2, a[2] * k1 + b[2] * k2];
  }

  /* ── drawing ──────────────────────────────────────────────────────────── */
  /* The body of a continent is a grid of points decided once, in pipeline/geo.py.
     Filling the outline would mean clipping every ring against the horizon on every
     frame; a point is simply in front or behind. */
  function drawDots() {
    ctx.fillStyle = COL.dot;
    const s = Math.max(1, R * 0.0062);
    for (const p of dots) {
      const v = view(p);
      if (v[0] <= 0.02) continue;
      const x = sx(v), y = sy(v);
      if (x < 0 || x > W || y < 0 || y > H) continue;
      ctx.globalAlpha = 0.25 + 0.75 * v[0];          // fades towards the rim
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
  }

  function drawLand() {
    ctx.strokeStyle = COL.coast;
    ctx.lineWidth = Math.min(1.5, 0.85 + zoom * 0.12);
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (const ring of land) {
      let open = false;
      for (let i = 0; i < ring.length; i++) {
        const v = view(ring[i]);
        if (v[0] <= 0) { open = false; continue; }
        open ? ctx.lineTo(sx(v), sy(v)) : (ctx.moveTo(sx(v), sy(v)), open = true);
      }
    }
    ctx.stroke();
  }

  function graticule() {
    ctx.strokeStyle = COL.grat; ctx.lineWidth = 1;
    const step = zoom > 3 ? 15 : 30;
    const line = pts => {
      ctx.beginPath();
      let open = false;
      for (const p of pts) {
        const v = view(p);
        if (v[0] <= 0) { open = false; continue; }
        open ? ctx.lineTo(sx(v), sy(v)) : (ctx.moveTo(sx(v), sy(v)), open = true);
      }
      ctx.stroke();
    };
    for (let lat = -60; lat <= 60; lat += step) {
      const pts = []; for (let lon = -180; lon <= 180; lon += 3) pts.push(vec(lon, lat));
      line(pts);
    }
    for (let lon = -180; lon < 180; lon += step) {
      const pts = []; for (let lat = -85; lat <= 85; lat += 3) pts.push(vec(lon, lat));
      line(pts);
    }
  }

  // Below ~200 flights a percentage is noise, so a thin route stays neutral
  // rather than being painted red on the strength of a handful of legs.
  const rateColor = r => r.flights < 200 ? COL.dim
    : r.on_time_pct >= 80 ? COL.good : r.on_time_pct >= 75 ? COL.warn : COL.accent;

  function drawRoutes(now) {
    const planeCap = Math.min(routes.length, Math.round(45 * zoom));
    for (const r of routes) {
      const lit = picked === r || hover === r;
      r.px = null;
      ctx.lineWidth = lit ? 2.4 : Math.min(2.2, 0.35 + r.weight * 1.6);
      ctx.strokeStyle = lit ? COL.ink : rateColor(r);
      ctx.globalAlpha = lit ? 1 : (picked ? 0.1 : 0.18 + r.weight * 0.5);
      ctx.beginPath();
      let open = false;
      for (let i = 0; i < r.pts.length; i++) {
        const v = view(r.pts[i]);
        if (v[0] <= 0) { open = false; continue; }
        open ? ctx.lineTo(sx(v), sy(v)) : (ctx.moveTo(sx(v), sy(v)), open = true);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      if (r.rank >= planeCap && !lit) continue;
      const t = ((now / r.period) + r.phase) % 1;
      const i = Math.min(r.pts.length - 2, Math.floor(t * (r.pts.length - 1)));
      const a = view(r.pts[i]), b = view(r.pts[i + 1]);
      if (a[0] <= 0 || b[0] <= 0) continue;
      const ax = sx(a), ay = sy(a), ang = Math.atan2(sy(b) - ay, sx(b) - ax);
      r.px = ax; r.py = ay;                       // remembered so a click can find it
      const s = lit ? 1.6 : Math.min(1.5, 0.85 + zoom * 0.12);
      ctx.save();
      ctx.translate(ax, ay); ctx.rotate(ang); ctx.scale(s, s);
      ctx.fillStyle = lit ? COL.accent : COL.ink;
      ctx.globalAlpha = lit ? 1 : (picked ? 0.35 : 0.9);
      ctx.beginPath();
      ctx.moveTo(5.4, 0); ctx.lineTo(-3.8, 3.3); ctx.lineTo(-1.8, 0); ctx.lineTo(-3.8, -3.3);
      ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.globalAlpha = 1;
    }
  }

  function drawAirports() {
    for (const r of routes) {
      const v = view(r.end);
      r.ax = null;
      if (v[0] <= 0) continue;
      const x = sx(v), y = sy(v);
      r.ax = x; r.ay = y;
      const lit = picked === r || hover === r;
      ctx.fillStyle = lit ? COL.accent : COL.dim;
      ctx.globalAlpha = picked && !lit ? 0.3 : 1;
      ctx.beginPath(); ctx.arc(x, y, lit ? 4 : Math.min(3, 1.4 + zoom * 0.25), 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
      if (lit || zoom >= 2.4) {
        ctx.fillStyle = lit ? COL.ink : COL.dim;
        ctx.font = (lit ? "700 " : "400 ") + Math.min(12, 8 + zoom) + "px ui-monospace, monospace";
        ctx.fillText(r.code, x + 7, y + 3.5);
      }
    }
    const c = view(CLT);
    if (c[0] > 0) {
      const x = sx(c), y = sy(c);
      ctx.strokeStyle = COL.accent; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(x, y, 7 + zoom, 0, TAU); ctx.stroke();
      ctx.fillStyle = COL.accent;
      ctx.beginPath(); ctx.arc(x, y, 3.4, 0, TAU); ctx.fill();
      ctx.fillStyle = COL.ink;
      ctx.font = "700 " + Math.min(14, 10 + zoom) + "px ui-monospace, monospace";
      ctx.fillText("CLT", x + 11 + zoom, y + 4);
    }
  }

  function frame(now) {
    setRotation();
    R = baseR * zoom;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = COL.ocean;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
    graticule();
    drawDots();
    drawLand();
    ctx.strokeStyle = COL.rim; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
    drawRoutes(now);
    drawAirports();
  }

  /* ── picking ──────────────────────────────────────────────────────────── */
  function pick(mx, my) {
    let best = null, bd = 16 * 16;
    for (const r of routes) {                       // the aircraft first: it is what moves
      if (r.px == null) continue;
      const d = (r.px - mx) ** 2 + (r.py - my) ** 2;
      if (d < bd) { bd = d; best = r; }
    }
    if (best) return best;
    bd = 14 * 14;
    for (const r of routes) {
      if (r.ax == null) continue;
      const d = (r.ax - mx) ** 2 + (r.ay - my) ** 2;
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }

  const fmt = n => n.toLocaleString("en-US");
  function showPanel(r) {
    if (!panel) return;
    if (!r) { panel.hidden = true; panel.innerHTML = ""; return; }
    const thin = r.flights < 200;
    panel.hidden = false;
    panel.innerHTML =
      `<button class="gclose" type="button" aria-label="Close">&times;</button>` +
      `<div class="groute">CLT <span>&rarr;</span> ${r.code}</div>` +
      `<div class="gcity">${r.city || ""} &middot; ${fmt(r.distance_miles)} mi</div>` +
      `<dl class="gstats">` +
        `<div><dt>Flights</dt><dd>${fmt(r.flights)}</dd></div>` +
        `<div><dt>On time</dt><dd class="${thin ? "" : r.on_time_pct >= 80 ? "good" : r.on_time_pct >= 75 ? "warn" : "bad"}">${thin ? "&mdash;" : r.on_time_pct + "%"}</dd></div>` +
        `<div><dt>Cancelled</dt><dd>${thin ? "&mdash;" : r.cancel_pct + "%"}</dd></div>` +
        `<div><dt>Avg delay</dt><dd>${thin ? "&mdash;" : r.avg_delay_min + "m"}</dd></div>` +
      `</dl>` +
      `<p class="gnote">${thin
        ? `Only ${fmt(r.flights)} flights over ${r.months} month${r.months === 1 ? "" : "s"} — too few for a rate to mean anything, so none is shown.`
        : `Over ${r.months} months. On-time counts arrivals under 15 minutes late, across flights that were neither cancelled nor diverted.`}</p>`;
    panel.querySelector(".gclose").addEventListener("click", () => {
      picked = null; showPanel(null); if (!running) frame(performance.now());
    });
  }

  /* ── interaction ──────────────────────────────────────────────────────── */
  const toCanvas = e => {
    const b = cv.getBoundingClientRect();
    return [(e.clientX - b.left) * (W / b.width), (e.clientY - b.top) * (H / b.height)];
  };
  let defaultTip = "", moved = 0;

  cv.addEventListener("pointermove", e => {
    if (dragging && last) {
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      moved += Math.abs(dx) + Math.abs(dy);
      const k = 0.0045 / zoom;                      // zoomed in, the same drag turns less
      lam += dx * k;
      // Pull the surface down and the globe tips the same way your hand went.
      phi = Math.max(-1.3, Math.min(1.3, phi + dy * k));
      last = { x: e.clientX, y: e.clientY };
      if (!running) frame(performance.now());
      return;
    }
    const [mx, my] = toCanvas(e);
    const h = pick(mx, my);
    if (h !== hover) {
      hover = h;
      cv.style.cursor = h ? "pointer" : "grab";
      if (tip && !picked) tip.innerHTML = h
        ? `<b>CLT &rarr; ${h.code}</b> ${h.city || ""} &middot; click for detail`
        : defaultTip;
    }
  });

  cv.addEventListener("pointerdown", e => {
    dragging = true; spin = false; moved = 0;
    last = { x: e.clientX, y: e.clientY };
    cv.setPointerCapture(e.pointerId); cv.style.cursor = "grabbing";
  });
  function release(e) {
    if (dragging && moved < 5) {                    // a click, not the end of a drag
      const [mx, my] = toCanvas(e);
      picked = pick(mx, my);
      showPanel(picked);
      if (tip) tip.innerHTML = defaultTip;
    }
    dragging = false; last = null;
    cv.style.cursor = hover ? "pointer" : "grab";
    if (!running) frame(performance.now());
  }
  cv.addEventListener("pointerup", release);
  cv.addEventListener("pointercancel", () => { dragging = false; last = null; });
  cv.addEventListener("pointerleave", () => {
    dragging = false; last = null; hover = null;
    if (tip && !picked) tip.innerHTML = defaultTip;
  });

  function setZoom(z) {
    zoom = Math.max(ZMIN, Math.min(ZMAX, z));
    if (zoom <= ZMIN + 0.001) zoom = ZMIN;
    if (!running) frame(performance.now());
  }
  cv.addEventListener("wheel", e => {
    if (CTRL_WHEEL && !e.ctrlKey && !e.metaKey) return;
    // Already at the limit: let the page scroll instead of trapping the reader.
    if (!CTRL_WHEEL && (e.deltaY > 0 ? zoom <= ZMIN : zoom >= ZMAX)) return;
    e.preventDefault();
    spin = false;
    setZoom(zoom * (e.deltaY < 0 ? 1.16 : 1 / 1.16));
  }, { passive: false });

  // Two fingers on a phone: pinch to zoom.
  let pinch = null;
  cv.addEventListener("touchstart", e => {
    if (e.touches.length === 2) {
      dragging = false; spin = false;
      pinch = { d: Math.hypot(e.touches[0].clientX - e.touches[1].clientX,
                              e.touches[0].clientY - e.touches[1].clientY), z: zoom };
    }
  }, { passive: true });
  cv.addEventListener("touchmove", e => {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX,
                           e.touches[0].clientY - e.touches[1].clientY);
      setZoom(pinch.z * (d / (pinch.d || 1)));
    }
  }, { passive: false });
  cv.addEventListener("touchend", () => { pinch = null; }, { passive: true });

  const btn = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", fn);
  };
  btn("gzin", () => setZoom(zoom * 1.5));
  btn("gzout", () => setZoom(zoom / 1.5));
  btn("greset", () => {
    lam = LAM0; phi = PHI0; sway = 0; picked = null; showPanel(null);
    spin = true; setZoom(Z0);
  });

  // The canvas takes arrow keys and +/− so it is usable without a mouse.
  cv.addEventListener("keydown", e => {
    const k = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key];
    if (k) {
      e.preventDefault(); spin = false;
      lam += k[0]; phi = Math.max(-1.3, Math.min(1.3, phi + k[1]));
      if (!running) frame(performance.now());
    } else if (e.key === "+" || e.key === "=") { e.preventDefault(); setZoom(zoom * 1.5); }
    else if (e.key === "-") { e.preventDefault(); setZoom(zoom / 1.5); }
    else if (e.key === "Escape" && picked) { picked = null; showPanel(null); }
  });

  /* ── sizing ───────────────────────────────────────────────────────────── */
  function size() {
    const b = cv.getBoundingClientRect();
    const d = Math.min(devicePixelRatio || 1, 2);
    W = b.width; H = b.height;
    cv.width = Math.max(1, Math.round(W * d)); cv.height = Math.max(1, Math.round(H * d));
    ctx.setTransform(d, 0, 0, d, 0, 0);
    cx = W / 2; cy = H / 2; baseR = Math.min(W, H) / 2 - 10;
  }

  /* ── boot ─────────────────────────────────────────────────────────────── */
  let running = false;
  (async function () {
    const J = async n => (await fetch(BASE + "data/" + n)).json();
    let apts, rts;
    try {
      [land, apts, rts, dots] = await Promise.all([J("land.json"), J("airports.json"), J("route_map.json"), J("dots.json")]);
    } catch { cv.closest("[data-globe]")?.remove(); cv.remove(); return; }

    land = land.map(ring => ring.map(p => vec(p[0], p[1])));
    dots = dots.reduce((a, _, i, d) => (i % 2 || a.push(vec(d[i], d[i + 1])), a), []);
    CLT = apts.CLT ? vec(apts.CLT[0], apts.CLT[1]) : vec(-80.943, 35.214);
    const maxF = Math.max(...rts.map(r => r.flights)) || 1;

    routes = rts.filter(r => apts[r.other_airport]).map((r, i) => {
      const a = apts[r.other_airport];
      const end = vec(a[0], a[1]);
      // Lifted off the sphere, the height scaled to the leg, so a flight path
      // reads as a flight path and not a line drawn on the map.
      const lift = 0.05 + 0.13 * Math.min(1, r.distance_miles / 2200);
      const pts = [];
      for (let k = 0; k <= 48; k++) {
        const t = k / 48, v = slerp(CLT, end, t), h = 1 + lift * Math.sin(Math.PI * t);
        pts.push([v[0] * h, v[1] * h, v[2] * h]);
      }
      return {
        code: r.other_airport, city: a[2] || r.city, flights: r.flights,
        on_time_pct: r.on_time_pct, cancel_pct: r.cancel_pct,
        avg_delay_min: r.avg_delay_min, distance_miles: r.distance_miles,
        months: r.months, weight: r.flights / maxF, rank: i, end, pts,
        period: 5200 + r.distance_miles * 2.2,
        phase: (i * 0.618) % 1,
        px: null, py: null, ax: null, ay: null,
      };
    });

    defaultTip = `${routes.length} routes &middot; drag to spin &middot; ${CTRL_WHEEL ? "+ / &minus;" : "scroll"} to zoom &middot; click a plane`;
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
      if (visible && !document.hidden && now - prev > 33) {
        prev = now;
        // It sways rather than spins: every route is on one side of the planet, and a
        // full turn would spend half its time showing an empty ocean.
        if (spin && !dragging && !picked) { sway += 0.006; lam = LAM0 + 0.32 * Math.sin(sway); }
        frame(now);
      }
      requestAnimationFrame(loop);
    })(0);
  })();
})();
