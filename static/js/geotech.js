(() => {
  "use strict";
  const SC = window.SC;
  const { state, $, INDO_MONTHS, formatNum, formatIndoDate, escapeHtml } = SC;

  function createGeotechMarkerImage(shape, fillHex) {
    const size = 40;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);

    ctx.save();
    ctx.shadowColor = "rgba(15, 23, 42, 0.45)";
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1.5;

    ctx.beginPath();
    if (shape === "square") {
      const pad = 7;
      ctx.rect(pad, pad, size - pad * 2, size - pad * 2);
    } else {
      ctx.moveTo(size / 2, 5);
      ctx.lineTo(size - 5, size - 6);
      ctx.lineTo(5, size - 6);
      ctx.closePath();
    }
    ctx.fillStyle = fillHex;
    ctx.fill();
    ctx.restore();

    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.lineJoin = "round";
    ctx.stroke();

    // Inner center dot for survey stake visual clarity
    ctx.beginPath();
    ctx.arc(size / 2, shape === "square" ? size / 2 : size * 0.62, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    return ctx.getImageData(0, 0, size, size);
  }

  function registerGeotechIcons(map) {
    const palette = {
      aman: "#16a34a",
      medium: "#eab308",
      tinggi: "#f97316",
      extreme: "#ef4444",
    };
    ["triangle", "square"].forEach((shape) => {
      Object.entries(palette).forEach(([key, color]) => {
        const name = `geo-${shape}-${key}`;
        if (!map.hasImage(name)) {
          map.addImage(name, createGeotechMarkerImage(shape, color), { pixelRatio: 2 });
        }
      });
    });
  }

  // ── GEOTECH SLOPE MONITORING STAKES (MAP, POPUP, RADIUS & TIME SERIES) ───
  function formatSignedCm(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
    const num = Number(val);
    const sign = num > 0 ? "+" : "";
    return `${sign}${num.toFixed(3)} cm`;
  }

  function formatShortIndoDate(isoStr) {
    if (!isoStr) return "-";
    const parts = String(isoStr).slice(0, 10).split("-");
    if (parts.length !== 3) return isoStr;
    const m = parseInt(parts[1], 10);
    const d = parseInt(parts[2], 10);
    const shortMonth = m >= 1 && m <= 12 ? INDO_MONTHS[m].slice(0, 3) : parts[1];
    return `${d} ${shortMonth}`;
  }

  function geotechStatusKey(cat) {
    const c = String(cat || "Aman").toLowerCase();
    if (c === "extreme") return "extreme";
    if (c === "tinggi") return "tinggi";
    if (c === "medium") return "medium";
    return "aman";
  }

  async function fetchAndRenderGeotechStakes() {
    const note = $("geotechStatusNote");
    try {
      const res = await fetch("/api/geotech/stakes");
      if (!res.ok) throw new Error("Gagal memuat patok geotech");
      const data = await res.json();
      state.geotechStakes = data.stakes || [];
      state.geotechAreas = data.areas || [];
      state.geotechBbox = data.bbox || null;

      const tabBadge = $("geotechTabCount");
      if (tabBadge) tabBadge.textContent = String(state.geotechStakes.length);

      populateGeotechAreaSelect();
      populateGeotechTsSelect();
      updateGeotechKpis();
      renderGeotechStakeList();

      if (note) {
        if (!state.geotechStakes.length) {
          note.textContent = "Belum ada data patok. Upload file .xlsx di menu Upload & Kelola → Tab 4.";
        } else {
          const areasTxt = state.geotechAreas.join(", ");
          note.textContent = `${state.geotechStakes.length} patok aktif (${areasTxt}). Klik patok di daftar atau peta untuk grafik deviasi.`;
        }
      }

      if (state.mapReady) {
        renderGeotechStakesToMap();
      }
    } catch (err) {
      if (note) note.textContent = "Gagal memuat data patok geotech.";
    }
  }

  function getFilteredGeotechStakes() {
    if (!state.geotechAreaFilter) return state.geotechStakes;
    return state.geotechStakes.filter((st) => st.area === state.geotechAreaFilter);
  }

  function populateGeotechAreaSelect() {
    const sel = $("geotechAreaSelect");
    if (!sel) return;
    const prev = state.geotechAreaFilter || "";
    sel.replaceChildren();
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = `Semua Area (${state.geotechStakes.length})`;
    sel.appendChild(allOpt);
    state.geotechAreas.forEach((area) => {
      const cnt = state.geotechStakes.filter((s) => s.area === area).length;
      const opt = document.createElement("option");
      opt.value = area;
      opt.textContent = `${area} (${cnt})`;
      sel.appendChild(opt);
    });
    sel.value = state.geotechAreas.includes(prev) ? prev : "";
    state.geotechAreaFilter = sel.value;
  }

  function updateGeotechKpis() {
    const list = getFilteredGeotechStakes();
    const safeCnt = list.filter((s) => geotechStatusKey(s.status_category) === "aman").length;
    const areaCnt = new Set(list.map((s) => s.area)).size;
    const latestDates = list.map((s) => s.latest_date).filter(Boolean).sort();
    const latestIso = latestDates.length ? latestDates[latestDates.length - 1] : null;

    if ($("kpiGeoCount")) $("kpiGeoCount").textContent = formatNum(list.length);
    if ($("kpiGeoAreas")) $("kpiGeoAreas").textContent = formatNum(areaCnt);
    if ($("kpiGeoSafe")) $("kpiGeoSafe").textContent = `${safeCnt}/${list.length}`;
    if ($("kpiGeoLatest")) $("kpiGeoLatest").textContent = latestIso ? formatIndoDate(latestIso) : "-";
  }

  function renderGeotechStakeList() {
    const box = $("geotechStakeList");
    if (!box) return;
    const list = getFilteredGeotechStakes();
    box.replaceChildren();

    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "text-muted";
      empty.textContent = "Belum ada patok monitoring.";
      box.appendChild(empty);
      return;
    }

    const activeId = state.activeGeotechHistory?.stake?.id || null;
    list.forEach((st) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `geotech-stake-item${activeId === st.id ? " is-selected" : ""}`;
      const key = geotechStatusKey(st.status_category);
      btn.innerHTML = `
        <span class="gsi-left">
          <span class="gsi-name">${escapeHtml(st.stake_name)}</span>
          <span class="gsi-area">${escapeHtml(st.area)} • ${escapeHtml(st.latest_date_indo)}</span>
        </span>
        <span class="gsi-right">
          <span class="geo-status-badge is-${key}">${escapeHtml(st.status_category)}</span>
          <span class="gsi-val">Harian ${Number(st.r_daily_cm || 0).toFixed(3)} cm</span>
        </span>
      `;
      btn.addEventListener("click", () => {
        state.map?.flyTo({ center: [st.lon, st.lat], zoom: Math.max(state.map.getZoom(), 17.5), duration: 750 });
        openGeotechStake(st.id, [st.lon, st.lat]);
      });
      box.appendChild(btn);
    });
  }

  function fitGeotechBounds() {
    if (!state.map) return;
    const list = getFilteredGeotechStakes();
    if (!list.length) return;
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    list.forEach((st) => {
      if (st.lon < minLon) minLon = st.lon;
      if (st.lon > maxLon) maxLon = st.lon;
      if (st.lat < minLat) minLat = st.lat;
      if (st.lat > maxLat) maxLat = st.lat;
    });
    if (minLon === maxLon && minLat === maxLat) {
      state.map.flyTo({ center: [minLon, minLat], zoom: 17.5, duration: 750 });
    } else {
      state.map.fitBounds([[minLon, minLat], [maxLon, maxLat]], { padding: 70, maxZoom: 18 });
    }
  }

  function renderGeotechLegend() {
    const title = $("legendTitle");
    const body = $("legendBody");
    if (!title || !body) return;
    title.textContent = "Keamanan Lereng (Harian)";
    body.innerHTML = `
      <div class="legend-cat-list">
        <div class="legend-cat-item"><span class="legend-swatch" style="background:#16a34a"></span><span>&lt; 1 cm — Aman</span></div>
        <div class="legend-cat-item"><span class="legend-swatch" style="background:#eab308"></span><span>1 – 5 cm — Medium</span></div>
        <div class="legend-cat-item"><span class="legend-swatch" style="background:#f97316"></span><span>5 – 10 cm — Tinggi</span></div>
        <div class="legend-cat-item"><span class="legend-swatch" style="background:#ef4444"></span><span>&gt; 10 cm — Extreme</span></div>
      </div>
    `;
  }

  function setDashboardViewMode(mode, shouldFit = true) {
    const nextMode = mode === "geotech" ? "geotech" : "sc";
    state.viewMode = nextMode;

    // 1. Update switcher buttons
    document.querySelectorAll("[data-view-mode]").forEach((btn) => {
      const active = btn.dataset.viewMode === nextMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });

    // 2. Toggle mode-specific sidebar sections & controls
    document.querySelectorAll("[data-view-only]").forEach((el) => {
      el.classList.toggle("hidden", el.dataset.viewOnly !== nextMode);
    });

    // 3. Update search bar & map section header
    const searchInput = $("quickSearchInput");
    if (searchInput) {
      searchInput.placeholder =
        nextMode === "geotech"
          ? "Cari & lompat ke nama patok (contoh: HNM-01, MGSP-01)..."
          : "Cari & lompat ke ID titik (contoh: SC162563)...";
      searchInput.value = "";
      $("btnClearQuickSearch")?.classList.add("hidden");
      $("quickSearchDropdown")?.classList.add("hidden");
    }
    const displayTitle = $("mapDisplaySectionTitle");
    if (displayTitle) {
      displayTitle.textContent = nextMode === "geotech" ? "Basemap Peta" : "Tampilan Peta & Label ID";
    }

    // 4. Close popups & mode-specific overlays when switching
    if (state.popup) {
      state.popup.remove();
      state.popup = null;
    }
    if (nextMode === "sc") {
      $("geotechTsPanel")?.classList.add("hidden");
    }

    // 5. Toggle MapLibre layers cleanly so SC & Geotech never overlap
    if (state.mapReady && state.map) {
      const isSc = nextMode === "sc";
      if (state.map.getLayer("survey-circles")) {
        state.map.setLayoutProperty("survey-circles", "visibility", isSc ? "visible" : "none");
      }
      if (isSc) {
        SC.applyLabelMode();
      } else if (state.map.getLayer("survey-labels")) {
        state.map.setLayoutProperty("survey-labels", "visibility", "none");
      }
      updateGeotechLayerStyle();
    }

    // 6. Update floating legend & fit map bounds
    if (nextMode === "geotech") {
      updateGeotechKpis();
      renderGeotechStakeList();
      renderGeotechLegend();
      if (shouldFit) fitGeotechBounds();
    } else {
      SC.applyColorMode();
      if (shouldFit && state.pointsData) {
        SC.renderPointsToMap(state.pointsData, true);
      }
    }
  }

  function populateGeotechTsSelect() {
    const sel = $("geotechTsSelect");
    if (!sel) return;
    const prev = sel.value;
    sel.replaceChildren();
    state.geotechStakes.forEach((st) => {
      const opt = document.createElement("option");
      opt.value = String(st.id);
      opt.textContent = `${st.stake_name} (${st.area})`;
      sel.appendChild(opt);
    });
    if (prev && state.geotechStakes.some((s) => String(s.id) === prev)) {
      sel.value = prev;
    }
  }

  function renderGeotechStakesToMap() {
    if (!state.mapReady || !state.map) return;
    const src = state.map.getSource("geotech-stakes");
    if (!src) return;

    const list = getFilteredGeotechStakes();
    const features = list.map((st) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [st.lon, st.lat] },
      properties: {
        id: st.id,
        stake_name: st.stake_name,
        area: st.area,
        status_category: st.status_category,
        status_key: geotechStatusKey(st.status_category),
        r_daily_cm: st.r_daily_cm,
        r_base_cm: st.r_base_cm,
      },
    }));

    src.setData({ type: "FeatureCollection", features });
    updateGeotechLayerStyle();
  }

  function updateGeotechLayerStyle() {
    if (!state.mapReady || !state.map) return;
    const vis = state.viewMode === "geotech" ? "visible" : "none";
    if (state.map.getLayer("geotech-markers")) {
      state.map.setLayoutProperty("geotech-markers", "visibility", vis);
      state.map.setLayoutProperty("geotech-markers", "icon-image", [
        "concat",
        `geo-${state.geotechShape}-`,
        ["get", "status_key"],
      ]);
    }
    if (state.map.getLayer("geotech-labels")) {
      state.map.setLayoutProperty("geotech-labels", "visibility", vis);
    }
  }

  function buildGeotechRadiusSvg(stake, readings, activeIdx = -1) {
    const W = 236;
    const H = 214;
    const padL = 32;
    const padR = 12;
    const padT = 10;
    const padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const side = Math.min(plotW, plotH);
    const ox = padL + (plotW - side) / 2;
    const oy = padT + (plotH - side) / 2;
    const cx = ox + side / 2;
    const cy = oy + side / 2;

    const safetyR = Number(stake.safety_radius_cm || 10);
    let maxAbs = Math.max(15, safetyR * 1.5);
    readings.forEach((r) => {
      maxAbs = Math.max(maxAbs, Math.abs(r.dx_base_cm || 0), Math.abs(r.dy_base_cm || 0));
    });
    // Round up to clean step of 5 cm
    const limit = Math.ceil(maxAbs / 5) * 5;
    const scale = (side / 2) / limit;
    const toX = (xCm) => cx + xCm * scale;
    const toY = (yCm) => cy - yCm * scale;

    // Grid lines every 5 cm (or limit/3)
    const step = limit <= 15 ? 5 : limit <= 30 ? 10 : Math.ceil(limit / 3 / 5) * 5;
    const gridLines = [];
    const tickLabels = [];
    for (let v = -limit; v <= limit; v += step) {
      const gx = toX(v);
      const gy = toY(v);
      const isZero = v === 0;
      const stroke = isZero ? "var(--text)" : "var(--border-strong)";
      const sw = isZero ? "1.6" : "0.7";
      const op = isZero ? "0.9" : "0.55";
      gridLines.push(
        `<line x1="${gx.toFixed(1)}" y1="${oy.toFixed(1)}" x2="${gx.toFixed(1)}" y2="${(oy + side).toFixed(1)}" stroke="${stroke}" stroke-width="${sw}" opacity="${op}" />`
      );
      gridLines.push(
        `<line x1="${ox.toFixed(1)}" y1="${gy.toFixed(1)}" x2="${(ox + side).toFixed(1)}" y2="${gy.toFixed(1)}" stroke="${stroke}" stroke-width="${sw}" opacity="${op}" />`
      );
      if (!isZero) {
        const lbl = v < 0 ? `(${Math.abs(v).toFixed(0)})` : `${v.toFixed(0)}`;
        tickLabels.push(
          `<text x="${gx.toFixed(1)}" y="${(cy + 12).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="var(--text-3)">${lbl}</text>`
        );
        tickLabels.push(
          `<text x="${(cx - 4).toFixed(1)}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-size="8.5" fill="var(--text-3)">${lbl}</text>`
        );
      }
    }

    // Trajectory polyline starting from (0,0) -> each reading
    const pts = [{ x: 0, y: 0, dt: "Base" }];
    readings.forEach((r) => {
      pts.push({ x: Number(r.dx_base_cm || 0), y: Number(r.dy_base_cm || 0), dt: r.obs_date });
    });
    const polyStr = pts.map((p) => `${toX(p.x).toFixed(1)},${toY(p.y).toFixed(1)}`).join(" ");
    const dots = pts
      .slice(1)
      .map((p, idx) => {
        const isActive = idx === activeIdx;
        const isLast = idx === pts.length - 2;
        const r = isActive ? 4.4 : isLast ? 3.5 : 2.2;
        const fill = isActive ? "#0284c7" : "#ef4444";
        return `<circle cx="${toX(p.x).toFixed(1)}" cy="${toY(p.y).toFixed(1)}" r="${r}" fill="${fill}" stroke="#ffffff" stroke-width="${isActive ? 1.4 : 0.9}"><title>${escapeHtml(p.dt)}: X=${p.x.toFixed(3)} cm, Y=${p.y.toFixed(3)} cm</title></circle>`;
      })
      .join("");

    const rPx = safetyR * scale;
    return `
      <svg class="geo-radius-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Grafik Radius Pergeseran ${escapeHtml(stake.stake_name)}">
        <defs>
          <marker id="geoArrowRed" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#ef4444" />
          </marker>
        </defs>
        <rect x="${ox.toFixed(1)}" y="${oy.toFixed(1)}" width="${side.toFixed(1)}" height="${side.toFixed(1)}" fill="var(--surf)" stroke="var(--border-strong)" stroke-width="1" />
        ${gridLines.join("")}
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rPx.toFixed(1)}" fill="rgba(22, 163, 74, 0.06)" stroke="#16a34a" stroke-width="2.2" />
        ${pts.length > 1 ? `<polyline points="${polyStr}" fill="none" stroke="#ef4444" stroke-width="1.6" stroke-dasharray="2.5 2.5" marker-end="url(#geoArrowRed)" />` : ""}
        ${dots}
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.6" fill="#0284c7" stroke="#ffffff" stroke-width="1.2"><title>Center Point (Base: 0, 0)</title></circle>
        ${tickLabels.join("")}
        <text x="${(ox + side / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text-2)">x (cm)</text>
        <text x="11" y="${(oy + side / 2).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text-2)" transform="rotate(-90 11 ${(oy + side / 2).toFixed(1)})">y (cm)</text>
      </svg>
    `;
  }

  function buildGeotechTimeSeriesSvg(stake, readings, mode, activeIdx = -1) {
    const W = 368;
    const H = 162;
    const padL = 38;
    const padR = 14;
    const padT = 14;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    if (!readings || !readings.length) {
      return `<div class="text-muted">Belum ada data pengukuran harian untuk patok ini.</div>`;
    }

    const safetyR = Number(stake.safety_radius_cm || 10);
    const n = readings.length;
    const xAt = (i) => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);

    let minV = 0;
    let maxV = safetyR * 1.15;
    if (mode === "radius") {
      readings.forEach((r) => {
        maxV = Math.max(maxV, Number(r.r_base_cm || 0) * 1.15);
      });
      maxV = Math.max(2, Math.ceil(maxV / 2) * 2);
    } else {
      minV = -2;
      maxV = 2;
      readings.forEach((r) => {
        ["dx_base_cm", "dy_base_cm", "dz_base_cm"].forEach((k) => {
          if (r[k] !== null && r[k] !== undefined) {
            minV = Math.min(minV, Number(r[k]));
            maxV = Math.max(maxV, Number(r[k]));
          }
        });
      });
      const pad = Math.max(1, (maxV - minV) * 0.15);
      minV = Math.floor(minV - pad);
      maxV = Math.ceil(maxV + pad);
    }

    const span = Math.max(0.01, maxV - minV);
    const yAt = (v) => padT + plotH - ((v - minV) / span) * plotH;

    // Horizontal gridlines (4 ticks)
    const grid = [];
    for (let t = 0; t <= 4; t++) {
      const v = minV + (span * t) / 4;
      const y = yAt(v);
      grid.push(
        `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="0.8" />`
      );
      grid.push(
        `<text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="8.5" fill="var(--muted)">${v.toFixed(1)}</text>`
      );
    }

    // X-axis date labels (at most 5 evenly spaced)
    const xLabels = [];
    const maxTicks = Math.min(n, 5);
    const shownIdx = new Set();
    for (let k = 0; k < maxTicks; k++) {
      const idx = maxTicks === 1 ? 0 : Math.round((k * (n - 1)) / (maxTicks - 1));
      if (shownIdx.has(idx)) continue;
      shownIdx.add(idx);
      const dt = String(readings[idx].obs_date || "");
      const shortDt = dt.length >= 10 ? `${dt.slice(8, 10)}/${dt.slice(5, 7)}` : dt;
      xLabels.push(
        `<text x="${xAt(idx).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="8.5" fill="var(--muted)">${escapeHtml(shortDt)}</text>`
      );
    }

    let seriesMarkup = "";
    if (mode === "radius") {
      const pts = readings.map((r, i) => `${xAt(i).toFixed(1)},${yAt(Number(r.r_base_cm || 0)).toFixed(1)}`);
      const areaPts = `${xAt(0).toFixed(1)},${yAt(0).toFixed(1)} ${pts.join(" ")} ${xAt(n - 1).toFixed(1)},${yAt(0).toFixed(1)}`;
      const ySafe = yAt(safetyR);
      const dots = readings
        .map((r, i) => {
          const val = Number(r.r_base_cm || 0);
          const col = val > safetyR ? "#ef4444" : "#0284c7";
          const isAct = i === activeIdx;
          const prevLbl = i > 0 ? formatShortIndoDate(readings[i - 1].obs_date) : "Base";
          const currLbl = formatShortIndoDate(r.obs_date);
          const tip = `${currLbl} → Base: ${val.toFixed(3)} cm | Harian (${currLbl} → ${prevLbl}): ${Number(r.r_daily_cm || 0).toFixed(3)} cm`;
          return (
            (isAct ? `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(val).toFixed(1)}" r="6.5" fill="rgba(2,132,199,0.22)" stroke="#0284c7" stroke-width="1.2" />` : "") +
            `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(val).toFixed(1)}" r="${isAct ? 4.0 : 3.2}" fill="${col}" stroke="#ffffff" stroke-width="1" />` +
            `<circle class="geo-ts-hit" data-geo-ts-idx="${i}" cx="${xAt(i).toFixed(1)}" cy="${yAt(val).toFixed(1)}" r="10" fill="transparent"><title>${escapeHtml(tip)}</title></circle>`
          );
        })
        .join("");
      seriesMarkup = `
        <line x1="${padL}" y1="${ySafe.toFixed(1)}" x2="${W - padR}" y2="${ySafe.toFixed(1)}" stroke="#16a34a" stroke-width="1.3" stroke-dasharray="4 3" />
        <text x="${W - padR - 2}" y="${(ySafe - 3).toFixed(1)}" text-anchor="end" font-size="8.5" font-weight="700" fill="#16a34a">Safety ${safetyR} cm</text>
        <polygon points="${areaPts}" fill="rgba(2, 132, 199, 0.12)" />
        <polyline points="${pts.join(" ")}" fill="none" stroke="#0284c7" stroke-width="2" />
        ${dots}
      `;
    } else {
      const yZero = yAt(0);
      const defs = [
        { key: "dx_base_cm", label: "ΔX", color: "#0284c7" },
        { key: "dy_base_cm", label: "ΔY", color: "#ef4444" },
        { key: "dz_base_cm", label: "ΔZ", color: "#8b5cf6" },
      ];
      const lines = defs
        .map((d) => {
          const valid = readings
            .map((r, i) => ({ i, v: r[d.key], dt: r.date_indo }))
            .filter((p) => p.v !== null && p.v !== undefined);
          if (!valid.length) return "";
          const pts = valid.map((p) => `${xAt(p.i).toFixed(1)},${yAt(Number(p.v)).toFixed(1)}`).join(" ");
          const dots = valid
            .map(
              (p) =>
                `<circle cx="${xAt(p.i).toFixed(1)}" cy="${yAt(Number(p.v)).toFixed(1)}" r="2.6" fill="${d.color}"><title>${escapeHtml(p.dt)}: ${d.label}=${Number(p.v).toFixed(3)} cm</title></circle>`
            )
            .join("");
          return `<polyline points="${pts}" fill="none" stroke="${d.color}" stroke-width="1.8" />${dots}`;
        })
        .join("");
      const hitColumns = readings
        .map((r, i) => {
          const prevLbl = i > 0 ? formatShortIndoDate(readings[i - 1].obs_date) : "Base";
          const currLbl = formatShortIndoDate(r.obs_date);
          const tip = `${currLbl} → Base: ΔX=${formatSignedCm(r.dx_base_cm)}, ΔY=${formatSignedCm(r.dy_base_cm)}, ΔZ=${formatSignedCm(r.dz_base_cm)} | Harian (${currLbl} → ${prevLbl}): ${Number(r.r_daily_cm || 0).toFixed(3)} cm`;
          return (
            (i === activeIdx
              ? `<line x1="${xAt(i).toFixed(1)}" y1="${padT}" x2="${xAt(i).toFixed(1)}" y2="${padT + plotH}" stroke="var(--accent)" stroke-width="1.1" stroke-dasharray="2 2" opacity="0.7" />`
              : "") +
            `<rect class="geo-ts-hit" data-geo-ts-idx="${i}" x="${(xAt(i) - 10).toFixed(1)}" y="${padT}" width="20" height="${plotH}" fill="transparent"><title>${escapeHtml(tip)}</title></rect>`
          );
        })
        .join("");
      seriesMarkup = `
        <line x1="${padL}" y1="${yZero.toFixed(1)}" x2="${W - padR}" y2="${yZero.toFixed(1)}" stroke="var(--text-3)" stroke-width="1" stroke-dasharray="3 3" opacity="0.7" />
        ${lines}
        ${hitColumns}
      `;
    }

    return `
      <svg class="geotech-ts-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Time Series Deviasi Base ${escapeHtml(stake.stake_name)}">
        ${grid.join("")}
        ${seriesMarkup}
        ${xLabels.join("")}
      </svg>
    `;
  }

  function renderGeotechTimeSeriesPanel(history) {
    const panel = $("geotechTsPanel");
    if (!panel || !history || !history.stake) return;
    state.activeGeotechHistory = history;
    renderGeotechStakeList();

    const st = history.stake;
    const readings = history.readings || [];
    const activeIdx =
      readings.length > 0
        ? state.selectedGeotechReadingIdx !== null && state.selectedGeotechReadingIdx < readings.length
          ? state.selectedGeotechReadingIdx
          : readings.length - 1
        : -1;
    const curr = activeIdx >= 0 ? readings[activeIdx] : st.latest;
    const prev = activeIdx > 0 ? readings[activeIdx - 1] : null;
    const currShort = curr ? formatShortIndoDate(curr.obs_date) : "-";
    const prevLabel = prev ? formatShortIndoDate(prev.obs_date) : "Base";
    const dailyCompare = curr ? `${currShort} → ${prevLabel}` : "-";
    const baseCompare = curr ? `${currShort} → Base` : "-";

    panel.classList.remove("hidden");
    if ($("geotechTsTitle")) $("geotechTsTitle").textContent = `${st.stake_name} — Monitoring Geotech`;
    $("geotechTsSub").textContent = `${st.area} • ${readings.length} hari • Dipilih: ${curr ? curr.date_indo : "-"}`;

    const sel = $("geotechTsSelect");
    if (sel) sel.value = String(st.id);

    const badge = $("geotechTsBadge");
    if (badge) {
      const cat = curr ? curr.status_category : "Aman";
      const key = geotechStatusKey(cat);
      badge.textContent = cat;
      badge.className = `geo-status-badge is-${key}`;
    }

    // 1. Base Coordinates + Daily & Base Deviation Cards (with explicit comparison dates)
    const detailWrap = $("geotechDetailWrap");
    if (detailWrap) {
      detailWrap.innerHTML = `
        <table class="popup-table">
          <tr><td>Base X (Easting)</td><td>${formatNum(st.base_x, 3)} m</td></tr>
          <tr><td>Base Y (Northing)</td><td>${formatNum(st.base_y, 3)} m</td></tr>
          <tr><td>Base Z (Elevasi)</td><td>${st.base_z !== null ? formatNum(st.base_z, 3) + " mdpl" : "-"}</td></tr>
        </table>
        <div class="geo-dev-grid">
          <div class="geo-dev-card">
            <div class="geo-dev-title">Deviasi Harian</div>
            <div class="geo-dev-sub">${escapeHtml(dailyCompare)}</div>
            <div class="geo-dev-row"><span>&Delta;X</span><strong>${curr ? formatSignedCm(curr.dx_daily_cm) : "-"}</strong></div>
            <div class="geo-dev-row"><span>&Delta;Y</span><strong>${curr ? formatSignedCm(curr.dy_daily_cm) : "-"}</strong></div>
            <div class="geo-dev-row"><span>&Delta;Z</span><strong>${curr ? formatSignedCm(curr.dz_daily_cm) : "-"}</strong></div>
            <div class="geo-dev-row geo-dev-total"><span>Resultan XY</span><strong>${curr ? Number(curr.r_daily_cm).toFixed(3) + " cm" : "-"}</strong></div>
          </div>
          <div class="geo-dev-card">
            <div class="geo-dev-title">Deviasi dari Base</div>
            <div class="geo-dev-sub">${escapeHtml(baseCompare)}</div>
            <div class="geo-dev-row"><span>&Delta;X</span><strong>${curr ? formatSignedCm(curr.dx_base_cm) : "-"}</strong></div>
            <div class="geo-dev-row"><span>&Delta;Y</span><strong>${curr ? formatSignedCm(curr.dy_base_cm) : "-"}</strong></div>
            <div class="geo-dev-row"><span>&Delta;Z</span><strong>${curr ? formatSignedCm(curr.dz_base_cm) : "-"}</strong></div>
            <div class="geo-dev-row geo-dev-total"><span>Radius XY</span><strong>${curr ? Number(curr.r_base_cm).toFixed(3) + " cm" : "-"}</strong></div>
          </div>
        </div>
      `;
    }

    // 2. Time-Series Chart (clickable date points)
    const chartWrap = $("geotechTsChartWrap");
    chartWrap.innerHTML = buildGeotechTimeSeriesSvg(st, readings, state.geotechTsMode, activeIdx);
    chartWrap.querySelectorAll("[data-geo-ts-idx]").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedGeotechReadingIdx = Number(el.dataset.geoTsIdx);
        renderGeotechTimeSeriesPanel(history);
      });
    });

    const footer = $("geotechTsFooter");
    if (footer) {
      if (state.geotechTsMode === "radius") {
        const rBase = curr ? `${Number(curr.r_base_cm).toFixed(3)} cm` : "-";
        const rDaily = curr ? `${Number(curr.r_daily_cm).toFixed(3)} cm` : "-";
        footer.innerHTML =
          `<div class="geotech-ts-caption-row">` +
          `<span>Base (${escapeHtml(baseCompare)}): <strong>${escapeHtml(rBase)}</strong></span>` +
          `<span>Harian (${escapeHtml(dailyCompare)}): <strong>${escapeHtml(rDaily)}</strong></span>` +
          `</div>` +
          `<div class="geotech-ts-hint">Klik titik tanggal pada grafik untuk memeriksa deviasi hari lain.</div>`;
      } else {
        footer.innerHTML =
          `<div class="geotech-ts-caption-row">` +
          `<span style="color:#0284c7;font-weight:700;">&#9644; &Delta;X</span>` +
          `<span style="color:#ef4444;font-weight:700;">&#9644; &Delta;Y</span>` +
          `<span style="color:#8b5cf6;font-weight:700;">&#9644; &Delta;Z</span>` +
          `<span>${escapeHtml(baseCompare)}</span>` +
          `</div>` +
          `<div class="geotech-ts-hint">Harian (${escapeHtml(dailyCompare)}): <strong>${curr ? Number(curr.r_daily_cm).toFixed(3) + " cm" : "-"}</strong> • Klik titik grafik untuk ganti tanggal.</div>`;
      }
    }

    // 3. Radius Target Chart (XY + Safety Radius 10 cm + date-range & active comparison caption)
    const radiusWrap = $("geotechRadiusWrap");
    if (radiusWrap) {
      const radiusStatus = curr
        ? curr.within_safety_radius
          ? `<span style="color:#16a34a;font-weight:700;">Dalam Safety Radius</span>`
          : `<span style="color:#dc2626;font-weight:700;">Melewati Safety Radius!</span>`
        : "-";
      const firstShort = readings.length ? formatShortIndoDate(readings[0].obs_date) : "-";
      const lastShort = readings.length ? formatShortIndoDate(readings[readings.length - 1].obs_date) : "-";
      const radiusCaption = curr
        ? `Jejak: Base (0,0) → ${escapeHtml(firstShort)} s/d ${escapeHtml(lastShort)}<br/>` +
          `<strong>${escapeHtml(baseCompare)}</strong>: &Delta;X ${formatSignedCm(curr.dx_base_cm)}, &Delta;Y ${formatSignedCm(curr.dy_base_cm)} (Radius <strong>${Number(curr.r_base_cm).toFixed(3)} cm</strong>) • ` +
          `<strong>${escapeHtml(dailyCompare)}</strong>: <strong>${Number(curr.r_daily_cm).toFixed(3)} cm</strong>`
        : "";
      radiusWrap.innerHTML = `
        <div class="geo-radius-head">
          <span>Grafik Radius Pergeseran (${escapeHtml(st.stake_name)})</span>
          <span>${radiusStatus}</span>
        </div>
        ${buildGeotechRadiusSvg(st, readings, activeIdx)}
        <div class="geo-radius-legend">
          <span class="geo-rl-item"><i class="geo-rl-line-red"></i>${escapeHtml(st.stake_name)}</span>
          <span class="geo-rl-item"><i class="geo-rl-dot-blue"></i>Center / Dipilih</span>
          <span class="geo-rl-item"><i class="geo-rl-line-green"></i>Safety Radius (${st.safety_radius_cm} cm)</span>
        </div>
        ${radiusCaption ? `<div class="geo-radius-caption">${radiusCaption}</div>` : ""}
      `;
    }
  }

  async function openGeotechStake(stakeId, coords) {
    try {
      const res = await fetch(`/api/geotech/stakes/${stakeId}/history`);
      if (!res.ok) return;
      const history = await res.json();
      const st = history.stake;
      const latest = st.latest;
      state.selectedGeotechReadingIdx = null;

      renderGeotechTimeSeriesPanel(history);

      // Show a compact non-obtrusive mini marker popup on the map; full details live in the right inspector panel
      const cat = latest ? latest.status_category : "Aman";
      const key = geotechStatusKey(cat);
      const miniHtml = `
        <div class="geo-mini-popup">
          <div class="geo-mini-head">
            <span class="geo-mini-name">${escapeHtml(st.stake_name)}</span>
            <span class="geo-status-badge is-${key}">${escapeHtml(cat)}</span>
          </div>
          <div class="geo-mini-sub">
            Harian: <strong>${latest ? Number(latest.r_daily_cm).toFixed(3) + " cm" : "-"}</strong> •
            Base: <strong>${latest ? Number(latest.r_base_cm).toFixed(3) + " cm" : "-"}</strong>
          </div>
        </div>
      `;

      const targetCoords = coords || [st.lon, st.lat];
      if (state.popup) state.popup.remove();
      state.popup = new maplibregl.Popup({ closeButton: true, maxWidth: "250px", offset: 14 })
        .setLngLat(targetCoords)
        .setHTML(miniHtml)
        .addTo(state.map);
    } catch (_) {
      // Ignore transient network errors
    }
  }

  function setupGeotechPanelDrag() {
    const panel = $("geotechTsPanel");
    const handle = $("geotechTsDragHandle");
    const stage = document.querySelector(".map-stage");
    if (!panel || !handle || !stage) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handle.addEventListener("pointerdown", (e) => {
      if (e.target.closest("select, button, input")) return;
      dragging = true;
      const panelRect = panel.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      origLeft = panelRect.left - stageRect.left;
      origTop = panelRect.top - stageRect.top;
      startX = e.clientX;
      startY = e.clientY;
      panel.style.left = `${origLeft}px`;
      panel.style.top = `${origTop}px`;
      panel.style.right = "auto";
      handle.setPointerCapture?.(e.pointerId);
    });

    handle.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const stageRect = stage.getBoundingClientRect();
      const maxLeft = Math.max(8, stageRect.width - panel.offsetWidth - 8);
      const maxTop = Math.max(8, stageRect.height - 60);
      const nextLeft = Math.min(maxLeft, Math.max(8, origLeft + (e.clientX - startX)));
      const nextTop = Math.min(maxTop, Math.max(8, origTop + (e.clientY - startY)));
      panel.style.left = `${nextLeft}px`;
      panel.style.top = `${nextTop}px`;
    });

    const endDrag = () => {
      dragging = false;
    };
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
  }

  function setupGeotechControls() {
    // Primary View Mode Switcher (Sample Check SC vs Patok Geotech)
    document.querySelectorAll("[data-view-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setDashboardViewMode(btn.dataset.viewMode, true);
      });
    });

    // Geotech Slope Monitoring Controls
    $("geotechAreaSelect")?.addEventListener("change", (e) => {
      state.geotechAreaFilter = e.target.value;
      updateGeotechKpis();
      renderGeotechStakeList();
      renderGeotechStakesToMap();
      fitGeotechBounds();
    });
    $("geotechShapeSelect")?.addEventListener("change", (e) => {
      state.geotechShape = e.target.value === "square" ? "square" : "triangle";
      updateGeotechLayerStyle();
    });
    $("btnGeotechFocus")?.addEventListener("click", () => {
      fitGeotechBounds();
    });
    $("btnCloseGeotechTs")?.addEventListener("click", () => {
      const panel = $("geotechTsPanel");
      if (panel) {
        panel.classList.add("hidden");
        panel.style.left = "";
        panel.style.top = "";
        panel.style.right = "";
      }
    });
    setupGeotechPanelDrag();
    $("geotechTsSelect")?.addEventListener("change", (e) => {
      const sid = Number(e.target.value);
      const st = state.geotechStakes.find((s) => s.id === sid);
      if (st) {
        state.map?.flyTo({ center: [st.lon, st.lat], zoom: Math.max(state.map.getZoom(), 17), duration: 750 });
        openGeotechStake(sid, [st.lon, st.lat]);
      }
    });
    document.querySelectorAll("[data-ts-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.geotechTsMode = btn.dataset.tsMode === "components" ? "components" : "radius";
        document.querySelectorAll("[data-ts-mode]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        if (state.activeGeotechHistory) {
          renderGeotechTimeSeriesPanel(state.activeGeotechHistory);
        }
      });
    });
  }

  Object.assign(SC, {
    registerGeotechIcons,
    fetchAndRenderGeotechStakes,
    renderGeotechStakesToMap,
    setDashboardViewMode,
    fitGeotechBounds,
    openGeotechStake,
    setupGeotechControls,
  });
})();
