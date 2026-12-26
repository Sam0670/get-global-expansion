// Rotating globe drawn with D3 (orthographic projection, SVG).
// createGlobe(container, { fillFor, pins, onCountry, onPin, tooltipFor, labelFor })
// Zoom: mouse wheel, touchpad / touch pinch, or the + and − buttons. The closer in, the more each
// country's label says: labelFor(feature, level) gives { name, lines } for level 1 (name), 2 and 3.
(function () {
  const land = topojson.feature(WORLD, WORLD.objects.countries).features;
  const graticule = d3.geoGraticule10();
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Rotation is kept between re-renders (e.g. when the language changes).
  let rotation = [20, -15, 0];
  let zoom = 1;
  const MIN_ZOOM = 1, MAX_ZOOM = 10;
  // Where to put a country's label: the centre of its largest piece (France, not French Guiana).
  const anchors = new Map();
  function anchorOf(f) {
    if (!anchors.has(f)) {
      let g = f.geometry;
      if (g && g.type === "MultiPolygon") {
        const parts = g.coordinates.map(c => ({ type: "Polygon", coordinates: c }));
        g = parts.reduce((a, b) => d3.geoArea(b) > d3.geoArea(a) ? b : a);
      }
      anchors.set(f, g ? d3.geoCentroid(g) : [0, 0]);
    }
    return anchors.get(f);
  }

  window.createGlobe = function (container, opts) {
    const DEG_PER_SEC = 4;            // slow spin
    const RESUME_AFTER_MS = 2500;     // pause after user interaction
    let width = 0, size = 0;
    let paused = reduceMotion;
    let resumeTimer = null;
    let animating = null;             // fly-to transition
    let dragging = false;

    const svg = d3.select(container).append("svg").attr("class", "globe-svg").attr("role", "img");
    const defs = svg.append("defs");
    const grad = defs.append("radialGradient").attr("id", "ocean").attr("cx", "38%").attr("cy", "32%").attr("r", "75%");
    grad.append("stop").attr("offset", "0%").attr("stop-color", "#1f3a63");
    grad.append("stop").attr("offset", "100%").attr("stop-color", "#0a1628");
    const glow = defs.append("radialGradient").attr("id", "glow").attr("r", "50%");
    glow.append("stop").attr("offset", "85%").attr("stop-color", "rgba(150,120,255,0.18)");
    glow.append("stop").attr("offset", "100%").attr("stop-color", "rgba(150,120,255,0)");

    const gGlow = svg.append("circle").attr("fill", "url(#glow)");
    const gSphere = svg.append("path").attr("class", "sphere").attr("fill", "url(#ocean)");
    const gGrat = svg.append("path").attr("class", "graticule");
    const gLand = svg.append("g");
    const gLabels = svg.append("g").attr("class", "glabels");
    const gPins = svg.append("g");
    const tip = d3.select(container).append("div").attr("class", "globe-tip").style("opacity", 0);

    const projection = d3.geoOrthographic().clipAngle(90).precision(0.6);
    const path = d3.geoPath(projection);

    const countries = gLand.selectAll("path").data(land).join("path")
      .attr("class", "country")
      .on("mousemove", (ev, d) => showTip(ev, opts.tooltipFor({ type: "country", feature: d })))
      .on("mouseleave", hideTip)
      .on("click", (ev, d) => { if (!dragging) opts.onCountry(d); });

    const pins = gPins.selectAll("g").data(opts.pins).join("g").attr("class", "pin")
      .on("mousemove", (ev, d) => showTip(ev, opts.tooltipFor({ type: "pin", pin: d })))
      .on("mouseleave", hideTip)
      .on("click", (ev, d) => { ev.stopPropagation(); if (!dragging) opts.onPin(d); });
    pins.append("circle").attr("class", "pin-halo").attr("r", 9);
    pins.append("circle").attr("class", "pin-dot").attr("r", 4.5).attr("fill", d => d.color);

    // Striped fill for countries where only one jurisdiction is tracked
    const hatches = {};
    function hatch(color) {
      if (!hatches[color]) {
        const id = "hatch" + Object.keys(hatches).length;
        const pat = defs.append("pattern").attr("id", id).attr("patternUnits", "userSpaceOnUse")
          .attr("width", 6).attr("height", 6).attr("patternTransform", "rotate(45)");
        pat.append("rect").attr("width", 6).attr("height", 6).attr("fill", "#2d4163");
        pat.append("rect").attr("width", 3).attr("height", 6).attr("fill", color);
        hatches[color] = `url(#${id})`;
      }
      return hatches[color];
    }
    function applyFills() {
      countries.attr("fill", d => { const f = opts.fillFor(d); return f.partial ? hatch(f.color) : f.color; })
        .attr("fill-opacity", d => opts.fillFor(d).opacity);
    }
    applyFills();

    function resize() {
      width = container.clientWidth;
      size = Math.min(width, container.clientHeight || width);
      svg.attr("viewBox", `0 0 ${width} ${size}`).attr("width", width).attr("height", size);
      projection.translate([width / 2, size / 2]).scale((size / 2 - 14) * zoom);
      gGlow.attr("cx", width / 2).attr("cy", size / 2).attr("r", (size / 2 - 14) * zoom + 20);
      draw();
    }

    function draw() {
      projection.rotate(rotation);
      gSphere.attr("d", path({ type: "Sphere" }));
      gGrat.attr("d", path(graticule));
      countries.attr("d", path);
      const centre = [-rotation[0], -rotation[1]];
      pins.each(function (d) {
        const visible = d3.geoDistance([d.lon, d.lat], centre) < Math.PI / 2 - 0.05;
        const [x, y] = projection([d.lon, d.lat]);
        d3.select(this).attr("transform", `translate(${x},${y})`).style("display", visible ? null : "none");
      });
      drawLabels(centre);
    }

    // Labels appear from 1.8× zoom; more lines at 3.5× and 6×. Bigger countries win when labels would overlap.
    const levelOf = () => zoom >= 6 ? 3 : zoom >= 3.5 ? 2 : zoom >= 1.8 ? 1 : 0;
    function drawLabels(centre) {
      const level = opts.labelFor ? levelOf() : 0;
      if (!level) { gLabels.selectAll("*").remove(); return; }
      const minArea = level === 1 ? 900 : 500;
      const cand = [];
      land.forEach(f => {
        const a = anchorOf(f);
        if (d3.geoDistance(a, centre) > Math.PI / 2 - 0.15) return;
        const area = path.area(f);
        if (area < minArea) return;
        const [x, y] = projection(a);
        if (x < 0 || y < 0 || x > width || y > size) return;
        const lab = opts.labelFor(f, level);
        if (lab) cand.push({ f, x, y, area, lab });
      });
      cand.sort((a, b) => b.area - a.area);
      const placed = [];
      const out = [];
      for (const c of cand) {
        const lines = [c.lab.name, ...(c.lab.lines || [])].filter(Boolean);
        const w = Math.max(...lines.map((l, i) => l.length * (i ? 6 : 7))) + 8, h = 15 + (lines.length - 1) * 13;
        const box = [c.x - w / 2, c.y - h / 2, c.x + w / 2, c.y + h / 2];
        if (placed.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
        placed.push(box);
        out.push({ ...c, lines, h });
      }
      const sel = gLabels.selectAll("text").data(out, d => d.f.id || d.f.properties.name)
        .join(enter => enter.append("text").attr("class", "glabel").attr("text-anchor", "middle"));
      sel.attr("transform", d => `translate(${d.x},${d.y - d.h / 2 + 10})`)
        .each(function (d) {
          const t = d3.select(this);
          const key = d.lines.join("|");
          if (this.__key === key) return;
          this.__key = key;
          t.selectAll("tspan").data(d.lines).join("tspan").attr("x", 0).attr("dy", (_, i) => i ? 13 : 0)
            .attr("class", (_, i) => i ? "glabel-sub" : "glabel-name").text(l => l);
        });
    }

    function showTip(ev, html) {
      const r = container.getBoundingClientRect();
      tip.html(html).style("opacity", 1)
        .style("left", (ev.clientX - r.left + 14) + "px").style("top", (ev.clientY - r.top + 10) + "px");
    }
    function hideTip() { tip.style("opacity", 0); }

    function pauseFor(ms) {
      paused = true;
      clearTimeout(resumeTimer);
      if (!reduceMotion && ms != null) resumeTimer = setTimeout(() => { paused = false; }, ms);
    }

    // Spin
    let last = null;
    const timer = d3.timer(t => {
      const dt = last == null ? 0 : t - last; last = t;
      if (animating || paused || dragging) return;
      rotation = [rotation[0] + DEG_PER_SEC * dt / 1000, rotation[1], rotation[2]];
      draw();
    });

    // Pause while the pointer is over the globe so it is easy to click
    svg.on("mouseenter", () => pauseFor(null)).on("mouseleave", () => { hideTip(); if (zoom <= 1.05) pauseFor(RESUME_AFTER_MS); });

    // Zoom: wheel (a touchpad pinch arrives as a wheel event too), two-finger pinch on touch screens, buttons.
    function setZoom(z) {
      zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
      projection.scale((size / 2 - 14) * zoom);
      gGlow.attr("r", (size / 2 - 14) * zoom + 20);
      container.classList.toggle("zoomed", zoom > 1.05);
      if (zoom > 1.05) pauseFor(null); else pauseFor(RESUME_AFTER_MS);
      hideTip(); draw();
    }
    svg.on("wheel", ev => {
      ev.preventDefault();
      setZoom(zoom * Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015)));
    });
    let pinch = null;
    const dist = ts => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
    svg.on("touchstart.pinch", ev => { if (ev.touches.length === 2) { pinch = { d: dist(ev.touches), z: zoom }; ev.preventDefault(); } })
      .on("touchmove.pinch", ev => { if (pinch && ev.touches.length === 2) { ev.preventDefault(); setZoom(pinch.z * dist(ev.touches) / pinch.d); } })
      .on("touchend.pinch", ev => { if (ev.touches.length < 2) pinch = null; });
    const zbox = d3.select(container).append("div").attr("class", "zoombox");
    zbox.append("button").attr("type", "button").attr("aria-label", "Zoom in").text("+").on("click", () => setZoom(zoom * 1.6));
    zbox.append("button").attr("type", "button").attr("aria-label", "Zoom out").text("−").on("click", () => setZoom(zoom / 1.6));
    zbox.append("button").attr("type", "button").attr("aria-label", "Reset").attr("class", "zreset").text("⟲").on("click", () => setZoom(1));
    container.classList.toggle("zoomed", zoom > 1.05);
    if (zoom > 1.05) paused = true;

    // Drag to rotate
    svg.call(d3.drag()
      .filter(ev => !ev.button && !(ev.touches && ev.touches.length > 1))
      .on("start", () => { dragging = false; pauseFor(null); })
      .on("drag", ev => {
        if (Math.abs(ev.dx) + Math.abs(ev.dy) > 0) dragging = true;
        const k = 75 / projection.scale();
        rotation = [rotation[0] + ev.dx * k * 3, Math.max(-75, Math.min(75, rotation[1] - ev.dy * k * 3)), 0];
        hideTip(); draw();
      })
      .on("end", () => { setTimeout(() => { dragging = false; }, 0); if (zoom <= 1.05) pauseFor(RESUME_AFTER_MS); }));

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    return {
      flyTo(lon, lat, minZoom) {
        pauseFor(zoom > 1.05 || minZoom ? null : 4000);
        if (minZoom && zoom < minZoom) {
          const z0 = zoom;
          d3.transition("zoom").duration(1100).ease(d3.easeCubicInOut).tween("zoom", () => t => setZoom(z0 + (minZoom - z0) * t));
        }
        const from = rotation.slice();
        const to = [-lon, Math.max(-60, Math.min(60, -lat)), 0];
        // shortest way round
        let dl = ((to[0] - from[0]) % 360 + 540) % 360 - 180;
        const interp = d3.interpolate(from, [from[0] + dl, to[1], 0]);
        animating = true;
        d3.transition().duration(1100).ease(d3.easeCubicInOut).tween("rotate", () => t => {
          rotation = interp(t); draw();
          if (t === 1) animating = false;
        });
      },
      select(feature) { countries.classed("selected", d => d === feature); if (feature) countries.filter(d => d === feature).raise(); },
      refresh() { applyFills(); draw(); },
      destroy() { timer.stop(); ro.disconnect(); clearTimeout(resumeTimer); container.innerHTML = ""; }
    };
  };
})();
