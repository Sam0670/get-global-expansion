// Rotating globe drawn with D3 (orthographic projection, SVG).
// createGlobe(container, { fillFor, pins, onCountry, onPin, tooltipFor })
(function () {
  const land = topojson.feature(WORLD, WORLD.objects.countries).features;
  const graticule = d3.geoGraticule10();
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Rotation is kept between re-renders (e.g. when the language changes).
  let rotation = [20, -15, 0];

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
      projection.translate([width / 2, size / 2]).scale(size / 2 - 14);
      gGlow.attr("cx", width / 2).attr("cy", size / 2).attr("r", size / 2 + 6);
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
    svg.on("mouseenter", () => pauseFor(null)).on("mouseleave", () => { hideTip(); pauseFor(RESUME_AFTER_MS); });

    // Drag to rotate
    svg.call(d3.drag()
      .on("start", () => { dragging = false; pauseFor(null); })
      .on("drag", ev => {
        if (Math.abs(ev.dx) + Math.abs(ev.dy) > 0) dragging = true;
        const k = 75 / projection.scale();
        rotation = [rotation[0] + ev.dx * k * 3, Math.max(-75, Math.min(75, rotation[1] - ev.dy * k * 3)), 0];
        hideTip(); draw();
      })
      .on("end", () => { setTimeout(() => { dragging = false; }, 0); pauseFor(RESUME_AFTER_MS); }));

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    return {
      flyTo(lon, lat) {
        pauseFor(4000);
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
      refresh() { applyFills(); },
      destroy() { timer.stop(); ro.disconnect(); clearTimeout(resumeTimer); container.innerHTML = ""; }
    };
  };
})();
