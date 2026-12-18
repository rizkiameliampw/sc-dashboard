(() => {
  "use strict";

  // ── CONSTANTS & PALETTES ──────────────────────────────────────────────────
  const DEFAULT_CENTER = [121.302, -3.861]; // Wolo, Kolaka (UTM 51S)
  const DEFAULT_ZOOM = 13.5;

  const CONTRACTOR_COLORS = {
    CNI: "#0284c7",
    GSI: "#f97316",
    BKM: "#16a34a",
    CJTP: "#8b5cf6",
    ABC: "#ec4899",
    JTP: "#eab308",
    "-": "#94a3b8",
  };

  const FALLBACK_PALETTE = [
    "#0284c7", "#f97316", "#16a34a", "#8b5cf6", "#ec4899",
    "#eab308", "#06b6d4", "#ef4444", "#14b8a6", "#6366f1",
    "#84cc16", "#d946ef", "#f43f5e", "#0ea5e9", "#a855f7",
  ];

  const BASEMAPS = {
    google_sat: {
      tiles: [
        "https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
        "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
        "https://mt2.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
        "https://mt3.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
      ],
      attribution: "Imagery &copy; Google Satellite",
      maxzoom: 19,
      darkText: false,
    },
    google_hyb: {
      tiles: [
        "https://mt0.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
        "https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
      ],
      attribution: "Imagery &copy; Google Hybrid",
      maxzoom: 19,
      darkText: false,
    },
    satellite: {
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      attribution: "Tiles &copy; Esri World Imagery",
      maxzoom: 17, // Capped at z17 so MapLibre overzooms smoothly instead of showing Esri's grey 'Map data not yet available' tile
      darkText: false,
    },
    osm: {
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      attribution: "&copy; OpenStreetMap contributors",
      maxzoom: 19,
      darkText: true,
    },
    topo: {
      tiles: ["https://a.tile.opentopomap.org/{z}/{x}/{y}.png", "https://b.tile.opentopomap.org/{z}/{x}/{y}.png"],
      attribution: "&copy; OpenTopoMap (CC-BY-SA)",
      maxzoom: 17,
      darkText: true,
    },
    light: {
      tiles: ["https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png"],
      attribution: "&copy; OpenStreetMap &copy; CARTO",
      maxzoom: 20,
      darkText: true,
    },
    dark: {
      tiles: ["https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png"],
      attribution: "&copy; OpenStreetMap &copy; CARTO",
      maxzoom: 20,
      darkText: false,
    },
  };

  const INDO_MONTHS = [
    "", "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember",
  ];

  // ── APPLICATION STATE ─────────────────────────────────────────────────────
  const state = {
    map: null,
    mapReady: false,
    popup: null,
    meta: null,
    pointsData: null,
    selectedContractors: new Set(),
    selectedLokasi: new Set(),
    orthoCatalog: { years: [], by_year: {}, layers: [] },
    activeOrthoLayer: null,
    demCatalog: { count: 0, mosaic_sig: "empty", bbox_wgs84: null, layers: [] },
    activeDemLayerId: "all",
    demHillshadeOn: false,
    dem3dOn: false,
    user: { logged_in: false, username: "", role: "" },
    selectedUploadFile: null,
    selectedAssayFile: null,
    selectedGeotechFile: null,
    adminLocations: [],
    adminAliases: [],
    selectedAdminLocs: new Set(),
    geotechStakes: [],
    geotechAreas: [],
    geotechAreaFilter: "",
    geotechBbox: null,
    geotechShape: "triangle",
    viewMode: "sc",
    activeGeotechHistory: null,
    selectedGeotechReadingIdx: null,
    geotechTsMode: "radius",
  };

  // ── HELPERS ───────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);

  function formatNum(n, digits = 0) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "-";
    return Number(n).toLocaleString("id-ID", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function formatIndoDate(isoStr) {
    if (!isoStr) return "-";
    const parts = String(isoStr).slice(0, 10).split("-");
    if (parts.length !== 3) return isoStr;
    const [y, m, d] = [ parseInt(parts[0], 10), parseInt(parts[1], 10), parseInt(parts[2], 10) ];
    if (m >= 1 && m <= 12) return `${d} ${INDO_MONTHS[m]} ${y}`;
    return isoStr;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // ── THEME (Light default, persisted Dark option with Sun/Moon slider) ────
  function applyTheme(theme) {
    const isDark = theme === "dark";
    document.documentElement.setAttribute("data-theme", theme);
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = theme;

    ["chkThemeDesktop", "chkThemeMobile"].forEach((id) => {
      const el = $(id);
      if (el) el.checked = isDark;
    });
    const label = isDark ? "Mode Gelap" : "Mode Terang";
    ["themeModeText", "themeModeTextMobile"].forEach((id) => {
      const el = $(id);
      if (el) el.textContent = label;
    });
  }

  function initTheme() {
    applyTheme(localStorage.getItem("theme") || "light");
    const onChange = (e) => {
      const next = e.target.checked ? "dark" : "light";
      localStorage.setItem("theme", next);
      applyTheme(next);
    };
    $("chkThemeDesktop")?.addEventListener("change", onChange);
    $("chkThemeMobile")?.addEventListener("change", onChange);
  }

  // ── NATIVE <dialog> HELPERS (closedby="any" + Safari fallback) ─────────────
  function openDialog(id) {
    const dlg = $(id);
    if (dlg && !dlg.open) dlg.showModal();
  }
  function closeDialog(id) {
    const dlg = $(id);
    if (dlg && dlg.open) dlg.close();
  }
  function setupDialogLightDismiss() {
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      document.querySelectorAll('dialog[closedby="any"]').forEach((dlg) => {
        dlg.addEventListener("click", (e) => {
          if (e.target !== dlg) return;
          const r = dlg.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
        });
      });
    }
  }

  // ── CLIPBOARD (HTTP-safe fallback for plain-HTTP LAN access) ───────────────
  async function copyTextSafe(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const prev = document.activeElement;
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      prev?.focus?.();
      return ok;
    }
  }

  // Approximate WGS84 Lat/Lon -> UTM Zone 51S for live mouse readout
  function latLonToUtm51S(latDeg, lonDeg) {
    const a = 6378137.0;
    const eccSq = 0.0066943799901413165;
    const k0 = 0.9996;
    const lonOrigin = (51 - 1) * 6 - 180 + 3; // 123 deg E
    const latRad = (latDeg * Math.PI) / 180.0;
    const lonRad = (lonDeg * Math.PI) / 180.0;
    const lonOriginRad = (lonOrigin * Math.PI) / 180.0;
    const eccPrimeSq = eccSq / (1.0 - eccSq);

    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const tanLat = Math.tan(latRad);

    const N = a / Math.sqrt(1.0 - eccSq * sinLat * sinLat);
    const T = tanLat * tanLat;
    const C = eccPrimeSq * cosLat * cosLat;
    const A = cosLat * (lonRad - lonOriginRad);

    const M =
      a *
      ((1 - eccSq / 4 - (3 * eccSq * eccSq) / 64 - (5 * eccSq * eccSq * eccSq) / 256) * latRad -
        ((3 * eccSq) / 8 + (3 * eccSq * eccSq) / 32 + (45 * eccSq * eccSq * eccSq) / 1024) * Math.sin(2 * latRad) +
        ((15 * eccSq * eccSq) / 256 + (45 * eccSq * eccSq * eccSq) / 1024) * Math.sin(4 * latRad));

    const easting =
      k0 *
        N *
        (A +
          ((1 - T + C) * Math.pow(A, 3)) / 6 +
          ((5 - 18 * T + T * T + 72 * C - 58 * eccPrimeSq) * Math.pow(A, 5)) / 120) +
      500000.0;

    let northing =
      k0 *
      (M +
        N *
          tanLat *
          ((A * A) / 2 +
            ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
            ((61 - 58 * T + T * T + 600 * C - 330 * eccPrimeSq) * Math.pow(A, 6)) / 720));

    if (latDeg < 0) northing += 10000000.0;
    return { x: easting, y: northing };
  }

  function setLoading(visible, text = "Memuat titik koordinat X, Y, Z...") {
    const el = $("mapLoading");
    $("mapLoadingText").textContent = text;
    el.classList.toggle("hidden", !visible);
  }

  // ── MAP INITIALIZATION (WebGL up to Zoom 22) ──────────────────────────────
  function buildInitialStyle() {
    const bm = BASEMAPS.google_sat;
    return {
      version: 8,
      glyphs: `${window.location.origin}/api/glyphs/{fontstack}/{range}.pbf`,
      sources: {
        basemap: {
          type: "raster",
          tiles: bm.tiles,
          tileSize: 256,
          maxzoom: bm.maxzoom,
          attribution: bm.attribution,
        },
        "survey-points": {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        },
        "geotech-stakes": {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        },
      },
      layers: [
        {
          id: "basemap-layer",
          type: "raster",
          source: "basemap",
          minzoom: 0,
          maxzoom: 23,
        },
        {
          id: "survey-circles",
          type: "circle",
          source: "survey-points",
          paint: {
            "circle-radius": [
              "interpolate", ["linear"], ["zoom"],
              11, 2.5,
              15, 5.5,
              19, 8.0,
              22, 10.5
            ],
            "circle-color": "#0284c7",
            "circle-stroke-width": [
              "interpolate", ["linear"], ["zoom"],
              12, 0.5,
              16, 1.3
            ],
            "circle-stroke-color": "#ffffff",
            "circle-opacity": 0.94,
          },
        },
        {
          id: "survey-labels",
          type: "symbol",
          source: "survey-points",
          minzoom: 14.2,
          layout: {
            "text-field": ["get", "fid"],
            "text-font": ["Noto Sans Bold"],
            "text-size": [
              "interpolate", ["linear"], ["zoom"],
              14.2, 10,
              18, 12,
              21, 13.5
            ],
            "text-offset": [0, 1.05],
            "text-anchor": "top",
            "text-optional": true,
            "text-padding": 2,
          },
          paint: {
            "text-color": "#ffffff",
            "text-halo-color": "rgba(15, 23, 42, 0.94)",
            "text-halo-width": 1.8,
          },
        },
        {
          id: "geotech-markers",
          type: "symbol",
          source: "geotech-stakes",
          layout: {
            visibility: "none",
            "icon-image": ["concat", "geo-triangle-", ["get", "status_key"]],
            "icon-size": [
              "interpolate", ["linear"], ["zoom"],
              10, 0.52,
              14, 0.72,
              18, 0.92,
              21, 1.08
            ],
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        },
        {
          id: "geotech-labels",
          type: "symbol",
          source: "geotech-stakes",
          minzoom: 11.5,
          layout: {
            visibility: "none",
            "text-field": ["get", "stake_name"],
            "text-font": ["Noto Sans Bold"],
            "text-size": [
              "interpolate", ["linear"], ["zoom"],
              11.5, 10.5,
              16, 12.5,
              20, 14
            ],
            "text-offset": [0, 1.35],
            "text-anchor": "top",
            "text-allow-overlap": false,
            "text-padding": 3,
          },
          paint: {
            "text-color": "#fef08a",
            "text-halo-color": "rgba(15, 23, 42, 0.96)",
            "text-halo-width": 2.0,
          },
        },
      ],
    };
  }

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

  function initMap() {
    const map = new maplibregl.Map({
      container: "mapCanvas",
      style: buildInitialStyle(),
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      maxZoom: 22,
      minZoom: 4,
      attributionControl: true,
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }), "bottom-right");

    map.on("load", () => {
      state.mapReady = true;
      registerGeotechIcons(map);
      map.on("mouseenter", "survey-circles", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "survey-circles", () => {
        map.getCanvas().style.cursor = "";
      });
      map.on("mouseenter", "geotech-markers", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "geotech-markers", () => {
        map.getCanvas().style.cursor = "";
      });
      if (state.pointsData) {
        renderPointsToMap(state.pointsData, state.viewMode === "sc");
      }
      if (state.geotechStakes.length) {
        renderGeotechStakesToMap();
      }
      setDashboardViewMode(state.viewMode, false);
    });

    map.on("mousemove", (e) => {
      const { lat, lng } = e.lngLat;
      const utm = latLonToUtm51S(lat, lng);
      $("coordUtmText").textContent = `UTM 51S: X ${utm.x.toFixed(2)} , Y ${utm.y.toFixed(2)}`;
      $("coordWgsText").textContent = `Lat/Lon: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
      $("coordZoomText").textContent = `Zoom: ${map.getZoom().toFixed(1)}`;
    });

    map.on("zoomend", () => {
      $("coordZoomText").textContent = `Zoom: ${map.getZoom().toFixed(1)}`;
    });

    map.on("click", "geotech-markers", (e) => {
      if (!e.features || !e.features.length) return;
      const feat = e.features[0];
      const sid = Number(feat.properties.id);
      const coords = feat.geometry.coordinates.slice();
      openGeotechStake(sid, coords);
    });

    map.on("click", "survey-circles", (e) => {
      if (!e.features || !e.features.length) return;
      const geoHits = map.queryRenderedFeatures(e.point, { layers: ["geotech-markers"] });
      if (geoHits && geoHits.length) return;
      showPointPopup(e.features[0]);
    });

    state.map = map;
  }

  function showPointPopup(feature) {
    const p = feature.properties;
    const coords = feature.geometry.coordinates.slice();
    const zDisplay = p.has_z ? `${Number(p.z).toFixed(3)} mdpl` : "Tidak ada (NULL)";
    const fmtPct = (has, val) => (has ? `${Number(val).toFixed(2)}%` : "-");
    const copyStr = [
      p.fid,
      `X=${Number(p.x).toFixed(3)}`,
      `Y=${Number(p.y).toFixed(3)}`,
      `Z=${p.has_z ? Number(p.z).toFixed(3) : "-"}`,
      p.has_ni ? `Ni=${Number(p.ni).toFixed(2)}%` : "",
      p.has_fe ? `Fe=${Number(p.fe).toFixed(2)}%` : "",
      p.has_mgo ? `MgO=${Number(p.mgo).toFixed(2)}%` : "",
      p.has_sio2 ? `SiO2=${Number(p.sio2).toFixed(2)}%` : "",
    ]
      .filter(Boolean)
      .join("\t");

    const assayHtml = p.has_assay
      ? `
        <div class="popup-assay-wrap">
          <div class="popup-assay-title">Kandungan Kadar Lab</div>
          <div class="popup-assay-grid">
            <div class="popup-assay-cell"><span>Ni</span><strong>${fmtPct(p.has_ni, p.ni)}</strong></div>
            <div class="popup-assay-cell"><span>Fe</span><strong>${fmtPct(p.has_fe, p.fe)}</strong></div>
            <div class="popup-assay-cell"><span>MgO</span><strong>${fmtPct(p.has_mgo, p.mgo)}</strong></div>
            <div class="popup-assay-cell"><span>SiO2</span><strong>${fmtPct(p.has_sio2, p.sio2)}</strong></div>
          </div>
        </div>`
      : `
        <div class="popup-assay-wrap">
          <div class="popup-assay-empty">Kadar Lab (Ni, Fe, MgO, SiO2): Belum tersedia</div>
        </div>`;

    const isAdmin = state.user.logged_in && state.user.role === "admin";
    const editLocHtml =
      isAdmin && p.id
        ? `
        <div class="popup-edit-row">
          <input id="popupEditLokInput" type="text" value="${escapeHtml(p.lok)}" list="adminLocDatalist" aria-label="Edit Lokasi Titik" />
          <button type="button" class="btn btn-primary btn-xs" id="btnPopupSaveLok">Simpan Lokasi</button>
        </div>`
        : "";

    const html = `
      <div class="popup-head">
        <span class="popup-id">${escapeHtml(p.fid)}</span>
        <span class="popup-badge">${escapeHtml(p.con)}</span>
      </div>
      <table class="popup-table">
        <tr><td>Lokasi</td><td id="popupLokText">${escapeHtml(p.lok)}</td></tr>
        <tr><td>X (Easting)</td><td>${formatNum(p.x, 3)} m</td></tr>
        <tr><td>Y (Northing)</td><td>${formatNum(p.y, 3)} m</td></tr>
        <tr><td>Z (Elevasi)</td><td>${escapeHtml(zDisplay)}</td></tr>
        <tr><td>Tanggal</td><td>${escapeHtml(formatIndoDate(p.dt))}</td></tr>
        <tr><td>Lat, Lon</td><td>${coords[1].toFixed(6)}, ${coords[0].toFixed(6)}</td></tr>
      </table>
      ${assayHtml}
      ${editLocHtml}
      <button type="button" class="btn btn-outline btn-xs popup-copy-btn" id="btnCopyCoordPopup">
        Salin Koordinat &amp; Kadar
      </button>
    `;

    if (state.popup) state.popup.remove();
    state.popup = new maplibregl.Popup({ closeButton: true, maxWidth: "320px" })
      .setLngLat(coords)
      .setHTML(html)
      .addTo(state.map);

    setTimeout(() => {
      const btn = $("btnCopyCoordPopup");
      if (btn) {
        btn.addEventListener("click", async () => {
          const ok = await copyTextSafe(copyStr);
          btn.textContent = ok ? "Tersalin!" : "Gagal menyalin";
        });
      }
      const saveBtn = $("btnPopupSaveLok");
      if (saveBtn) {
        saveBtn.addEventListener("click", async () => {
          const newLok = $("popupEditLokInput").value.trim().toUpperCase();
          if (!newLok) return;
          saveBtn.disabled = true;
          saveBtn.textContent = "Menyimpan...";
          try {
            const res = await fetch(`/api/points/${p.id}/lokasi`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ lokasi: newLok }),
            });
            const data = await res.json();
            if (res.ok) {
              $("popupLokText").textContent = data.lokasi;
              saveBtn.textContent = "Tersimpan!";
              await fetchFilterMetadata();
              await fetchAndRenderPoints(false);
            } else {
              alert(data.error || "Gagal mengubah lokasi.");
              saveBtn.textContent = "Simpan Lokasi";
            }
          } finally {
            saveBtn.disabled = false;
          }
        });
      }
    }, 30);
  }

  // ── DATA FETCHING & COMPACT COLUMNAR UNPACKING ────────────────────────────
  function buildFilterQueryParams() {
    const params = new URLSearchParams();
    const idVal = $("filterIdInput").value.trim();
    if (idVal) params.set("id", idVal);

    if (state.selectedContractors.size > 0) {
      params.set("contractor", Array.from(state.selectedContractors).join(","));
    }

    if (state.selectedLokasi.size > 0 && state.meta && state.selectedLokasi.size < state.meta.lokasi.length) {
      params.set("lokasi", Array.from(state.selectedLokasi).join(","));
    }

    const monthVal = $("filterMonthSelect").value;
    const dFrom = $("filterDateFrom").value;
    const dTo = $("filterDateTo").value;

    if (monthVal) {
      params.set("month", monthVal);
    } else {
      if (dFrom) params.set("date_from", dFrom);
      if (dTo) params.set("date_to", dTo);
    }

    const assayStatus = $("filterAssayStatus").value;
    if (assayStatus) params.set("assay_status", assayStatus);

    const niMin = $("filterNiMin").value.trim();
    const niMax = $("filterNiMax").value.trim();
    if (niMin !== "") params.set("ni_min", niMin);
    if (niMax !== "") params.set("ni_max", niMax);

    return params;
  }

  async function fetchFilterMetadata() {
    const res = await fetch("/api/filters");
    const meta = await res.json();
    state.meta = meta;

    $("topbarSummary").textContent =
      `${formatNum(meta.total_points)} Titik (${formatNum(meta.assay_points || 0)} berkadar) • UTM 51S • ${meta.min_date_indo} – ${meta.max_date_indo}`;

    renderContractorChips(meta.contractors || []);
    renderLokasiChecklist(meta.lokasi || []);
    renderMonthDropdown(meta.months || []);
    const dl = $("adminLocDatalist");
    if (dl) {
      dl.innerHTML = (meta.lokasi || [])
        .map((l) => `<option value="${escapeHtml(l.value)}"></option>`)
        .join("");
    }
  }

  async function fetchAndRenderPoints(fitBounds = false) {
    setLoading(true, "Memuat & memfilter titik koordinat...");
    try {
      const params = buildFilterQueryParams();
      const qs = params.toString();
      const hasAnyFilter = qs.length > 0;
      $("btnResetFilters").classList.toggle("hidden", !hasAnyFilter);

      const res = await fetch(`/api/points${qs ? "?" + qs : ""}`);
      const payload = await res.json();
      state.pointsData = payload;

      updateKpiCards(payload);
      if (state.mapReady) {
        renderPointsToMap(payload, fitBounds);
      }
    } catch (err) {
      console.error("Failed loading points:", err);
    } finally {
      setLoading(false);
    }
  }

  function updateKpiCards(payload) {
    const st = payload.stats || {};
    $("kpiCount").textContent = formatNum(payload.count);
    $("kpiAssayCount").textContent = formatNum(st.assay_count ?? 0);
    $("kpiNiAvg").textContent =
      st.ni_avg !== null && st.ni_avg !== undefined ? `${formatNum(st.ni_avg, 2)}%` : "-";
    $("kpiZRange").textContent =
      st.z_min !== null && st.z_min !== undefined && st.z_max !== null && st.z_max !== undefined
        ? `${formatNum(st.z_min, 0)} – ${formatNum(st.z_max, 0)}`
        : "-";
  }

  function unpackCompactToGeoJSON(payload) {
    const lokDict = payload.lokasi_dict || [];
    const conDict = payload.contractor_dict || [];
    const rows = payload.rows || [];
    const features = new Array(rows.length);

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      // [id, lon, lat, x, y, z, fid, lok_idx, con_idx, dt, ni, fe, mgo, sio2]
      const hasZ = r[5] !== null && r[5] !== undefined;
      const hasNi = r[10] !== null && r[10] !== undefined;
      const hasFe = r[11] !== null && r[11] !== undefined;
      const hasMgo = r[12] !== null && r[12] !== undefined;
      const hasSio2 = r[13] !== null && r[13] !== undefined;
      features[i] = {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [r[1], r[2]],
        },
        properties: {
          id: r[0],
          x: r[3],
          y: r[4],
          z: hasZ ? r[5] : -9999,
          has_z: hasZ,
          fid: r[6],
          lok: lokDict[r[7]] || "-",
          con: conDict[r[8]] || "-",
          dt: r[9] || "",
          ni: hasNi ? r[10] : -9999,
          fe: hasFe ? r[11] : -9999,
          mgo: hasMgo ? r[12] : -9999,
          sio2: hasSio2 ? r[13] : -9999,
          has_ni: hasNi,
          has_fe: hasFe,
          has_mgo: hasMgo,
          has_sio2: hasSio2,
          has_assay: hasNi || hasFe || hasMgo || hasSio2,
        },
      };
    }
    return { type: "FeatureCollection", features };
  }

  function renderPointsToMap(payload, fitBounds = false) {
    const src = state.map.getSource("survey-points");
    if (!src) return;
    const geojson = unpackCompactToGeoJSON(payload);
    src.setData(geojson);

    applyColorMode();
    applyLabelMode();

    if (fitBounds && payload.bbox && payload.count > 0) {
      const [minLon, minLat, maxLon, maxLat] = payload.bbox;
      if (Math.abs(maxLon - minLon) < 0.0001 && Math.abs(maxLat - minLat) < 0.0001) {
        state.map.flyTo({ center: [minLon, minLat], zoom: 19 });
      } else {
        state.map.fitBounds(
          [[minLon, minLat], [maxLon, maxLat]],
          { padding: 52, maxZoom: 18.5, duration: 750 }
        );
      }
    }
  }

  // ── STYLING CONTROLS (BASEMAP, COLOR RAMP, LABELS, SIZE) ──────────────────
  function applyBasemap(bmKey) {
    const bm = BASEMAPS[bmKey] || BASEMAPS.satellite;
    if (!state.map || !state.mapReady) return;

    const existing = state.map.getSource("basemap");
    if (existing) {
      if (state.map.getLayer("basemap-layer")) {
        state.map.removeLayer("basemap-layer");
      }
      state.map.removeSource("basemap");
    }

    state.map.addSource("basemap", {
      type: "raster",
      tiles: bm.tiles,
      tileSize: 256,
      maxzoom: bm.maxzoom,
      attribution: bm.attribution,
    });

    const beforeLayer = state.map.getLayer("ortho-raster-layer") ? "ortho-raster-layer" : "survey-circles";
    state.map.addLayer(
      {
        id: "basemap-layer",
        type: "raster",
        source: "basemap",
        minzoom: 0,
        maxzoom: 23,
      },
      beforeLayer
    );

    // Adjust label text contrast for light vs dark/satellite basemap
    if (bm.darkText && !state.map.getLayer("ortho-raster-layer")) {
      state.map.setPaintProperty("survey-labels", "text-color", "#0f172a");
      state.map.setPaintProperty("survey-labels", "text-halo-color", "rgba(255, 255, 255, 0.95)");
    } else {
      state.map.setPaintProperty("survey-labels", "text-color", "#ffffff");
      state.map.setPaintProperty("survey-labels", "text-halo-color", "rgba(15, 23, 42, 0.92)");
    }
  }

  function applyColorMode() {
    if (!state.mapReady || !state.pointsData) return;
    const mode = $("colorModeSelect").value;
    const stats = state.pointsData.stats || {};

    if (mode === "elevation") {
      const zMin = stats.z_min ?? 40;
      const zMax = stats.z_max ?? 260;
      const span = Math.max(zMax - zMin, 1);
      const zTop = zMin + span;
      const s1 = zMin + span * 0.2;
      const s2 = zMin + span * 0.4;
      const s3 = zMin + span * 0.6;
      const s4 = zMin + span * 0.8;

      state.map.setPaintProperty("survey-circles", "circle-color", [
        "case",
        ["!", ["get", "has_z"]],
        "#94a3b8",
        [
          "interpolate",
          ["linear"],
          ["get", "z"],
          zMin, "#2563eb",
          s1, "#06b6d4",
          s2, "#22c55e",
          s3, "#eab308",
          s4, "#f97316",
          zTop, "#dc2626",
        ],
      ]);

      $("legendTitle").textContent = "Elevasi Z (mdpl)";
      $("legendBody").innerHTML = `
        <div class="legend-ramp"></div>
        <div class="legend-ramp-labels">
          <span>${formatNum(zMin, 1)} m</span>
          <span>${formatNum((zMin + zMax) / 2, 1)} m</span>
          <span>${formatNum(zMax, 1)} m</span>
        </div>
      `;
    } else if (mode === "ni") {
      // Fixed 5 Nickel Laterite Ore Grade Classes + Gray for missing assay
      state.map.setPaintProperty("survey-circles", "circle-color", [
        "case",
        ["!", ["get", "has_ni"]],
        "#94a3b8",
        [
          "step",
          ["get", "ni"],
          "#3b82f6",
          1.1, "#22c55e",
          1.4, "#f59e0b",
          1.7, "#ef4444",
          2.0, "#a855f7",
        ],
      ]);

      $("legendTitle").textContent = "Klasifikasi Kadar Ni (%)";
      $("legendBody").innerHTML = `
        <div class="legend-cat-list">
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#a855f7"></span><span>&ge; 2,00% (Very High Grade)</span></div>
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#ef4444"></span><span>1,70 – 1,99% (High Saprolite)</span></div>
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#f59e0b"></span><span>1,40 – 1,69% (Med Saprolite)</span></div>
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#22c55e"></span><span>1,10 – 1,39% (Limonite / HPAL)</span></div>
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#3b82f6"></span><span>&lt; 1,10% (Low Grade / Waste)</span></div>
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#94a3b8"></span><span>Belum Ada Hasil Lab</span></div>
        </div>
      `;
    } else if (mode === "fe" || mode === "mgo" || mode === "sio2") {
      const labels = { fe: "Kadar Fe (%)", mgo: "Kadar MgO (%)", sio2: "Kadar SiO2 (%)" };
      const minVal = stats[`${mode}_min`] ?? 0;
      const maxVal = stats[`${mode}_max`] ?? 50;
      const span = Math.max(maxVal - minVal, 0.1);
      const topVal = minVal + span;

      state.map.setPaintProperty("survey-circles", "circle-color", [
        "case",
        ["!", ["get", `has_${mode}`]],
        "#94a3b8",
        [
          "interpolate",
          ["linear"],
          ["get", mode],
          minVal, "#2563eb",
          minVal + span * 0.25, "#06b6d4",
          minVal + span * 0.5, "#22c55e",
          minVal + span * 0.75, "#f59e0b",
          topVal, "#dc2626",
        ],
      ]);

      $("legendTitle").textContent = labels[mode];
      $("legendBody").innerHTML = `
        <div class="legend-ramp"></div>
        <div class="legend-ramp-labels">
          <span>${formatNum(minVal, 1)}%</span>
          <span>${formatNum((minVal + maxVal) / 2, 1)}%</span>
          <span>${formatNum(maxVal, 1)}%</span>
        </div>
      `;
    } else if (mode === "assay_status") {
      state.map.setPaintProperty("survey-circles", "circle-color", [
        "case",
        ["get", "has_assay"],
        "#22c55e",
        "#94a3b8",
      ]);
      $("legendTitle").textContent = "Status Data Kadar Lab";
      $("legendBody").innerHTML = `
        <div class="legend-cat-list">
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#22c55e"></span><span>Sudah Ada Kadar (${formatNum(stats.assay_count ?? 0)})</span></div>
          <div class="legend-cat-item"><span class="legend-swatch" style="background:#94a3b8"></span><span>Belum Ada Hasil Lab (${formatNum((state.pointsData.count || 0) - (stats.assay_count ?? 0))})</span></div>
        </div>
      `;
    } else if (mode === "contractor") {
      const cons = state.pointsData.contractor_dict || [];
      const matchExpr = ["match", ["get", "con"]];
      const legendItems = [];

      cons.forEach((c, idx) => {
        const color = CONTRACTOR_COLORS[c] || FALLBACK_PALETTE[idx % FALLBACK_PALETTE.length];
        matchExpr.push(c, color);
        legendItems.push(`<div class="legend-cat-item"><span class="legend-swatch" style="background:${color}"></span><span>${escapeHtml(c)}</span></div>`);
      });
      matchExpr.push("#0284c7");

      state.map.setPaintProperty("survey-circles", "circle-color", cons.length ? matchExpr : "#0284c7");
      $("legendTitle").textContent = "Kontraktor";
      $("legendBody").innerHTML = `<div class="legend-cat-list">${legendItems.join("") || "-"}</div>`;
    } else {
      const loks = state.pointsData.lokasi_dict || [];
      const matchExpr = ["match", ["get", "lok"]];
      const legendItems = [];

      loks.forEach((l, idx) => {
        const color = FALLBACK_PALETTE[idx % FALLBACK_PALETTE.length];
        matchExpr.push(l, color);
        legendItems.push(`<div class="legend-cat-item"><span class="legend-swatch" style="background:${color}"></span><span>${escapeHtml(l)}</span></div>`);
      });
      matchExpr.push("#0284c7");

      state.map.setPaintProperty("survey-circles", "circle-color", loks.length ? matchExpr : "#0284c7");
      $("legendTitle").textContent = `Lokasi (${loks.length})`;
      $("legendBody").innerHTML = `<div class="legend-cat-list">${legendItems.join("") || "-"}</div>`;
    }
  }

  function applyLabelMode() {
    if (!state.mapReady) return;
    if (state.viewMode !== "sc") {
      state.map.setLayoutProperty("survey-labels", "visibility", "none");
      return;
    }
    const mode = $("labelModeSelect").value;
    if (mode === "off") {
      state.map.setLayoutProperty("survey-labels", "visibility", "none");
    } else if (mode === "all") {
      state.map.setLayoutProperty("survey-labels", "visibility", "visible");
      state.map.setLayerZoomRange("survey-labels", 15.5, 24);
      state.map.setLayoutProperty("survey-labels", "text-allow-overlap", true);
      state.map.setLayoutProperty("survey-labels", "text-ignore-placement", true);
    } else {
      state.map.setLayoutProperty("survey-labels", "visibility", "visible");
      state.map.setLayerZoomRange("survey-labels", 14.2, 24);
      state.map.setLayoutProperty("survey-labels", "text-allow-overlap", false);
      state.map.setLayoutProperty("survey-labels", "text-ignore-placement", false);
    }
  }

  function applyPointSize(basePx) {
    if (!state.mapReady) return;
    const r = Number(basePx);
    state.map.setPaintProperty("survey-circles", "circle-radius", [
      "interpolate", ["linear"], ["zoom"],
      11, Math.max(1.8, r * 0.45),
      15, r,
      19, r * 1.45,
      22, r * 1.9
    ]);
  }

  // ── FILTER SIDEBAR RENDERERS ──────────────────────────────────────────────
  function renderContractorChips(contractors) {
    const wrap = $("contractorChips");
    wrap.replaceChildren();
    contractors.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip" + (state.selectedContractors.has(item.value) ? " active" : "");
      btn.textContent = `${item.value} (${formatNum(item.count)})`;
      btn.addEventListener("click", () => {
        if (state.selectedContractors.has(item.value)) {
          state.selectedContractors.delete(item.value);
          btn.classList.remove("active");
        } else {
          state.selectedContractors.add(item.value);
          btn.classList.add("active");
        }
        $("contractorSelectedInfo").textContent =
          state.selectedContractors.size > 0 ? `${state.selectedContractors.size} dipilih` : "Semua";
        fetchAndRenderPoints(false);
      });
      wrap.appendChild(btn);
    });
  }

  function renderLokasiChecklist(lokasiList) {
    const box = $("lokasiChecklist");
    const filterTxt = $("lokasiSearchInput").value.trim().toUpperCase();
    box.replaceChildren();

    lokasiList
      .filter((item) => !filterTxt || item.value.includes(filterTxt))
      .forEach((item) => {
        const lbl = document.createElement("label");
        lbl.className = "check-row";
        const checked = state.selectedLokasi.has(item.value) ? "checked" : "";
        lbl.innerHTML = `
          <span class="check-left">
            <input type="checkbox" value="${escapeHtml(item.value)}" ${checked} />
            <span>${escapeHtml(item.value)}</span>
          </span>
          <span class="check-count">${formatNum(item.count)}</span>
        `;
        const cb = lbl.querySelector("input");
        cb.addEventListener("change", () => {
          if (cb.checked) {
            state.selectedLokasi.add(item.value);
          } else {
            state.selectedLokasi.delete(item.value);
          }
          $("btnClearLokasi").classList.toggle("hidden", state.selectedLokasi.size === 0);
        });
        box.appendChild(lbl);
      });
  }

  function renderMonthDropdown(months) {
    const sel = $("filterMonthSelect");
    const current = sel.value;
    sel.innerHTML = `<option value="">-- Semua Bulan --</option>`;
    months.forEach((m) => {
      const [yr, mo] = m.ym.split("-");
      const label = `${INDO_MONTHS[parseInt(mo, 10)] || mo} ${yr} (${formatNum(m.count)} titik)`;
      const opt = document.createElement("option");
      opt.value = m.ym;
      opt.textContent = label;
      sel.appendChild(opt);
    });
    if (current) sel.value = current;
  }

  function resetAllFilters() {
    $("filterIdInput").value = "";
    $("filterMonthSelect").value = "";
    $("filterDateFrom").value = "";
    $("filterDateTo").value = "";
    $("filterAssayStatus").value = "";
    $("filterNiMin").value = "";
    $("filterNiMax").value = "";
    $("lokasiSearchInput").value = "";
    state.selectedContractors.clear();
    state.selectedLokasi.clear();
    $("contractorSelectedInfo").textContent = "Semua";
    $("btnClearLokasi").classList.add("hidden");
    if (state.meta) {
      renderContractorChips(state.meta.contractors || []);
      renderLokasiChecklist(state.meta.lokasi || []);
    }
    fetchAndRenderPoints(true);
  }

  // ── HISTORICAL WEEKLY ORTHOPHOTO ([YYYY] + [Week 1-52] + GO) ──────────────
  async function loadOrthoCatalog() {
    try {
      const res = await fetch("/api/ortho/layers");
      const catalog = await res.json();
      state.orthoCatalog = catalog;

      const yearSel = $("orthoYearSelect");
      const weekSel = $("orthoWeekSelect");
      const statusEl = $("orthoStatusNote");

      if (!catalog.years || catalog.years.length === 0) {
        yearSel.innerHTML = `<option value="">-</option>`;
        weekSel.innerHTML = `<option value="">Belum ada file di NAS</option>`;
        statusEl.innerHTML =
          `Belum ada orthophoto di folder NAS. Taruh file mingguan dengan nama standar ` +
          `<strong>2026-Week48.kmz</strong> atau <strong>2026-Week48.tif</strong> untuk mengaktifkan riwayat mingguan.`;
        return;
      }

      yearSel.innerHTML = catalog.years
        .map((y) => `<option value="${y}">${y}</option>`)
        .join("");

      populateWeeksForYear(String(catalog.years[0]));
      const latest = catalog.layers[0];
      statusEl.innerHTML =
        `Tersedia <strong>${catalog.total_layers}</strong> edisi orthophoto historis. ` +
        `Pilih <strong>Tahun</strong> &amp; <strong>Minggu</strong> lalu klik <strong>Go</strong> (Terbaru: <strong>${escapeHtml(latest.title)}</strong>).`;
    } catch (err) {
      $("orthoStatusNote").textContent = "Gagal memeriksa katalog orthophoto.";
    }
  }

  function populateWeeksForYear(yearStr) {
    const weekSel = $("orthoWeekSelect");
    const list = (state.orthoCatalog.by_year && state.orthoCatalog.by_year[yearStr]) || [];
    if (!list.length) {
      weekSel.innerHTML = `<option value="">Tidak ada week</option>`;
      return;
    }
    weekSel.innerHTML = list
      .map((item) => {
        const warn = item.driver_ready ? "" : " [Driver belum aktif]";
        return `<option value="${escapeHtml(item.id)}">${escapeHtml(item.week_label)}${warn}</option>`;
      })
      .join("");
  }

  function applySelectedOrthoLayer(flyToOrtho = false) {
    const selectedId = $("orthoWeekSelect").value;
    const layerMeta = (state.orthoCatalog.layers || []).find((l) => l.id === selectedId);
    const statusEl = $("orthoStatusNote");

    if (!layerMeta) {
      statusEl.textContent = "Pilih Tahun dan Minggu orthophoto terlebih dahulu.";
      return;
    }

    if (!layerMeta.driver_ready) {
      statusEl.innerHTML = `<strong>${escapeHtml(layerMeta.filename)}</strong>: ${escapeHtml(layerMeta.driver_note)}`;
      return;
    }

    state.activeOrthoLayer = layerMeta;
    $("toggleOrthoLayer").checked = true;

    if (!state.mapReady) return;
    if (state.map.getLayer("ortho-raster-layer")) {
      state.map.removeLayer("ortho-raster-layer");
    }
    if (state.map.getSource("ortho-raster")) {
      state.map.removeSource("ortho-raster");
    }

    const sourceSpec = {
      type: "raster",
      tiles: [`/api/ortho/${encodeURIComponent(layerMeta.id)}/tiles/{z}/{x}/{y}.webp`],
      tileSize: 256,
      minzoom: 8,
      maxzoom: 22,
    };
    if (layerMeta.bounds_wgs84 && layerMeta.bounds_wgs84.length === 4) {
      sourceSpec.bounds = layerMeta.bounds_wgs84;
    }

    state.map.addSource("ortho-raster", sourceSpec);
    const opacity = Number($("orthoOpacitySlider").value) / 100.0;

    // Insert right BELOW lidar-hillshade-layer (if active) or survey-circles so relief & points stay crisp on top!
    const beforeOrtho = state.map.getLayer("lidar-hillshade-layer") ? "lidar-hillshade-layer" : "survey-circles";
    state.map.addLayer(
      {
        id: "ortho-raster-layer",
        type: "raster",
        source: "ortho-raster",
        paint: {
          "raster-opacity": opacity,
          "raster-resampling": "linear",
        },
      },
      beforeOrtho
    );

    // Ensure crisp white halo labels over drone imagery
    state.map.setPaintProperty("survey-labels", "text-color", "#ffffff");
    state.map.setPaintProperty("survey-labels", "text-halo-color", "rgba(15, 23, 42, 0.94)");

    statusEl.innerHTML =
      `Aktif: <strong>${escapeHtml(layerMeta.title)}</strong> (${escapeHtml(layerMeta.date_range_label)} • ${layerMeta.size_mb} MB)`;

    if (flyToOrtho && layerMeta.bounds_wgs84) {
      const [minLon, minLat, maxLon, maxLat] = layerMeta.bounds_wgs84;
      state.map.fitBounds([[minLon, minLat], [maxLon, maxLat]], { padding: 40, maxZoom: 19 });
    }
  }

  function removeOrthoLayerFromMap() {
    if (!state.mapReady) return;
    if (state.map.getLayer("ortho-raster-layer")) {
      state.map.removeLayer("ortho-raster-layer");
    }
    if (state.map.getSource("ortho-raster")) {
      state.map.removeSource("ortho-raster");
    }
    state.activeOrthoLayer = null;
    applyBasemap($("basemapSelect").value);
    $("orthoStatusNote").textContent = "Layer orthophoto dinonaktifkan.";
  }

  function stepOrthoWeek(direction) {
    // Catalog is sorted newest (index 0) -> oldest (index N-1)
    // direction = -1 (Prev / older week -> index + 1), +1 (Next / newer week -> index - 1)
    const layers = state.orthoCatalog.layers || [];
    if (!layers.length) return;

    const currentId = state.activeOrthoLayer?.id || $("orthoWeekSelect").value;
    const idx = layers.findIndex((l) => l.id === currentId);
    const nextIdx = idx === -1 ? 0 : idx - direction;
    if (nextIdx < 0 || nextIdx >= layers.length) return;

    const target = layers[nextIdx];
    $("orthoYearSelect").value = String(target.year);
    populateWeeksForYear(String(target.year));
    $("orthoWeekSelect").value = target.id;
    applySelectedOrthoLayer(false);
  }

  // ── LIDAR DEM TERRAIN & HILLSHADE (NAS /data/orthophoto/dem) ──────────────
  async function loadDemCatalog() {
    const sel = $("demAreaSelect");
    const note = $("demStatusNote");
    try {
      const res = await fetch("/api/dem/layers");
      if (!res.ok) throw new Error("Gagal memuat katalog DEM");
      const catalog = await res.json();
      state.demCatalog = catalog;

      if (sel) {
        sel.replaceChildren();
        const allOpt = document.createElement("option");
        allOpt.value = "all";
        allOpt.textContent = catalog.count
          ? `Semua Area — Mosaic (${catalog.count} file)`
          : "Belum ada file DEM";
        sel.appendChild(allOpt);
        (catalog.layers || []).forEach((l) => {
          const opt = document.createElement("option");
          opt.value = l.id;
          opt.textContent = `${l.label} (${l.size_mb} MB)`;
          sel.appendChild(opt);
        });
      }

      if (note) {
        if (!catalog.count) {
          note.innerHTML =
            `Belum ada file DEM di NAS. Taruh file GeoTIFF berformat ` +
            `<strong>yymmdd_dem_area.tiff</strong> (mis. <code>261218_dem_hanoman.tiff</code>) di subfolder <code>dem/</code>.`;
        } else {
          const areaNames = [...new Set((catalog.layers || []).map((l) => l.area))].join(", ");
          note.innerHTML =
            `Tersedia <strong>${catalog.count}</strong> DEM LiDAR (<strong>${escapeHtml(areaNames)}</strong>). ` +
            `Aktifkan <strong>Hillshade</strong> atau <strong>Mode 3D</strong> untuk overlay terrain.`;
        }
      }
    } catch (_) {
      if (note) note.textContent = "Gagal memeriksa katalog DEM LiDAR.";
    }
  }

  function removeDemFromMap() {
    if (!state.mapReady || !state.map) return;
    try {
      state.map.setTerrain(null);
    } catch (_) {
      // ignore
    }
    if (state.map.getLayer("lidar-hillshade-layer")) {
      state.map.removeLayer("lidar-hillshade-layer");
    }
    if (state.map.getSource("lidar-dem")) {
      state.map.removeSource("lidar-dem");
    }
  }

  function syncDemOnMap(adjustPitch = false) {
    if (!state.mapReady || !state.map) return;
    const hasDem = (state.demCatalog.count || 0) > 0;
    const needSource = hasDem && (state.demHillshadeOn || state.dem3dOn);

    if (!needSource) {
      removeDemFromMap();
      if (adjustPitch && !state.dem3dOn && state.map.getPitch() > 0) {
        state.map.easeTo({ pitch: 0, duration: 500 });
      }
      return;
    }

    const layerId = state.activeDemLayerId || "all";
    const sig = state.demCatalog.mosaic_sig || "v1";
    const tileUrl = `/api/dem/${encodeURIComponent(layerId)}/tiles/{z}/{x}/{y}.png?v=${encodeURIComponent(sig)}`;

    const existingSrc = state.map.getSource("lidar-dem");
    const needsRebuild = !existingSrc || existingSrc._demTileUrl !== tileUrl;

    if (needsRebuild) {
      removeDemFromMap();
      const sourceSpec = {
        type: "raster-dem",
        tiles: [tileUrl],
        tileSize: 256,
        encoding: "terrarium",
        minzoom: 8,
        maxzoom: 19,
      };
      const layerMeta =
        layerId === "all"
          ? null
          : (state.demCatalog.layers || []).find((l) => l.id === layerId);
      const bounds = layerMeta?.bounds_wgs84 || state.demCatalog.bbox_wgs84;
      if (bounds && bounds.length === 4) {
        sourceSpec.bounds = bounds;
      }
      state.map.addSource("lidar-dem", sourceSpec);
      const added = state.map.getSource("lidar-dem");
      if (added) added._demTileUrl = tileUrl;
    }

    // Hillshade layer draped cleanly over Basemap & Orthophoto, below SC/Geotech markers
    const shadeIntensity = Number($("demShadeSlider")?.value || 55) / 100.0;
    if (state.demHillshadeOn) {
      if (!state.map.getLayer("lidar-hillshade-layer")) {
        state.map.addLayer(
          {
            id: "lidar-hillshade-layer",
            type: "hillshade",
            source: "lidar-dem",
            paint: {
              "hillshade-exaggeration": shadeIntensity,
              "hillshade-shadow-color": "#0f172a",
              "hillshade-highlight-color": "#ffffff",
              "hillshade-accent-color": "#334155",
              "hillshade-illumination-direction": 315,
            },
          },
          "survey-circles"
        );
      } else {
        state.map.setPaintProperty("lidar-hillshade-layer", "hillshade-exaggeration", shadeIntensity);
      }
    } else if (state.map.getLayer("lidar-hillshade-layer")) {
      state.map.removeLayer("lidar-hillshade-layer");
    }

    // 3D Terrain
    const exag = Number($("demExagSlider")?.value || 1.5);
    if (state.dem3dOn) {
      state.map.setTerrain({ source: "lidar-dem", exaggeration: exag });
      if (adjustPitch && state.map.getPitch() < 35) {
        state.map.easeTo({ pitch: 52, duration: 650 });
      }
    } else {
      state.map.setTerrain(null);
      if (adjustPitch && state.map.getPitch() > 0) {
        state.map.easeTo({ pitch: 0, duration: 500 });
      }
    }
  }

  function focusDemBounds() {
    if (!state.map) return;
    const layerId = state.activeDemLayerId || "all";
    const layerMeta =
      layerId === "all"
        ? null
        : (state.demCatalog.layers || []).find((l) => l.id === layerId);
    const bounds = layerMeta?.bounds_wgs84 || state.demCatalog.bbox_wgs84;
    if (bounds && bounds.length === 4) {
      const [w, s, e, n] = bounds;
      state.map.fitBounds([[w, s], [e, n]], { padding: 50, maxZoom: 18 });
    }
  }

  // ── QUICK SEARCH AUTOCOMPLETE ─────────────────────────────────────────────
  let searchTimer = null;
  function setupQuickSearch() {
    const input = $("quickSearchInput");
    const clearBtn = $("btnClearQuickSearch");
    const dd = $("quickSearchDropdown");

    input.addEventListener("input", () => {
      const q = input.value.trim();
      clearBtn.classList.toggle("hidden", !q);
      clearTimeout(searchTimer);
      if (!q) {
        dd.classList.add("hidden");
        return;
      }
      searchTimer = setTimeout(async () => {
        if (state.viewMode === "geotech") {
          const qUp = q.toUpperCase();
          const matches = state.geotechStakes
            .filter((s) => s.stake_name.includes(qUp) || s.area.includes(qUp))
            .slice(0, 15);
          if (!matches.length) {
            dd.innerHTML = `<div class="text-muted">Tidak ditemukan patok "${escapeHtml(q)}"</div>`;
            dd.classList.remove("hidden");
            return;
          }
          dd.innerHTML = matches
            .map(
              (st, i) => `
              <div class="search-item" data-geo-idx="${i}">
                <div>
                  <div class="search-item-id">${escapeHtml(st.stake_name)}</div>
                  <div class="search-item-meta">${escapeHtml(st.area)} • ${escapeHtml(st.status_category)} • ${escapeHtml(st.latest_date_indo)}</div>
                </div>
                <div class="search-item-meta">Harian: ${Number(st.r_daily_cm || 0).toFixed(3)} cm</div>
              </div>
            `
            )
            .join("");
          dd.classList.remove("hidden");
          dd.querySelectorAll("[data-geo-idx]").forEach((el) => {
            el.addEventListener("click", () => {
              const st = matches[Number(el.dataset.geoIdx)];
              dd.classList.add("hidden");
              state.map.flyTo({ center: [st.lon, st.lat], zoom: 18, duration: 850 });
              openGeotechStake(st.id, [st.lon, st.lat]);
            });
          });
          return;
        }

        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=15`);
        const data = await res.json();
        const items = data.results || [];
        if (!items.length) {
          dd.innerHTML = `<div class="text-muted">Tidak ditemukan titik dengan ID "${escapeHtml(q)}"</div>`;
          dd.classList.remove("hidden");
          return;
        }
        dd.innerHTML = items
          .map(
            (it, i) => `
            <div class="search-item" data-idx="${i}">
              <div>
                <div class="search-item-id">${escapeHtml(it.feature_id)}</div>
                <div class="search-item-meta">${escapeHtml(it.lokasi)} • ${escapeHtml(it.contractor)} • ${escapeHtml(it.date_indo)}</div>
              </div>
              <div class="search-item-meta">Z: ${it.z_elev !== null ? Number(it.z_elev).toFixed(2) + "m" : "-"}</div>
            </div>
          `
          )
          .join("");
        dd.classList.remove("hidden");

        dd.querySelectorAll(".search-item").forEach((el) => {
          el.addEventListener("click", () => {
            const pt = items[Number(el.dataset.idx)];
            dd.classList.add("hidden");
            state.map.flyTo({ center: [pt.lon, pt.lat], zoom: 19.5, duration: 850 });
            showPointPopup({
              geometry: { coordinates: [pt.lon, pt.lat] },
              properties: {
                id: pt.id,
                fid: pt.feature_id,
                lok: pt.lokasi,
                con: pt.contractor,
                x: pt.x_utm,
                y: pt.y_utm,
                z: pt.z_elev ?? -9999,
                has_z: pt.z_elev !== null && pt.z_elev !== undefined,
                dt: pt.survey_date || "",
                ni: pt.ni ?? -9999,
                fe: pt.fe ?? -9999,
                mgo: pt.mgo ?? -9999,
                sio2: pt.sio2 ?? -9999,
                has_ni: pt.ni !== null && pt.ni !== undefined,
                has_fe: pt.fe !== null && pt.fe !== undefined,
                has_mgo: pt.mgo !== null && pt.mgo !== undefined,
                has_sio2: pt.sio2 !== null && pt.sio2 !== undefined,
                has_assay:
                  (pt.ni !== null && pt.ni !== undefined) ||
                  (pt.fe !== null && pt.fe !== undefined) ||
                  (pt.mgo !== null && pt.mgo !== undefined) ||
                  (pt.sio2 !== null && pt.sio2 !== undefined),
              },
            });
          });
        });
      }, 180);
    });

    clearBtn.addEventListener("click", () => {
      input.value = "";
      clearBtn.classList.add("hidden");
      dd.classList.add("hidden");
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-wrap")) dd.classList.add("hidden");
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "SELECT") {
        e.preventDefault();
        input.focus();
      }
    });
  }

  // ── AUTHENTICATION & MONTHLY UPLOAD MODAL ─────────────────────────────────
  async function checkAuthSession() {
    const res = await fetch("/api/me");
    const me = await res.json();
    state.user = me;
    updateAuthUI();
  }

  function computeUserInitials(name) {
    const words = String(name || "")
      .replace(/[^A-Za-z0-9\s]/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length >= 2) {
      return (words[0][0] + words[words.length - 1][0]).toUpperCase();
    }
    if (words.length === 1) {
      return words[0].slice(0, 2).toUpperCase();
    }
    return "SA";
  }

  function updateAuthUI() {
    const loggedIn = Boolean(state.user.logged_in);
    const isAdmin = loggedIn && state.user.role === "admin";
    const uname = state.user.username || "Administrator";
    const roleLabel = isAdmin ? "Administrator" : "Viewer";
    const sourceLabel =
      state.user.auth_source === "Local Admin" ? "Local Account" : "Active Directory User";

    $("btnOpenUploadDesktop").classList.toggle("hidden", !isAdmin);
    $("btnOpenUploadMobile").classList.toggle("hidden", !isAdmin);

    // Desktop user icon button: outline icon when logged out, filled blue initials when logged in
    $("btnUserMenu")?.classList.toggle("is-authed", loggedIn);
    $("userAvatarIcon")?.classList.toggle("hidden", loggedIn);
    $("userAvatarInitials")?.classList.toggle("hidden", !loggedIn);
    $("userOnlineDot")?.classList.toggle("hidden", !loggedIn);

    // Desktop user dropdown states
    $("userDropdownGuest")?.classList.toggle("hidden", loggedIn);
    $("userDropdownAuthed")?.classList.toggle("hidden", !loggedIn);
    $("userDropdownLogoutWrap")?.classList.toggle("hidden", !loggedIn);

    // Mobile drawer states
    $("userChipMobile")?.classList.toggle("hidden", !loggedIn);
    $("btnOpenLoginMobile")?.classList.toggle("hidden", loggedIn);

    if (loggedIn) {
      const initials = computeUserInitials(uname);
      if ($("userAvatarInitials")) $("userAvatarInitials").textContent = initials;
      if ($("udAvatarInitials")) $("udAvatarInitials").textContent = initials;
      if ($("userNameDesktop")) $("userNameDesktop").textContent = uname;
      if ($("userAuthSource")) $("userAuthSource").textContent = sourceLabel;
      if ($("userRoleBadge")) $("userRoleBadge").textContent = `Hak Akses : ${roleLabel}`;
      if ($("userNameMobile")) $("userNameMobile").textContent = uname;
      if ($("userRoleMobile")) $("userRoleMobile").textContent = `${sourceLabel} • Hak Akses : ${roleLabel}`;
    }
  }

  async function refreshBatchesTable() {
    const tbody = $("batchTableBody");
    try {
      const res = await fetch("/api/batches");
      const data = await res.json();
      const batches = data.batches || [];
      if (!batches.length) {
        tbody.innerHTML = `<tr><td colspan="7" class="text-muted">Belum ada riwayat upload.</td></tr>`;
        return;
      }
      const isAdmin = state.user.logged_in && state.user.role === "admin";
      tbody.innerHTML = batches
        .map(
          (b) => `
          <tr>
            <td>#${b.id}</td>
            <td><span class="batch-tag ${b.batch_type === "assay" ? "assay" : "survey"}">${b.batch_type === "assay" ? "Kadar" : b.batch_type === "geotech" ? "Geotech" : "Survey"}</span></td>
            <td><strong>${escapeHtml(b.filename)}</strong></td>
            <td>${escapeHtml(b.uploaded_by)}</td>
            <td>${escapeHtml(b.uploaded_at || "-")}</td>
            <td>${
              b.batch_type === "assay"
                ? `${formatNum(b.updated_rows)} update`
                : b.batch_type === "geotech"
                ? `${formatNum(b.inserted_rows)} masuk${b.updated_rows ? ` / ${formatNum(b.updated_rows)} upd` : ""}`
                : `${formatNum(b.active_points)} aktif${b.updated_rows ? ` / ${formatNum(b.updated_rows)} upd` : ""}`
            }</td>
            <td>
              ${
                isAdmin
                  ? `<button type="button" class="btn-danger-xs" data-del-batch="${b.id}" data-btype="${escapeHtml(b.batch_type || "survey")}">Hapus</button>`
                  : `-`
              }
            </td>
          </tr>
        `
        )
        .join("");

      tbody.querySelectorAll("[data-del-batch]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const bid = btn.dataset.delBatch;
          const btype = btn.dataset.btype;
          const msg =
            btype === "assay"
              ? `Hapus catatan riwayat update kadar #${bid}? (Titik koordinat survei tidak ikut terhapus)`
              : btype === "geotech"
              ? `Hapus batch monitoring geotech #${bid} beserta data pengukuran hariannya?`
              : `Hapus batch #${bid} beserta seluruh titik koordinatnya?`;
          if (!confirm(msg)) return;
          const delRes = await fetch(`/api/batches/${bid}`, { method: "DELETE" });
          if (delRes.ok) {
            await fetchFilterMetadata();
            await fetchAndRenderPoints(false);
            await fetchAndRenderGeotechStakes();
            await refreshBatchesTable();
          }
        });
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-muted">Gagal memuat riwayat batch.</td></tr>`;
    }
  }

  function setupModalsAndUpload() {
    const closeUserMenu = () => {
      $("userDropdown")?.classList.add("hidden");
      $("btnUserMenu")?.setAttribute("aria-expanded", "false");
    };

    $("btnUserMenu")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const dd = $("userDropdown");
      if (!dd) return;
      const willOpen = dd.classList.contains("hidden");
      dd.classList.toggle("hidden", !willOpen);
      $("btnUserMenu").setAttribute("aria-expanded", willOpen ? "true" : "false");
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#userMenuWrap")) closeUserMenu();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeUserMenu();
    });

    const openLogin = () => {
      closeUserMenu();
      $("loginError").classList.add("hidden");
      openDialog("loginModal");
      $("loginUsername").focus();
    };
    const openUpload = () => {
      $("uploadResultBox").classList.add("hidden");
      $("assayResultBox").classList.add("hidden");
      $("locMergeResult").classList.add("hidden");
      $("geotechResultBox")?.classList.add("hidden");
      openDialog("uploadModal");
      refreshBatchesTable();
      refreshAdminLocations();
    };

    // Modal Tab Switcher (Survey / Assay K-N / Rapihkan Lokasi)
    document.querySelectorAll("#uploadModal .tab-btn").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const targetId = tabBtn.dataset.tab;
        document.querySelectorAll("#uploadModal .tab-btn").forEach((b) => {
          const active = b === tabBtn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        document.querySelectorAll("#uploadModal .tab-pane").forEach((pane) => {
          pane.classList.toggle("hidden", pane.id !== targetId);
          pane.classList.toggle("active", pane.id === targetId);
        });
        if (targetId === "tabLokasi") refreshAdminLocations();
        if (targetId === "tabSurvey") refreshBatchesTable();
      });
    });

    $("btnOpenLoginDesktop").addEventListener("click", openLogin);
    $("btnOpenLoginMobile").addEventListener("click", openLogin);
    $("btnOpenUploadDesktop").addEventListener("click", openUpload);
    $("btnOpenUploadMobile").addEventListener("click", openUpload);
    $("btnRefreshBatches").addEventListener("click", refreshBatchesTable);

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => closeDialog(btn.dataset.close));
    });

    $("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errBox = $("loginError");
      errBox.classList.add("hidden");
      $("btnSubmitLogin").disabled = true;
      try {
        const res = await fetch("/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: $("loginUsername").value.trim(),
            password: $("loginPassword").value,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          errBox.textContent = data.error || "Login gagal.";
          errBox.classList.remove("hidden");
          return;
        }
        $("loginPassword").value = "";
        closeDialog("loginModal");
        await checkAuthSession();
      } finally {
        $("btnSubmitLogin").disabled = false;
      }
    });

    const doLogout = async () => {
      closeUserMenu();
      await fetch("/api/logout", { method: "POST" });
      await checkAuthSession();
    };
    $("btnLogoutDesktop").addEventListener("click", doLogout);
    $("btnLogoutMobile").addEventListener("click", doLogout);

    // Drag & Drop File Upload
    const dz = $("uploadDropzone");
    const fileInput = $("uploadFileInput");
    const selectFile = (file) => {
      if (!file) return;
      state.selectedUploadFile = file;
      const badge = $("selectedFileBadge");
      badge.textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
      badge.classList.remove("hidden");
      $("btnStartUpload").disabled = false;
    };

    dz.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => selectFile(fileInput.files[0]));
    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("dragover");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      if (e.dataTransfer.files.length) selectFile(e.dataTransfer.files[0]);
    });

    $("btnStartUpload").addEventListener("click", async () => {
      if (!state.selectedUploadFile) return;
      const btn = $("btnStartUpload");
      const resBox = $("uploadResultBox");
      btn.disabled = true;
      btn.textContent = "Memproses & Menyimpan...";
      resBox.classList.add("hidden");

      try {
        const fd = new FormData();
        fd.append("file", state.selectedUploadFile);
        const res = await fetch("/api/upload", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          resBox.className = "upload-result is-error";
          resBox.textContent = data.error || "Gagal mengunggah file.";
          return;
        }
        const rep = data.report;
        resBox.className = "upload-result is-ok";
        const warnHtml =
          rep.warnings && rep.warnings.length
            ? `<div style="margin-top:6px;font-size:11.5px;opacity:0.85;">Catatan sanitasi (${rep.warning_count}): ${escapeHtml(rep.warnings[0])}</div>`
            : "";
        resBox.innerHTML =
          `<strong>Upload Berhasil!</strong> Batch #${rep.batch_id} (${escapeHtml(rep.filename)}): ` +
          `<strong>${formatNum(rep.inserted_rows)}</strong> titik baru masuk` +
          (rep.updated_rows ? `, <strong>${formatNum(rep.updated_rows)}</strong> kadar diperbarui` : "") +
          `, <strong>${formatNum(rep.skipped_duplicates)}</strong> duplikat dilewati.` +
          warnHtml;

        state.selectedUploadFile = null;
        fileInput.value = "";
        $("selectedFileBadge").classList.add("hidden");

        await fetchFilterMetadata();
        await fetchAndRenderPoints(true);
        await refreshBatchesTable();
      } finally {
        btn.textContent = "Proses & Simpan Titik Survey";
        btn.disabled = !state.selectedUploadFile;
      }
    });

    // Tab 2: Assay / Kadar Lab (K-N) Upload
    const adz = $("assayDropzone");
    const assayInput = $("assayFileInput");
    const selectAssayFile = (file) => {
      if (!file) return;
      state.selectedAssayFile = file;
      const badge = $("selectedAssayBadge");
      badge.textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
      badge.classList.remove("hidden");
      $("btnStartAssayUpload").disabled = false;
    };

    adz.addEventListener("click", () => assayInput.click());
    assayInput.addEventListener("change", () => selectAssayFile(assayInput.files[0]));
    adz.addEventListener("dragover", (e) => {
      e.preventDefault();
      adz.classList.add("dragover");
    });
    adz.addEventListener("dragleave", () => adz.classList.remove("dragover"));
    adz.addEventListener("drop", (e) => {
      e.preventDefault();
      adz.classList.remove("dragover");
      if (e.dataTransfer.files.length) selectAssayFile(e.dataTransfer.files[0]);
    });

    $("btnStartAssayUpload").addEventListener("click", async () => {
      if (!state.selectedAssayFile) return;
      const btn = $("btnStartAssayUpload");
      const resBox = $("assayResultBox");
      btn.disabled = true;
      btn.textContent = "Memproses Update Kadar...";
      resBox.classList.add("hidden");

      try {
        const fd = new FormData();
        fd.append("file", state.selectedAssayFile);
        const res = await fetch("/api/upload/assay", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          resBox.className = "upload-result is-error";
          resBox.textContent = data.error || "Gagal memperbarui kadar.";
          return;
        }
        const rep = data.report;
        resBox.className = "upload-result is-ok";
        const unmatchedHtml =
          rep.unmatched_ids_count > 0
            ? `<div style="margin-top:6px;font-size:11.5px;opacity:0.9;"><strong>${formatNum(rep.unmatched_ids_count)} ID</strong> belum ditemukan titik koordinatnya di peta (sampel: <code>${escapeHtml((rep.unmatched_ids_sample || []).slice(0, 8).join(", "))}</code>).</div>`
            : "";
        resBox.innerHTML =
          `<strong>Update Kadar Berhasil!</strong> Batch #${rep.batch_id} (${escapeHtml(rep.filename)}): ` +
          `<strong>${formatNum(rep.updated_points)}</strong> titik diperbarui (${formatNum(rep.matched_ids)} ID cocok), ` +
          `<strong>${formatNum(rep.skipped_empty_rows)}</strong> baris K–N kosong dilewati aman.` +
          unmatchedHtml;

        state.selectedAssayFile = null;
        assayInput.value = "";
        $("selectedAssayBadge").classList.add("hidden");

        await fetchFilterMetadata();
        await fetchAndRenderPoints(false);
        await refreshBatchesTable();
      } finally {
        btn.textContent = "Update Kadar Berdasarkan ID";
        btn.disabled = !state.selectedAssayFile;
      }
    });

    // Tab 3: Admin Location Rename / Merge & Custom Aliases
    $("adminLocSearch").addEventListener("input", renderAdminLocationsList);
    $("btnRefreshAdminLoc").addEventListener("click", refreshAdminLocations);
    $("btnMergeLocations").addEventListener("click", async () => {
      const sources = Array.from(state.selectedAdminLocs);
      const target = $("adminLocTarget").value.trim().toUpperCase();
      const saveAlias = $("chkSaveAlias").checked;
      const resBox = $("locMergeResult");
      resBox.classList.add("hidden");

      if (!sources.length) {
        resBox.className = "upload-result is-error";
        resBox.textContent = "Centang minimal satu lokasi asal di sebelah kiri.";
        return;
      }
      if (!target) {
        resBox.className = "upload-result is-error";
        resBox.textContent = "Isi nama lokasi standar tujuan terlebih dahulu.";
        return;
      }

      const btn = $("btnMergeLocations");
      btn.disabled = true;
      btn.textContent = "Menyimpan...";
      try {
        const res = await fetch("/api/admin/locations/merge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sources, target, save_alias: saveAlias }),
        });
        const data = await res.json();
        if (!res.ok) {
          resBox.className = "upload-result is-error";
          resBox.textContent = data.error || "Gagal menggabungkan lokasi.";
          return;
        }
        resBox.className = "upload-result is-ok";
        resBox.innerHTML =
          `Berhasil mengubah <strong>${formatNum(data.updated_points)} titik</strong> dari ` +
          `<code>${escapeHtml(data.sources.join(", "))}</code> &rarr; <strong>${escapeHtml(data.target)}</strong>.`;
        state.selectedAdminLocs.clear();
        $("adminLocTarget").value = "";
        await fetchFilterMetadata();
        await fetchAndRenderPoints(false);
        await refreshAdminLocations();
      } finally {
        btn.disabled = false;
        btn.textContent = "Gabungkan / Ubah Nama Lokasi";
      }
    });

    // Tab 4: Geotech Slope Monitoring Upload (.xlsx)
    const gdz = $("geotechDropzone");
    const geoInput = $("geotechFileInput");
    const selectGeotechFile = (file) => {
      if (!file) return;
      state.selectedGeotechFile = file;
      const badge = $("selectedGeotechBadge");
      badge.textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
      badge.classList.remove("hidden");
      $("btnStartGeotechUpload").disabled = false;
    };

    if (gdz && geoInput) {
      gdz.addEventListener("click", () => geoInput.click());
      geoInput.addEventListener("change", () => selectGeotechFile(geoInput.files[0]));
      gdz.addEventListener("dragover", (e) => {
        e.preventDefault();
        gdz.classList.add("dragover");
      });
      gdz.addEventListener("dragleave", () => gdz.classList.remove("dragover"));
      gdz.addEventListener("drop", (e) => {
        e.preventDefault();
        gdz.classList.remove("dragover");
        if (e.dataTransfer.files.length) selectGeotechFile(e.dataTransfer.files[0]);
      });

      $("btnStartGeotechUpload").addEventListener("click", async () => {
        if (!state.selectedGeotechFile) return;
        const btn = $("btnStartGeotechUpload");
        const resBox = $("geotechResultBox");
        btn.disabled = true;
        btn.textContent = "Memproses Data Geotech...";
        resBox.classList.add("hidden");

        try {
          const fd = new FormData();
          fd.append("file", state.selectedGeotechFile);
          const res = await fetch("/api/upload/geotech", { method: "POST", body: fd });
          const data = await res.json();
          if (!res.ok) {
            resBox.className = "upload-result is-error";
            resBox.textContent = data.error || "Gagal memproses file geotech.";
            return;
          }
          const rep = data.report;
          resBox.className = "upload-result is-ok";
          resBox.innerHTML =
            `<strong>Upload Geotech Berhasil!</strong> Batch #${rep.batch_id} (${escapeHtml(rep.filename)}): ` +
            `<strong>${formatNum(rep.stakes_count)}</strong> patok (${escapeHtml((rep.areas || []).join(", "))}), ` +
            `<strong>${formatNum(rep.inserted_rows)}</strong> pengukuran baru` +
            (rep.updated_rows ? `, <strong>${formatNum(rep.updated_rows)}</strong> diperbarui` : "") +
            `.`;

          state.selectedGeotechFile = null;
          geoInput.value = "";
          $("selectedGeotechBadge").classList.add("hidden");

          await fetchAndRenderGeotechStakes();
          await refreshBatchesTable();
        } finally {
          btn.textContent = "Proses & Simpan Data Geotech";
          btn.disabled = !state.selectedGeotechFile;
        }
      });
    }
  }

  async function refreshAdminLocations() {
    if (!(state.user.logged_in && state.user.role === "admin")) return;
    try {
      const res = await fetch("/api/admin/locations");
      if (!res.ok) return;
      const data = await res.json();
      state.adminLocations = data.locations || [];
      state.adminAliases = data.aliases || [];
      renderAdminLocationsList();
      renderAdminAliasesList();
    } catch (err) {
      console.error("Failed loading admin locations:", err);
    }
  }

  function renderAdminLocationsList() {
    const box = $("adminLocChecklist");
    if (!box) return;
    const q = ($("adminLocSearch")?.value || "").trim().toUpperCase();
    box.innerHTML = "";
    state.adminLocations
      .filter((item) => !q || item.value.includes(q))
      .forEach((item) => {
        const lbl = document.createElement("label");
        lbl.className = "check-row";
        const checked = state.selectedAdminLocs.has(item.value) ? "checked" : "";
        lbl.innerHTML = `
          <span class="check-left">
            <input type="checkbox" value="${escapeHtml(item.value)}" ${checked} />
            <span>${escapeHtml(item.value)}</span>
          </span>
          <span class="check-count">${formatNum(item.count)}</span>
        `;
        const cb = lbl.querySelector("input");
        cb.addEventListener("change", () => {
          if (cb.checked) state.selectedAdminLocs.add(item.value);
          else state.selectedAdminLocs.delete(item.value);
        });
        box.appendChild(lbl);
      });
  }

  function renderAdminAliasesList() {
    const box = $("aliasListBox");
    if (!box) return;
    if (!state.adminAliases.length) {
      box.innerHTML = `<div class="text-muted">Belum ada aturan alias kustom.</div>`;
      return;
    }
    box.innerHTML = state.adminAliases
      .map(
        (a) => `
        <span class="alias-pill">
          <span>${escapeHtml(a.alias)} &rarr; <strong>${escapeHtml(a.canonical)}</strong></span>
          <button type="button" data-del-alias="${escapeHtml(a.alias)}" title="Hapus aturan alias">&times;</button>
        </span>
      `
      )
      .join("");
    box.querySelectorAll("[data-del-alias]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const alias = btn.dataset.delAlias;
        const res = await fetch(`/api/admin/locations/aliases/${encodeURIComponent(alias)}`, { method: "DELETE" });
        if (res.ok) await refreshAdminLocations();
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
        applyLabelMode();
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
      applyColorMode();
      if (shouldFit && state.pointsData) {
        renderPointsToMap(state.pointsData, true);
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

  // ── EVENT WIRING & STARTUP ────────────────────────────────────────────────
  function setupControls() {
    // Collapsible Sidebar Setting Cards (Minimize / Maximize)
    document.querySelectorAll("section[data-collapsible]").forEach((sec) => {
      const key = sec.dataset.collapsible;
      const head = sec.querySelector(":scope > .section-head");
      const title = head?.querySelector(".section-title");
      if (!head || !title) return;

      const wrap = document.createElement("div");
      wrap.className = "section-title-toggle";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sec-collapse-btn";
      btn.setAttribute("aria-label", "Minimize / Maximize kartu");
      btn.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;

      title.parentNode.insertBefore(wrap, title);
      wrap.appendChild(btn);
      wrap.appendChild(title);

      const applyCollapsed = (collapsed) => {
        sec.classList.toggle("is-collapsed", collapsed);
        btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
        localStorage.setItem(`secCollapsed_${key}`, collapsed ? "1" : "0");
      };

      if (localStorage.getItem(`secCollapsed_${key}`) === "1") {
        applyCollapsed(true);
      } else {
        btn.setAttribute("aria-expanded", "true");
      }

      head.addEventListener("click", (e) => {
        if (e.target.closest("button:not(.sec-collapse-btn), label, input, select")) return;
        applyCollapsed(!sec.classList.contains("is-collapsed"));
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        applyCollapsed(!sec.classList.contains("is-collapsed"));
      });
    });

    // Mobile drawer
    const toggleDrawer = (open) => {
      $("sidebarPanel").classList.toggle("open", open);
      $("drawerBackdrop").classList.toggle("hidden", !open);
    };
    $("btnMobileDrawer").addEventListener("click", () => toggleDrawer(!$("sidebarPanel").classList.contains("open")));
    $("drawerBackdrop").addEventListener("click", () => toggleDrawer(false));

    // Desktop collapsible sidebar
    const workspaceEl = document.querySelector(".workspace");
    const btnToggleSidebar = $("btnToggleSidebar");
    const setSidebarCollapsed = (collapsed) => {
      if (!workspaceEl || !btnToggleSidebar) return;
      workspaceEl.classList.toggle("sidebar-collapsed", collapsed);
      btnToggleSidebar.setAttribute("aria-expanded", collapsed ? "false" : "true");
      btnToggleSidebar.setAttribute("aria-label", collapsed ? "Tampilkan Sidebar" : "Sembunyikan Sidebar");
      localStorage.setItem("sidebarCollapsed", collapsed ? "1" : "0");
      setTimeout(() => state.map?.resize(), 240);
    };
    if (localStorage.getItem("sidebarCollapsed") === "1") {
      setSidebarCollapsed(true);
    }
    btnToggleSidebar?.addEventListener("click", () => {
      const next = !workspaceEl.classList.contains("sidebar-collapsed");
      setSidebarCollapsed(next);
    });

    // Filter controls
    $("btnApplyFilters").addEventListener("click", () => {
      fetchAndRenderPoints(true);
      toggleDrawer(false);
    });
    $("filterIdInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.isComposing || e.keyCode === 229) return; // IME-safe: ignore composition-confirming Enter
        fetchAndRenderPoints(true);
      }
    });
    $("lokasiSearchInput").addEventListener("input", () => {
      if (state.meta) renderLokasiChecklist(state.meta.lokasi || []);
    });
    $("btnClearLokasi").addEventListener("click", () => {
      state.selectedLokasi.clear();
      $("btnClearLokasi").classList.add("hidden");
      if (state.meta) renderLokasiChecklist(state.meta.lokasi || []);
      fetchAndRenderPoints(false);
    });
    $("filterMonthSelect").addEventListener("change", () => {
      if ($("filterMonthSelect").value) {
        $("filterDateFrom").value = "";
        $("filterDateTo").value = "";
      }
      fetchAndRenderPoints(true);
    });
    $("filterDateFrom").addEventListener("change", () => { $("filterMonthSelect").value = ""; });
    $("filterDateTo").addEventListener("change", () => { $("filterMonthSelect").value = ""; });
    $("filterAssayStatus").addEventListener("change", () => fetchAndRenderPoints(false));
    $("filterNiMin").addEventListener("keydown", (e) => { if (e.key === "Enter") fetchAndRenderPoints(true); });
    $("filterNiMax").addEventListener("keydown", (e) => { if (e.key === "Enter") fetchAndRenderPoints(true); });

    $("btnResetFilters").addEventListener("click", resetAllFilters);
    $("btnFitFiltered").addEventListener("click", () => {
      if (state.pointsData) renderPointsToMap(state.pointsData, true);
    });
    $("btnBrandFit").addEventListener("click", () => {
      if (state.viewMode === "geotech") {
        fitGeotechBounds();
      } else if (state.pointsData) {
        renderPointsToMap(state.pointsData, true);
      }
    });

    // Export CSV
    const exportCsv = () => {
      const qs = buildFilterQueryParams().toString();
      window.location.href = `/api/export.csv${qs ? "?" + qs : ""}`;
    };
    $("btnExportCsvDesktop").addEventListener("click", exportCsv);
    $("btnExportCsvMobile").addEventListener("click", exportCsv);

    // Historical Orthophoto [YYYY] + [Week] + Go
    $("orthoYearSelect").addEventListener("change", (e) => {
      populateWeeksForYear(e.target.value);
    });
    $("btnOrthoGo").addEventListener("click", () => applySelectedOrthoLayer(false));
    $("btnOrthoPrev").addEventListener("click", () => stepOrthoWeek(-1));
    $("btnOrthoNext").addEventListener("click", () => stepOrthoWeek(1));
    $("btnOrthoFocus").addEventListener("click", () => {
      const layer = state.activeOrthoLayer;
      if (layer && layer.bounds_wgs84) {
        const [minLon, minLat, maxLon, maxLat] = layer.bounds_wgs84;
        state.map.fitBounds([[minLon, minLat], [maxLon, maxLat]], { padding: 40, maxZoom: 19 });
      } else {
        applySelectedOrthoLayer(true);
      }
    });
    $("toggleOrthoLayer").addEventListener("change", (e) => {
      if (e.target.checked) {
        applySelectedOrthoLayer(false);
      } else {
        removeOrthoLayerFromMap();
      }
    });
    $("orthoOpacitySlider").addEventListener("input", (e) => {
      const val = Number(e.target.value);
      $("orthoOpacityVal").textContent = `${val}%`;
      if (state.mapReady && state.map.getLayer("ortho-raster-layer")) {
        state.map.setPaintProperty("ortho-raster-layer", "raster-opacity", val / 100.0);
      }
    });
    $("btnSyncWeekDates").addEventListener("click", () => {
      const selectedId = $("orthoWeekSelect").value;
      const layer = (state.orthoCatalog.layers || []).find((l) => l.id === selectedId) || state.activeOrthoLayer;
      if (!layer || !layer.week_start || !layer.week_end) return;
      $("filterMonthSelect").value = "";
      $("filterDateFrom").value = layer.week_start;
      $("filterDateTo").value = layer.week_end;
      fetchAndRenderPoints(true);
    });

    // LiDAR DEM Terrain & Hillshade Controls
    $("toggleDemHillshade")?.addEventListener("change", (e) => {
      state.demHillshadeOn = e.target.checked;
      if (state.demHillshadeOn && !(state.demCatalog.count > 0)) {
        e.target.checked = false;
        state.demHillshadeOn = false;
        return;
      }
      syncDemOnMap(false);
    });
    $("toggleDem3d")?.addEventListener("change", (e) => {
      state.dem3dOn = e.target.checked;
      if (state.dem3dOn && !(state.demCatalog.count > 0)) {
        e.target.checked = false;
        state.dem3dOn = false;
        return;
      }
      syncDemOnMap(true);
    });
    $("demAreaSelect")?.addEventListener("change", (e) => {
      state.activeDemLayerId = e.target.value || "all";
      if (state.demHillshadeOn || state.dem3dOn) {
        syncDemOnMap(false);
      }
    });
    $("btnDemFocus")?.addEventListener("click", () => {
      focusDemBounds();
    });
    $("demShadeSlider")?.addEventListener("input", (e) => {
      const val = Number(e.target.value);
      if ($("demShadeVal")) $("demShadeVal").textContent = `${val}%`;
      if (state.mapReady && state.map.getLayer("lidar-hillshade-layer")) {
        state.map.setPaintProperty("lidar-hillshade-layer", "hillshade-exaggeration", val / 100.0);
      }
    });
    $("demExagSlider")?.addEventListener("input", (e) => {
      const val = Number(e.target.value);
      if ($("demExagVal")) $("demExagVal").textContent = `${val.toFixed(1)}x`;
      if (state.mapReady && state.dem3dOn) {
        state.map.setTerrain({ source: "lidar-dem", exaggeration: val });
      }
    });

    // Visual styling controls
    $("basemapSelect").addEventListener("change", (e) => applyBasemap(e.target.value));
    $("colorModeSelect").addEventListener("change", applyColorMode);
    $("labelModeSelect").addEventListener("change", applyLabelMode);
    $("pointSizeSlider").addEventListener("input", (e) => {
      $("pointSizeVal").textContent = `${e.target.value} px`;
      applyPointSize(e.target.value);
    });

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

  async function boot() {
    initTheme();
    setupDialogLightDismiss();
    initMap();
    setupControls();
    setupQuickSearch();
    setupModalsAndUpload();
    await Promise.all([
      checkAuthSession(),
      fetchFilterMetadata(),
      loadOrthoCatalog(),
      loadDemCatalog(),
      fetchAndRenderGeotechStakes(),
    ]);
    await fetchAndRenderPoints(true);
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
