(() => {
  "use strict";
  const SC = window.SC;
  const { state, $, escapeHtml } = SC;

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

  function setupDemControls() {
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
  }

  Object.assign(SC, {
    loadDemCatalog,
    removeDemFromMap,
    syncDemOnMap,
    focusDemBounds,
    setupDemControls,
  });
})();
