import gzip
import io
import json
import os
import sys
import tempfile
from unittest.mock import patch

import openpyxl
import pytest

# Ensure sc-dashboard root is importable
APP_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if APP_ROOT not in sys.path:
    sys.path.insert(0, APP_ROOT)

# Configure test SQLite engine before importing app
TEST_TMP_DIR = tempfile.mkdtemp(prefix="sc_dash_test_")
os.environ["DB_ENGINE"] = "sqlite"
os.environ["SQLITE_PATH"] = os.path.join(TEST_TMP_DIR, "test_survey.db")
os.environ["SEED_EXCEL_PATH"] = "__disable_auto_seed__"
os.environ["ADMIN_PASSWORD"] = "TestAdmin#2026"
os.environ["SC_API_KEY"] = "test-api-key-123"
os.environ["SECRET_KEY"] = "test-secret-key-not-for-production"

import app as sc_app
from db import db_manager
from importer import parse_survey_date, parse_survey_file, sanitize_upper, transform_utm_to_wgs84
from ortho_service import OrthoTileService, parse_ortho_filename


@pytest.fixture()
def client(tmp_path):
    db_file = str(tmp_path / "isolated.db")
    ortho_dir = str(tmp_path / "ortho")
    cache_dir = str(tmp_path / "tile_cache")
    os.makedirs(ortho_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)

    db_manager.configure(engine="sqlite", sqlite_path=db_file)
    db_manager.init_db(admin_password="TestAdmin#2026")
    sc_app.ortho_service.configure(ortho_dir=ortho_dir, cache_dir=cache_dir, max_cache_bytes=5 * 1024 * 1024)
    sc_app._bootstrapped = True

    sc_app.app.config["TESTING"] = True
    with sc_app.app.test_client() as c:
        yield c, ortho_dir, cache_dir


def test_utm51s_projection_and_sanitization():
    lons, lats = transform_utm_to_wgs84([312124.311], [9572709.866], utm_epsg=32751)
    assert len(lons) == 1 and len(lats) == 1
    # Wolo, Kolaka, Southeast Sulawesi (~ -3.864 deg S, ~ 121.308 deg E)
    assert -3.875 < lats[0] < -3.855
    assert 121.295 < lons[0] < 121.320

    assert sanitize_upper("  Arjuna  ") == "ARJUNA"
    assert sanitize_upper("sam   b3") == "SAM B3"
    assert sanitize_upper(None, default="-") == "-"

    # Excel serial date 46235 -> 2026-08-01
    assert parse_survey_date(46235) == "2026-08-01"
    assert parse_survey_date("26/11/2026") == "2026-11-26"
    assert parse_survey_date("6 September 2026") == "2026-09-06"


def test_real_mtd_excel_import_handles_anomalies_and_duplicates(tmp_path):
    mtd_file = r"D:\LAILA\MTD\Database_Survey-SC_2026.xlsx"
    assert os.path.isfile(mtd_file), "File master MTD harus tersedia"

    parsed = parse_survey_file(mtd_file, "Database_Survey-SC_2026.xlsx", utm_epsg=32751)
    # 13,367 rows in sheet, 62 exact (ID + X + Y + Date) duplicates -> 13,305 unique valid records
    assert parsed["total_valid_in_file"] == 13367
    assert parsed["in_file_duplicates"] == 62
    assert len(parsed["records"]) == 13305

    # Row 5075 (SC162210) has Z='x' -> should be retained with z_elev = None!
    sc162210 = [r for r in parsed["records"] if r["feature_id"] == "SC162210"]
    assert len(sc162210) >= 1
    assert any(r["z_elev"] is None for r in sc162210)

    # Lokasi casing variations ('Arjuna' & 'ARJUNA') must all be sanitized to 'ARJUNA'
    distinct_lokasi = {r["lokasi"] for r in parsed["records"]}
    assert "ARJUNA" in distinct_lokasi
    assert "Arjuna" not in distinct_lokasi


def test_upload_filters_gzip_csv_export_and_rollback(client):
    c, _, _ = client

    # 1. Unauthenticated upload must fail 401
    csv_content = (
        "No,X,Y,Z,ID,Lokasi,Contractor,Tanggal\n"
        "1,312124.311,9572709.866,207.092,sc001,Arjuna,cni,2026-11-01\n"
        "2,313449.506,9570910.042,x,sc002,mrp04,bkm,2026-11-15\n"
        "3,312124.311,9572709.866,207.092,SC001,ARJUNA,CNI,2026-11-01\n"  # exact duplicate of row 1
    ).encode("utf-8")

    res_unauth = c.post(
        "/api/upload",
        data={"file": (io.BytesIO(csv_content), "Nov_2026.csv")},
        content_type="multipart/form-data",
    )
    assert res_unauth.status_code == 401

    # 2. Mock AD login: non-Survey-Admin denied 403, Survey-Admin allowed 200
    with patch.object(
        sc_app,
        "authenticate_ad_user",
        return_value={"error_msg": "Akses Ditolak: bukan anggota Survey-Admin"},
    ):
        r_deny = c.post("/api/login", json={"username": "budi", "password": "pw"})
        assert r_deny.status_code == 403

    with patch.object(
        sc_app,
        "authenticate_ad_user",
        return_value={"username": "laila.survey", "display_name": "Laila (Survey)", "role": "admin"},
    ):
        r_ok = c.post("/api/login", json={"username": "laila.survey", "password": "pw"})
        assert r_ok.status_code == 200
        assert r_ok.get_json()["auth_source"] == "Active Directory"

    # 3. Upload monthly CSV as logged-in Survey-Admin
    res_up = c.post(
        "/api/upload",
        data={"file": (io.BytesIO(csv_content), "Nov_2026.csv")},
        content_type="multipart/form-data",
    )
    assert res_up.status_code == 200
    rep = res_up.get_json()["report"]
    assert rep["inserted_rows"] == 2
    assert rep["skipped_duplicates"] == 1
    batch_id = rep["batch_id"]

    # 4. Query filters & points (with Gzip header test)
    meta = c.get("/api/filters").get_json()
    assert meta["total_points"] == 2
    assert [x["value"] for x in meta["lokasi"]] == ["ARJUNA", "MRP04"]
    assert [x["value"] for x in meta["contractors"]] == ["BKM", "CNI"]

    pts_filtered = c.get("/api/points?lokasi=arjuna&contractor=CNI").get_json()
    assert pts_filtered["count"] == 1
    assert pts_filtered["rows"][0][6] == "SC001"

    # Search endpoint
    srch = c.get("/api/search?q=sc002").get_json()
    assert len(srch["results"]) == 1
    assert srch["results"][0]["lokasi"] == "MRP04"

    # Export CSV
    exp = c.get("/api/export.csv?contractor=BKM")
    assert exp.status_code == 200
    assert "SC002" in exp.get_data(as_text=True)

    # 5. Rollback / delete batch
    del_res = c.delete(f"/api/batches/{batch_id}")
    assert del_res.status_code == 200
    assert del_res.get_json()["deleted_points"] == 2
    assert c.get("/api/filters").get_json()["total_points"] == 0


def test_historical_weekly_orthophoto_naming_catalog_and_tile_rendering(client):
    c, ortho_dir, _ = client

    # Test filename parser for YYYY-WeekWW.ecw
    p1 = parse_ortho_filename("2026-Week48.ecw")
    assert p1["year"] == 2026
    assert p1["week"] == 48
    assert p1["week_start"] == "2026-11-23"
    assert p1["week_end"] == "2026-11-29"

    p2 = parse_ortho_filename("2026-Week05_Arjuna.tif")
    assert p2["year"] == 2026
    assert p2["week"] == 5
    assert p2["area"] == "ARJUNA"

    # If rasterio + numpy + PIL are installed, generate 2 real historical UTM 51S GeoTIFFs and render a tile!
    rasterio = pytest.importorskip("rasterio")
    np = pytest.importorskip("numpy")
    from PIL import Image
    from rasterio.transform import from_bounds

    for wk, color_val in [(46, 120), (48, 210)]:
        tif_path = os.path.join(ortho_dir, f"2026-Week{wk}.tif")
        transform = from_bounds(311800.0, 9572400.0, 312600.0, 9573200.0, 128, 128)
        arr = np.full((3, 128, 128), color_val, dtype=np.uint8)
        with rasterio.open(
            tif_path,
            "w",
            driver="GTiff",
            height=128,
            width=128,
            count=3,
            dtype="uint8",
            crs="EPSG:32751",
            transform=transform,
        ) as dst:
            dst.write(arr)

    cat_res = c.get("/api/ortho/layers").get_json()
    assert cat_res["years"] == [2026]
    assert cat_res["total_layers"] == 2
    # Newest week (48) comes first
    w48 = cat_res["by_year"]["2026"][0]
    assert w48["week"] == 48
    assert w48["driver_ready"] is True
    assert w48["bounds_wgs84"] is not None

    # Compute XYZ tile at zoom 15 covering center of (312200, 9572800)
    min_lon, min_lat, max_lon, max_lat = w48["bounds_wgs84"]
    mid_lon = (min_lon + max_lon) / 2.0
    mid_lat = (min_lat + max_lat) / 2.0
    import math

    z = 15
    n = 2**z
    tx = int((mid_lon + 180.0) / 360.0 * n)
    lat_rad = math.radians(mid_lat)
    ty = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)

    tile_resp = c.get(f"/api/ortho/{w48['id']}/tiles/{z}/{tx}/{ty}.webp")
    assert tile_resp.status_code == 200
    assert tile_resp.mimetype == "image/webp"
    img = Image.open(io.BytesIO(tile_resp.data))
    assert img.size == (256, 256)
    # Center pixels must be non-transparent
    alpha_extrema = img.getchannel("A").getextrema()
    assert alpha_extrema[1] == 255


def test_kmz_superoverlay_and_local_glyphs(client):
    import math
    import zipfile
    from PIL import Image

    c, ortho_dir, _ = client

    # 1. Verify bundled local PBF glyph endpoint works for ID labels
    g_res = c.get("/api/glyphs/Noto%20Sans%20Bold/0-255.pbf")
    assert g_res.status_code == 200
    assert len(g_res.data) > 1000

    # 2. Build a realistic nested SuperOverlay KMZ (2026-Week49.kmz) in Wolo coordinates
    kmz_path = os.path.join(ortho_dir, "2026-Week49.kmz")
    ov_img = Image.new("RGBA", (128, 128), (40, 180, 90, 255))
    img_buf = io.BytesIO()
    ov_img.save(img_buf, format="PNG")

    root_kml = """<?xml version="1.0" encoding="UTF-8"?>
    <kml xmlns="http://www.opengis.net/kml/2.2">
      <Document>
        <NetworkLink>
          <Link><href>tiles/sub_level.kml</href></Link>
        </NetworkLink>
      </Document>
    </kml>"""

    sub_kml = """<?xml version="1.0" encoding="UTF-8"?>
    <kml xmlns="http://www.opengis.net/kml/2.2">
      <Document>
        <GroundOverlay>
          <Icon><href>patch_01.png</href></Icon>
          <LatLonBox>
            <north>-3.8580</north>
            <south>-3.8680</south>
            <east>121.3120</east>
            <west>121.3020</west>
          </LatLonBox>
        </GroundOverlay>
      </Document>
    </kml>"""

    with zipfile.ZipFile(kmz_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("doc.kml", root_kml)
        zf.writestr("tiles/sub_level.kml", sub_kml)
        zf.writestr("tiles/patch_01.png", img_buf.getvalue())

    cat = c.get("/api/ortho/layers").get_json()
    w49 = next(item for item in cat["layers"] if item["week"] == 49)
    assert w49["driver_ready"] is True
    assert w49["ext"] == ".kmz"

    # Request tile at zoom 16 right inside (-3.863, 121.307)
    z = 16
    n = 2**z
    tx = int((121.307 + 180.0) / 360.0 * n)
    lat_rad = math.radians(-3.863)
    ty = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)

    t_res = c.get(f"/api/ortho/{w49['id']}/tiles/{z}/{tx}/{ty}.webp")
    assert t_res.status_code == 200
    rendered = Image.open(io.BytesIO(t_res.data))
    assert rendered.size == (256, 256)
    assert rendered.getchannel("A").getextrema()[1] == 255


def test_geotech_monitoring_upload_and_deviations(client):
    c, _, _ = client

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "HANOMAN"
    # Horizontal block format matching 2026_Monitoring_Geotech.xlsx
    ws.append([
        "NAMA PATOK", "HNM-01", None, None, "Deviasi Harian (cm)", None, None, "Deviasi dari Base (cm)", None, None, None,
        "NAMA PATOK", "HNM-02", None, None, "Deviasi Harian (cm)",
    ])
    ws.append([
        "Koordinat", "Y", "X", "Z", "Y", "X", "Z", "Y", "X", "Z", None,
        "Koordinat", "Y", "X", "Z",
    ])
    ws.append([
        "BASE KOORDINAT", 9572677.570, 311029.260, 130.186, None, None, None, None, None, None, None,
        "BASE KOORDINAT", 9572707.326, 311050.404, 131.841,
    ])
    # Day 1 = base, Day 2 = shifted +5.9 cm Y, +0.1 cm X on HNM-02; +5.1 cm Y on HNM-01
    ws.append([
        46357, 9572677.570, 311029.260, 130.186, 0, 0, 0, 0, 0, 0, None,
        46357, 9572707.326, 311050.404, 131.841,
    ])
    ws.append([
        46358, 9572677.621, 311029.259, 130.183, None, None, None, None, None, None, None,
        46358, 9572707.385, 311050.405, 131.831,
    ])
    ws.append([
        46359, 9572677.555, 311029.260, 130.187, None, None, None, None, None, None, None,
        46359, 9572707.315, 311050.416, 131.841,
    ])

    buf = io.BytesIO()
    wb.save(buf)
    xlsx_bytes = buf.getvalue()

    # 1. Unauthenticated upload rejected
    r_unauth = c.post(
        "/api/upload/geotech",
        data={"file": (io.BytesIO(xlsx_bytes), "2026_Monitoring_Geotech.xlsx")},
        content_type="multipart/form-data",
    )
    assert r_unauth.status_code == 401

    # 2. Authenticated upload via API key succeeds
    r_up = c.post(
        "/api/upload/geotech",
        headers={"X-API-Key": "test-api-key-123"},
        data={"file": (io.BytesIO(xlsx_bytes), "2026_Monitoring_Geotech.xlsx")},
        content_type="multipart/form-data",
    )
    assert r_up.status_code == 200
    rep = r_up.get_json()["report"]
    assert rep["stakes_count"] == 2
    assert rep["inserted_rows"] == 6
    assert "HANOMAN" in rep["areas"]

    # 3. List stakes returns computed latest daily & base deviations in cm
    r_list = c.get("/api/geotech/stakes")
    assert r_list.status_code == 200
    list_data = r_list.get_json()
    assert list_data["count"] == 2
    hnm2 = next(s for s in list_data["stakes"] if s["stake_name"] == "HNM-02")
    assert -3.88 < hnm2["lat"] < -3.85
    assert 121.28 < hnm2["lon"] < 121.33
    assert hnm2["dx_base_cm"] == pytest.approx(1.2, abs=0.05)
    assert hnm2["dy_base_cm"] == pytest.approx(-1.1, abs=0.05)
    assert hnm2["within_safety_radius"] is True

    # 4. Stake history returns full chronological time series
    r_hist = c.get(f"/api/geotech/stakes/{hnm2['id']}/history")
    assert r_hist.status_code == 200
    hist = r_hist.get_json()
    assert len(hist["readings"]) == 3
    # Day 2 (index 1): Y shifted +5.9 cm from base -> Tinggi (5-10 cm)
    assert hist["readings"][1]["dy_daily_cm"] == pytest.approx(5.9, abs=0.05)
    assert hist["readings"][1]["status_category"] == "Tinggi"
    # Day 3 (index 2): Y moved from 9572707.385 to 9572707.315 (-7.0 cm)
    assert hist["readings"][2]["dy_daily_cm"] == pytest.approx(-7.0, abs=0.05)


def test_lidar_dem_filename_terrarium_encoding_and_api(client, tmp_path):
    import numpy as np
    from dem_service import encode_terrarium_rgb, parse_dem_filename

    c, _, _ = client

    parsed = parse_dem_filename("261218_dem_hanoman.tiff")
    assert parsed["date_iso"] == "2026-12-18"
    assert parsed["area"] == "HANOMAN"
    assert parsed["is_standard"] is True

    parsed2 = parse_dem_filename("261215_dem_mega_stockpile.tiff")
    assert parsed2["date_iso"] == "2026-12-15"
    assert parsed2["area"] == "MEGA STOCKPILE"

    rgb = encode_terrarium_rgb(np.array([[0.0, 150.5]], dtype=np.float32))
    assert tuple(rgb[0, 0]) == (128, 0, 0)
    assert tuple(rgb[0, 1]) == (128, 150, 128)

    dem_dir = str(tmp_path / "dem")
    dem_cache = str(tmp_path / "dem_cache")
    os.makedirs(dem_dir, exist_ok=True)
    os.makedirs(dem_cache, exist_ok=True)
    sc_app.dem_service.configure(dem_dir=dem_dir, cache_dir=dem_cache)

    r_empty = c.get("/api/dem/layers")
    assert r_empty.status_code == 200
    assert r_empty.get_json()["count"] == 0

    r_flat = c.get("/api/dem/all/tiles/15/27425/16736.png")
    assert r_flat.status_code == 200
    assert r_flat.mimetype == "image/png"
