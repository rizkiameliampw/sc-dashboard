import datetime
import hashlib
import io
import os
import re
import threading
from typing import Any, Dict, List, Optional, Tuple

try:
    import numpy as np
except ImportError:
    np = None

try:
    from PIL import Image
except ImportError:
    Image = None

try:
    import importlib.util

    _rio_spec = importlib.util.find_spec("rasterio")
    if _rio_spec and _rio_spec.submodule_search_locations:
        _rio_root = list(_rio_spec.submodule_search_locations)[0]
        _rio_proj = os.path.join(_rio_root, "proj_data")
        _rio_gdal = os.path.join(_rio_root, "gdal_data")
        if os.path.isdir(_rio_proj):
            os.environ["PROJ_DATA"] = _rio_proj
            os.environ["PROJ_LIB"] = _rio_proj
        if os.path.isdir(_rio_gdal):
            os.environ["GDAL_DATA"] = _rio_gdal

    import rasterio
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds as transform_from_bounds
    from rasterio.vrt import WarpedVRT
    from rasterio.warp import transform_bounds
except ImportError:
    rasterio = None

from ortho_service import SHORT_MONTHS_ID, xyz_to_mercator_bounds

SUPPORTED_DEM_EXTS = {".tif", ".tiff"}

# Standard naming: yymmdd_dem_area.tiff (also accepts yyyymmdd_dem_area.tif/.tiff)
DEM_FILENAME_RE = re.compile(
    r"^(?P<ymd>\d{6}|\d{8})[-_\s]+dem[-_\s]+(?P<area>.+)$",
    re.IGNORECASE,
)


def parse_dem_filename(filename: str, fallback_mtime: float = 0.0) -> Dict[str, Any]:
    """
    Parse LiDAR DEM filename following `yymmdd_dem_area.tiff` (e.g. `261218_dem_hanoman.tiff`).
    Falls back gracefully for non-standard `.tif`/`.tiff` names so any GeoTIFF in `dem/` still works.
    """
    stem, ext = os.path.splitext(os.path.basename(filename))
    m = DEM_FILENAME_RE.match(stem.strip())
    if m:
        raw_ymd = m.group("ymd")
        if len(raw_ymd) == 6:
            year = 2000 + int(raw_ymd[0:2])
            month = int(raw_ymd[2:4])
            day = int(raw_ymd[4:6])
        else:
            year = int(raw_ymd[0:4])
            month = int(raw_ymd[4:6])
            day = int(raw_ymd[6:8])

        try:
            dt = datetime.date(year, month, day)
            date_iso = dt.isoformat()
            date_label = f"{dt.day} {SHORT_MONTHS_ID[dt.month]} {dt.year}"
        except ValueError:
            dt = datetime.datetime.fromtimestamp(fallback_mtime).date() if fallback_mtime > 0 else datetime.date.today()
            date_iso = dt.isoformat()
            date_label = f"{dt.day} {SHORT_MONTHS_ID[dt.month]} {dt.year}"

        raw_area = (m.group("area") or "").strip(" -_")
        area = " ".join(raw_area.replace("_", " ").replace("-", " ").split()).upper() or "UMUM"
        is_standard = True
    else:
        dt = datetime.datetime.fromtimestamp(fallback_mtime).date() if fallback_mtime > 0 else datetime.date.today()
        date_iso = dt.isoformat()
        date_label = f"{dt.day} {SHORT_MONTHS_ID[dt.month]} {dt.year}"
        cleaned = re.sub(r"(?i)^dem[-_\s]*", "", stem.strip())
        area = " ".join(cleaned.replace("_", " ").replace("-", " ").split()).upper() or "UMUM"
        is_standard = False

    return {
        "area": area,
        "date_iso": date_iso,
        "date_label": date_label,
        "label": f"{area} ({date_label})",
        "ext": ext.lower(),
        "is_standard": is_standard,
    }


def encode_terrarium_rgb(elev_m: "np.ndarray") -> "np.ndarray":
    """
    Encode a 2D float elevation array (meters) into uint8 RGB Terrarium format:
      v = clamp(elev + 32768.0, 0, 65535.996)
      R = floor(v / 256)
      G = floor(v) % 256
      B = floor((v - floor(v)) * 256)
    """
    v = np.clip(elev_m.astype(np.float64) + 32768.0, 0.0, 65535.996)
    v_floor = np.floor(v)
    r = np.floor(v_floor / 256.0).astype(np.uint8)
    g = (v_floor % 256.0).astype(np.uint8)
    b = np.floor((v - v_floor) * 256.0).astype(np.uint8)
    return np.stack([r, g, b], axis=-1)


def _build_flat_terrarium_png(tile_size: int = 256) -> bytes:
    """Flat 0.0m elevation Terrarium PNG (R=128, G=0, B=0) for areas outside DEM coverage."""
    if Image is not None:
        img = Image.new("RGB", (tile_size, tile_size), (128, 0, 0))
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        return buf.getvalue()
    return b""


class DemTileService:
    """
    Serves MapLibre-compatible lossless Terrarium RGB (`raster-dem`) PNG tiles
    directly from per-area LiDAR GeoTIFF DEM files stored in NAS (`<ORTHO_DIR>/dem/`).
    Supports both single-area selection and automatic multi-area mosaic (`layer_id="all"`).
    """

    def __init__(
        self,
        dem_dir: str,
        cache_dir: str,
        max_cache_bytes: int = 1 * 1024 * 1024 * 1024,
    ) -> None:
        self.dem_dir = dem_dir
        self.cache_dir = cache_dir
        self.max_cache_bytes = max_cache_bytes
        self._lock = threading.Lock()
        self._meta_cache: Dict[str, Tuple[float, int, Dict[str, Any]]] = {}
        self._flat_png: Optional[bytes] = None

    def configure(
        self,
        dem_dir: Optional[str] = None,
        cache_dir: Optional[str] = None,
        max_cache_bytes: Optional[int] = None,
    ) -> None:
        with self._lock:
            if dem_dir is not None:
                self.dem_dir = dem_dir
            if cache_dir is not None:
                self.cache_dir = cache_dir
            if max_cache_bytes is not None:
                self.max_cache_bytes = max_cache_bytes
            self._meta_cache.clear()

    def get_flat_tile(self) -> Tuple[bytes, str]:
        if self._flat_png is None:
            self._flat_png = _build_flat_terrarium_png(256)
        return self._flat_png, "image/png"

    def _inspect_dem_file(self, path: str, st_mtime: float, st_size: int) -> Optional[Dict[str, Any]]:
        cached = self._meta_cache.get(path)
        if cached and cached[0] == st_mtime and cached[1] == st_size:
            return cached[2]

        filename = os.path.basename(path)
        parsed = parse_dem_filename(filename, fallback_mtime=st_mtime)
        layer_id = "dem_" + hashlib.md5(f"{filename}:{int(st_mtime)}".encode("utf-8")).hexdigest()[:12]

        bounds_3857: Optional[List[float]] = None
        bounds_wgs84: Optional[List[float]] = None
        crs_str = ""
        driver_ready = rasterio is not None and np is not None and Image is not None

        if rasterio is not None:
            try:
                with rasterio.open(path) as src:
                    if src.crs is not None:
                        crs_str = str(src.crs)
                        b_3857 = transform_bounds(src.crs, "EPSG:3857", *src.bounds, densify_pts=21)
                        b_4326 = transform_bounds(src.crs, "EPSG:4326", *src.bounds, densify_pts=21)
                        bounds_3857 = [float(v) for v in b_3857]
                        bounds_wgs84 = [round(float(v), 6) for v in b_4326]
            except Exception:
                driver_ready = False

        meta = {
            "id": layer_id,
            "path": path,
            "filename": filename,
            "area": parsed["area"],
            "date_iso": parsed["date_iso"],
            "date_label": parsed["date_label"],
            "label": parsed["label"],
            "ext": parsed["ext"],
            "is_standard": parsed["is_standard"],
            "size_mb": round(st_size / (1024 * 1024), 2),
            "mtime": int(st_mtime),
            "crs": crs_str,
            "bounds_3857": bounds_3857,
            "bounds_wgs84": bounds_wgs84,
            "driver_ready": driver_ready and bounds_3857 is not None,
        }
        self._meta_cache[path] = (st_mtime, st_size, meta)
        return meta

    def _scan_layers(self) -> List[Dict[str, Any]]:
        if not self.dem_dir or not os.path.isdir(self.dem_dir):
            return []

        found: List[Dict[str, Any]] = []
        try:
            for entry in os.scandir(self.dem_dir):
                if not entry.is_file():
                    continue
                ext = os.path.splitext(entry.name)[1].lower()
                if ext not in SUPPORTED_DEM_EXTS:
                    continue
                try:
                    st = entry.stat()
                except OSError:
                    continue
                meta = self._inspect_dem_file(entry.path, st.st_mtime, st.st_size)
                if meta:
                    found.append(meta)
        except OSError:
            return []

        # Newest date first, then area A-Z
        found.sort(key=lambda item: (item["date_iso"], item["mtime"], item["area"]), reverse=True)
        return found

    def list_catalog(self) -> Dict[str, Any]:
        layers = self._scan_layers()
        ready_layers = [l for l in layers if l.get("bounds_wgs84")]

        bbox_wgs84 = None
        if ready_layers:
            min_lon = min(l["bounds_wgs84"][0] for l in ready_layers)
            min_lat = min(l["bounds_wgs84"][1] for l in ready_layers)
            max_lon = max(l["bounds_wgs84"][2] for l in ready_layers)
            max_lat = max(l["bounds_wgs84"][3] for l in ready_layers)
            bbox_wgs84 = [min_lon, min_lat, max_lon, max_lat]

        # Build a mosaic cache-version hash so newly added/replaced DEM files auto-bust browser & disk cache
        sig_str = "|".join(f"{l['filename']}:{l['mtime']}" for l in layers)
        mosaic_sig = hashlib.md5(sig_str.encode("utf-8")).hexdigest()[:10] if sig_str else "empty"

        public_layers = [
            {
                "id": l["id"],
                "filename": l["filename"],
                "area": l["area"],
                "date_iso": l["date_iso"],
                "date_label": l["date_label"],
                "label": l["label"],
                "size_mb": l["size_mb"],
                "crs": l["crs"],
                "bounds_wgs84": l["bounds_wgs84"],
                "driver_ready": l["driver_ready"],
                "is_standard": l["is_standard"],
            }
            for l in layers
        ]

        return {
            "dem_dir": self.dem_dir,
            "driver_ready": rasterio is not None and np is not None and Image is not None,
            "count": len(public_layers),
            "mosaic_sig": mosaic_sig,
            "bbox_wgs84": bbox_wgs84,
            "layers": public_layers,
        }

    def render_terrarium_tile(self, layer_id: str, z: int, x: int, y: int) -> Tuple[bytes, str]:
        if rasterio is None or np is None or Image is None:
            return self.get_flat_tile()

        layers = self._scan_layers()
        if not layers:
            return self.get_flat_tile()

        if layer_id == "all":
            candidates = [l for l in layers if l.get("driver_ready") and l.get("bounds_3857")]
            sig = hashlib.md5(
                "|".join(f"{l['filename']}:{l['mtime']}" for l in candidates).encode("utf-8")
            ).hexdigest()[:10]
            cache_key = f"all_{sig}"
        else:
            candidates = [l for l in layers if l["id"] == layer_id and l.get("driver_ready") and l.get("bounds_3857")]
            cache_key = layer_id

        if not candidates:
            return self.get_flat_tile()

        minx, miny, maxx, maxy = xyz_to_mercator_bounds(z, x, y)

        # Filter to layers whose 3857 bounds intersect this tile
        intersecting = []
        for l in candidates:
            b = l["bounds_3857"]
            if b[2] < minx or b[0] > maxx or b[3] < miny or b[1] > maxy:
                continue
            intersecting.append(l)

        if not intersecting:
            return self.get_flat_tile()

        # Check disk cache
        cache_path = os.path.join(self.cache_dir, cache_key, str(z), str(x), f"{y}.png")
        if os.path.isfile(cache_path):
            try:
                with open(cache_path, "rb") as fh:
                    return fh.read(), "image/png"
            except OSError:
                pass

        tile_size = 256
        dst_transform = transform_from_bounds(minx, miny, maxx, maxy, tile_size, tile_size)
        mosaic = np.zeros((tile_size, tile_size), dtype=np.float32)
        filled = np.zeros((tile_size, tile_size), dtype=bool)

        # Iterate newest-first so newer DEM takes priority where two files overlap
        for l in intersecting:
            try:
                with rasterio.open(l["path"]) as src:
                    if src.crs is None:
                        continue
                    with WarpedVRT(
                        src,
                        crs="EPSG:3857",
                        transform=dst_transform,
                        width=tile_size,
                        height=tile_size,
                        resampling=Resampling.bilinear,
                        src_nodata=src.nodata,
                        nodata=np.nan,
                    ) as vrt:
                        arr = vrt.read(1, out_dtype="float32")
                        valid = np.isfinite(arr) & (arr > -500.0) & (arr < 9000.0)
                        if src.nodata is not None and not np.isnan(src.nodata):
                            valid &= arr != np.float32(src.nodata)
                        write_mask = valid & (~filled)
                        if np.any(write_mask):
                            mosaic[write_mask] = arr[write_mask]
                            filled[write_mask] = True
                        if np.all(filled):
                            break
            except Exception:
                continue

        if not np.any(filled):
            return self.get_flat_tile()

        rgb = encode_terrarium_rgb(mosaic)
        img = Image.fromarray(rgb, mode="RGB")
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        png_bytes = buf.getvalue()

        try:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            with open(cache_path, "wb") as fh:
                fh.write(png_bytes)
        except OSError:
            pass

        return png_bytes, "image/png"


_default_ortho_dir = os.environ.get("ORTHO_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "ortho-data"))
_default_dem_dir = os.environ.get("DEM_DIR") or os.path.join(_default_ortho_dir, "dem")
_default_cache_dir = os.path.join(
    os.environ.get("TILE_CACHE_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "tile-cache")),
    "dem",
)
dem_service = DemTileService(dem_dir=_default_dem_dir, cache_dir=_default_cache_dir)
