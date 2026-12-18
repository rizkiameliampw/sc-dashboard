import json
import math
import os
import sqlite3
import time
from contextlib import contextmanager
from typing import Any, Dict, List, Optional, Sequence, Tuple

from werkzeug.security import check_password_hash, generate_password_hash

from importer import classify_geotech_daily_shift, format_indo_date, sanitize_lokasi, sanitize_upper

try:
    import psycopg2
    import psycopg2.extras
    import psycopg2.pool
except ImportError:
    psycopg2 = None


class DatabaseManager:
    """
    Dual-capable Database Manager:
    - Primary production/dev container engine: PostgreSQL + PostGIS ('postgres')
    - Local standalone/test fallback engine: SQLite WAL ('sqlite')
    """

    def __init__(self) -> None:
        self.engine = os.environ.get("DB_ENGINE", "postgres").strip().lower()
        self.pg_pool: Any = None
        self.sqlite_path = os.environ.get(
            "SQLITE_PATH",
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "data-local", "sc_survey.db"),
        )

    def configure(self, engine: Optional[str] = None, sqlite_path: Optional[str] = None) -> None:
        if engine:
            self.engine = engine.strip().lower()
        if sqlite_path:
            self.sqlite_path = sqlite_path
        if self.pg_pool is not None:
            try:
                self.pg_pool.closeall()
            except Exception:
                pass
            self.pg_pool = None

    def _ensure_pg_pool(self) -> Any:
        if self.pg_pool is not None:
            return self.pg_pool
        if psycopg2 is None:
            raise RuntimeError("psycopg2 belum terpasang untuk koneksi PostgreSQL/PostGIS.")

        host = os.environ.get("DB_HOST", "sc-dashboard-db")
        port = int(os.environ.get("DB_PORT", "5432"))
        dbname = os.environ.get("DB_NAME", "sc_survey")
        user = os.environ.get("DB_USER", "sc_user")
        password = (os.environ.get("DB_PASS") or "").strip()
        if not password:
            raise RuntimeError(
                "Environment variable DB_PASS wajib diisi - tidak ada password database default. "
                "Lihat .env.example."
            )

        last_err = None
        for _ in range(15):
            try:
                self.pg_pool = psycopg2.pool.ThreadedConnectionPool(
                    minconn=1,
                    maxconn=12,
                    host=host,
                    port=port,
                    dbname=dbname,
                    user=user,
                    password=password,
                )
                return self.pg_pool
            except Exception as err:
                last_err = err
                time.sleep(1.5)
        raise RuntimeError(f"Gagal terhubung ke PostgreSQL ({host}:{port}/{dbname}): {last_err}")

    @contextmanager
    def connection(self):
        if self.engine == "postgres":
            pool = self._ensure_pg_pool()
            conn = pool.getconn()
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                pool.putconn(conn)
        else:
            db_dir = os.path.dirname(self.sqlite_path)
            if db_dir:
                os.makedirs(db_dir, exist_ok=True)
            conn = sqlite3.connect(self.sqlite_path, timeout=30.0, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA busy_timeout = 30000")
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()

    def _ensure_sqlite_columns(self, conn: sqlite3.Connection, table: str, columns: List[Tuple[str, str]]) -> None:
        existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        for col_name, col_def in columns:
            if col_name not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}")

    def init_db(self, admin_password: str) -> None:
        if not admin_password:
            raise RuntimeError(
                "admin_password wajib diisi - tidak ada password admin default di source code."
            )
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute("CREATE EXTENSION IF NOT EXISTS postgis;")
                    cur.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm;")
                    cur.execute(
                        """
                        CREATE TABLE IF NOT EXISTS users (
                            id SERIAL PRIMARY KEY,
                            username TEXT NOT NULL UNIQUE,
                            password_hash TEXT NOT NULL,
                            role TEXT DEFAULT 'admin',
                            created_at TIMESTAMPTZ DEFAULT NOW()
                        );

                        CREATE TABLE IF NOT EXISTS upload_batches (
                            id SERIAL PRIMARY KEY,
                            batch_type TEXT NOT NULL DEFAULT 'survey',
                            filename TEXT NOT NULL,
                            uploaded_by TEXT NOT NULL DEFAULT 'system',
                            uploaded_at TIMESTAMPTZ DEFAULT NOW(),
                            total_rows INTEGER NOT NULL DEFAULT 0,
                            inserted_rows INTEGER NOT NULL DEFAULT 0,
                            updated_rows INTEGER NOT NULL DEFAULT 0,
                            skipped_duplicates INTEGER NOT NULL DEFAULT 0,
                            warning_count INTEGER NOT NULL DEFAULT 0,
                            warnings_json JSONB DEFAULT '[]'::jsonb
                        );

                        CREATE TABLE IF NOT EXISTS location_aliases (
                            alias TEXT PRIMARY KEY,
                            canonical TEXT NOT NULL,
                            updated_by TEXT DEFAULT 'admin',
                            updated_at TIMESTAMPTZ DEFAULT NOW()
                        );

                        CREATE TABLE IF NOT EXISTS survey_points (
                            id BIGSERIAL PRIMARY KEY,
                            batch_id INTEGER REFERENCES upload_batches(id) ON DELETE CASCADE,
                            feature_id TEXT NOT NULL,
                            x_utm DOUBLE PRECISION NOT NULL,
                            y_utm DOUBLE PRECISION NOT NULL,
                            z_elev DOUBLE PRECISION,
                            lon DOUBLE PRECISION NOT NULL,
                            lat DOUBLE PRECISION NOT NULL,
                            lokasi_raw TEXT,
                            lokasi TEXT NOT NULL,
                            contractor TEXT NOT NULL,
                            survey_date DATE,
                            ni DOUBLE PRECISION,
                            fe DOUBLE PRECISION,
                            mgo DOUBLE PRECISION,
                            sio2 DOUBLE PRECISION,
                            assay_updated_at TIMESTAMPTZ,
                            row_hash TEXT UNIQUE NOT NULL,
                            geom GEOMETRY(Point, 4326) NOT NULL
                        );
                        """
                    )
                    # Safe auto-migrations for existing production tables
                    cur.execute(
                        """
                        ALTER TABLE upload_batches ADD COLUMN IF NOT EXISTS batch_type TEXT NOT NULL DEFAULT 'survey';
                        ALTER TABLE upload_batches ADD COLUMN IF NOT EXISTS updated_rows INTEGER NOT NULL DEFAULT 0;

                        ALTER TABLE survey_points ADD COLUMN IF NOT EXISTS lokasi_raw TEXT;
                        ALTER TABLE survey_points ADD COLUMN IF NOT EXISTS ni DOUBLE PRECISION;
                        ALTER TABLE survey_points ADD COLUMN IF NOT EXISTS fe DOUBLE PRECISION;
                        ALTER TABLE survey_points ADD COLUMN IF NOT EXISTS mgo DOUBLE PRECISION;
                        ALTER TABLE survey_points ADD COLUMN IF NOT EXISTS sio2 DOUBLE PRECISION;
                        ALTER TABLE survey_points ADD COLUMN IF NOT EXISTS assay_updated_at TIMESTAMPTZ;

                        CREATE INDEX IF NOT EXISTS idx_sp_geom ON survey_points USING GIST (geom);
                        CREATE INDEX IF NOT EXISTS idx_sp_batch ON survey_points (batch_id);
                        CREATE INDEX IF NOT EXISTS idx_sp_date ON survey_points (survey_date);
                        CREATE INDEX IF NOT EXISTS idx_sp_lokasi ON survey_points (lokasi);
                        CREATE INDEX IF NOT EXISTS idx_sp_contractor ON survey_points (contractor);
                        CREATE INDEX IF NOT EXISTS idx_sp_ni ON survey_points (ni);
                        CREATE INDEX IF NOT EXISTS idx_sp_fid_exact ON survey_points (feature_id);
                        CREATE INDEX IF NOT EXISTS idx_sp_fid_trgm ON survey_points USING GIN (feature_id gin_trgm_ops);

                        CREATE TABLE IF NOT EXISTS geotech_stakes (
                            id SERIAL PRIMARY KEY,
                            stake_name TEXT NOT NULL UNIQUE,
                            area TEXT NOT NULL,
                            base_x DOUBLE PRECISION NOT NULL,
                            base_y DOUBLE PRECISION NOT NULL,
                            base_z DOUBLE PRECISION,
                            lon DOUBLE PRECISION NOT NULL,
                            lat DOUBLE PRECISION NOT NULL,
                            safety_radius_cm DOUBLE PRECISION NOT NULL DEFAULT 10.0,
                            updated_at TIMESTAMPTZ DEFAULT NOW()
                        );

                        CREATE TABLE IF NOT EXISTS geotech_readings (
                            id BIGSERIAL PRIMARY KEY,
                            batch_id INTEGER REFERENCES upload_batches(id) ON DELETE CASCADE,
                            stake_id INTEGER NOT NULL REFERENCES geotech_stakes(id) ON DELETE CASCADE,
                            obs_date DATE NOT NULL,
                            x_utm DOUBLE PRECISION NOT NULL,
                            y_utm DOUBLE PRECISION NOT NULL,
                            z_elev DOUBLE PRECISION,
                            UNIQUE (stake_id, obs_date)
                        );

                        CREATE INDEX IF NOT EXISTS idx_geo_readings_stake_date ON geotech_readings (stake_id, obs_date);
                        CREATE INDEX IF NOT EXISTS idx_geo_readings_batch ON geotech_readings (batch_id);
                        """
                    )
                    cur.execute("SELECT COUNT(*) FROM users;")
                    if cur.fetchone()[0] == 0:
                        cur.execute(
                            "INSERT INTO users (username, password_hash, role) VALUES (%s, %s, %s);",
                            ("admin", generate_password_hash(admin_password), "admin"),
                        )
            else:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS users (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        username TEXT NOT NULL UNIQUE,
                        password_hash TEXT NOT NULL,
                        role TEXT DEFAULT 'admin',
                        created_at TEXT DEFAULT (datetime('now','localtime'))
                    );

                    CREATE TABLE IF NOT EXISTS upload_batches (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        batch_type TEXT NOT NULL DEFAULT 'survey',
                        filename TEXT NOT NULL,
                        uploaded_by TEXT NOT NULL DEFAULT 'system',
                        uploaded_at TEXT DEFAULT (datetime('now','localtime')),
                        total_rows INTEGER NOT NULL DEFAULT 0,
                        inserted_rows INTEGER NOT NULL DEFAULT 0,
                        updated_rows INTEGER NOT NULL DEFAULT 0,
                        skipped_duplicates INTEGER NOT NULL DEFAULT 0,
                        warning_count INTEGER NOT NULL DEFAULT 0,
                        warnings_json TEXT DEFAULT '[]'
                    );

                    CREATE TABLE IF NOT EXISTS location_aliases (
                        alias TEXT PRIMARY KEY,
                        canonical TEXT NOT NULL,
                        updated_by TEXT DEFAULT 'admin',
                        updated_at TEXT DEFAULT (datetime('now','localtime'))
                    );

                    CREATE TABLE IF NOT EXISTS survey_points (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        batch_id INTEGER REFERENCES upload_batches(id) ON DELETE CASCADE,
                        feature_id TEXT NOT NULL,
                        x_utm REAL NOT NULL,
                        y_utm REAL NOT NULL,
                        z_elev REAL,
                        lon REAL NOT NULL,
                        lat REAL NOT NULL,
                        lokasi_raw TEXT,
                        lokasi TEXT NOT NULL,
                        contractor TEXT NOT NULL,
                        survey_date TEXT,
                        ni REAL,
                        fe REAL,
                        mgo REAL,
                        sio2 REAL,
                        assay_updated_at TEXT,
                        row_hash TEXT UNIQUE NOT NULL
                    );
                    """
                )
                self._ensure_sqlite_columns(
                    conn,
                    "upload_batches",
                    [
                        ("batch_type", "TEXT NOT NULL DEFAULT 'survey'"),
                        ("updated_rows", "INTEGER NOT NULL DEFAULT 0"),
                    ],
                )
                self._ensure_sqlite_columns(
                    conn,
                    "survey_points",
                    [
                        ("lokasi_raw", "TEXT"),
                        ("ni", "REAL"),
                        ("fe", "REAL"),
                        ("mgo", "REAL"),
                        ("sio2", "REAL"),
                        ("assay_updated_at", "TEXT"),
                    ],
                )
                conn.executescript(
                    """
                    CREATE INDEX IF NOT EXISTS idx_sp_batch ON survey_points (batch_id);
                    CREATE INDEX IF NOT EXISTS idx_sp_date ON survey_points (survey_date);
                    CREATE INDEX IF NOT EXISTS idx_sp_lokasi ON survey_points (lokasi);
                    CREATE INDEX IF NOT EXISTS idx_sp_contractor ON survey_points (contractor);
                    CREATE INDEX IF NOT EXISTS idx_sp_fid ON survey_points (feature_id);
                    CREATE INDEX IF NOT EXISTS idx_sp_ni ON survey_points (ni);

                    CREATE TABLE IF NOT EXISTS geotech_stakes (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        stake_name TEXT NOT NULL UNIQUE,
                        area TEXT NOT NULL,
                        base_x REAL NOT NULL,
                        base_y REAL NOT NULL,
                        base_z REAL,
                        lon REAL NOT NULL,
                        lat REAL NOT NULL,
                        safety_radius_cm REAL NOT NULL DEFAULT 10.0,
                        updated_at TEXT DEFAULT (datetime('now','localtime'))
                    );

                    CREATE TABLE IF NOT EXISTS geotech_readings (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        batch_id INTEGER REFERENCES upload_batches(id) ON DELETE CASCADE,
                        stake_id INTEGER NOT NULL REFERENCES geotech_stakes(id) ON DELETE CASCADE,
                        obs_date TEXT NOT NULL,
                        x_utm REAL NOT NULL,
                        y_utm REAL NOT NULL,
                        z_elev REAL,
                        UNIQUE (stake_id, obs_date)
                    );

                    CREATE INDEX IF NOT EXISTS idx_geo_readings_stake_date ON geotech_readings (stake_id, obs_date);
                    CREATE INDEX IF NOT EXISTS idx_geo_readings_batch ON geotech_readings (batch_id);
                    """
                )
                if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
                    conn.execute(
                        "INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)",
                        ("admin", generate_password_hash(admin_password), "admin"),
                    )

        # Clean up any legacy non-canonical Lokasi names already stored in DB
        self.resanitize_existing_locations()

    def get_location_aliases(self) -> Dict[str, str]:
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute("SELECT alias, canonical FROM location_aliases;")
                    return {r[0]: r[1] for r in cur.fetchall()}
            rows = conn.execute("SELECT alias, canonical FROM location_aliases").fetchall()
            return {r[0]: r[1] for r in rows}

    def resanitize_existing_locations(self) -> int:
        aliases = self.get_location_aliases()
        updated_total = 0
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute("SELECT DISTINCT lokasi FROM survey_points;")
                    distinct_loks = [r[0] for r in cur.fetchall()]
                    for old_lok in distinct_loks:
                        new_lok = sanitize_lokasi(old_lok, custom_aliases=aliases)
                        if new_lok != old_lok:
                            cur.execute(
                                """
                                UPDATE survey_points
                                SET lokasi_raw = COALESCE(lokasi_raw, lokasi),
                                    lokasi = %s
                                WHERE lokasi = %s;
                                """,
                                (new_lok, old_lok),
                            )
                            updated_total += cur.rowcount
            else:
                distinct_loks = [r[0] for r in conn.execute("SELECT DISTINCT lokasi FROM survey_points").fetchall()]
                for old_lok in distinct_loks:
                    new_lok = sanitize_lokasi(old_lok, custom_aliases=aliases)
                    if new_lok != old_lok:
                        cur = conn.execute(
                            """
                            UPDATE survey_points
                            SET lokasi_raw = COALESCE(lokasi_raw, lokasi),
                                lokasi = ?
                            WHERE lokasi = ?
                            """,
                            (new_lok, old_lok),
                        )
                        updated_total += cur.rowcount
        return updated_total

    def get_total_points(self) -> int:
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute("SELECT COUNT(*) FROM survey_points;")
                    return int(cur.fetchone()[0])
            return int(conn.execute("SELECT COUNT(*) FROM survey_points").fetchone()[0])

    def authenticate_local_user(self, username: str, password: str) -> Optional[Dict[str, Any]]:
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute("SELECT * FROM users WHERE username = %s;", (username,))
                    row = cur.fetchone()
            else:
                r = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
                row = dict(r) if r else None

            if row and check_password_hash(row["password_hash"], password):
                return {"id": row["id"], "username": row["username"], "role": row["role"]}
        return None

    def insert_parsed_batch(
        self,
        parsed: Dict[str, Any],
        filename: str,
        uploaded_by: str,
    ) -> Dict[str, Any]:
        """
        Mode 1 Upload (Survey Coordinates A-J, with optional K-N Ni/Fe/MgO/SiO2).
        Uses non-destructive COALESCE upsert so empty K-N cells NEVER wipe existing lab assays.
        """
        records: List[Dict[str, Any]] = parsed["records"]
        warnings: List[str] = parsed["warnings"]
        in_file_dups: int = parsed["in_file_duplicates"]
        total_rows: int = parsed["total_valid_in_file"]

        inserted = 0
        updated_existing = 0

        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO upload_batches (batch_type, filename, uploaded_by, total_rows, warning_count, warnings_json)
                        VALUES ('survey', %s, %s, %s, %s, %s::jsonb)
                        RETURNING id;
                        """,
                        (filename, uploaded_by, total_rows, len(warnings), json.dumps(warnings[:50])),
                    )
                    batch_id = int(cur.fetchone()[0])

                    chunk_size = 2500
                    for i in range(0, len(records), chunk_size):
                        chunk = records[i : i + chunk_size]
                        values = [
                            (
                                batch_id,
                                r["feature_id"],
                                r["x_utm"],
                                r["y_utm"],
                                r["z_elev"],
                                r["lon"],
                                r["lat"],
                                r.get("lokasi_raw") or r["lokasi"],
                                r["lokasi"],
                                r["contractor"],
                                r["survey_date"],
                                r.get("ni"),
                                r.get("fe"),
                                r.get("mgo"),
                                r.get("sio2"),
                                r["row_hash"],
                                r["lon"],
                                r["lat"],
                            )
                            for r in chunk
                        ]
                        ret = psycopg2.extras.execute_values(
                            cur,
                            """
                            INSERT INTO survey_points (
                                batch_id, feature_id, x_utm, y_utm, z_elev, lon, lat,
                                lokasi_raw, lokasi, contractor, survey_date,
                                ni, fe, mgo, sio2, row_hash, geom
                            )
                            VALUES %s
                            ON CONFLICT (row_hash) DO UPDATE SET
                                ni = COALESCE(EXCLUDED.ni, survey_points.ni),
                                fe = COALESCE(EXCLUDED.fe, survey_points.fe),
                                mgo = COALESCE(EXCLUDED.mgo, survey_points.mgo),
                                sio2 = COALESCE(EXCLUDED.sio2, survey_points.sio2),
                                assay_updated_at = CASE
                                    WHEN EXCLUDED.ni IS NOT NULL OR EXCLUDED.fe IS NOT NULL
                                      OR EXCLUDED.mgo IS NOT NULL OR EXCLUDED.sio2 IS NOT NULL
                                    THEN NOW()
                                    ELSE survey_points.assay_updated_at
                                END
                            WHERE (
                                (EXCLUDED.ni IS NOT NULL AND survey_points.ni IS DISTINCT FROM EXCLUDED.ni) OR
                                (EXCLUDED.fe IS NOT NULL AND survey_points.fe IS DISTINCT FROM EXCLUDED.fe) OR
                                (EXCLUDED.mgo IS NOT NULL AND survey_points.mgo IS DISTINCT FROM EXCLUDED.mgo) OR
                                (EXCLUDED.sio2 IS NOT NULL AND survey_points.sio2 IS DISTINCT FROM EXCLUDED.sio2)
                            )
                            RETURNING (xmax = 0) AS is_insert;
                            """,
                            values,
                            template=(
                                "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
                                "ST_SetSRID(ST_MakePoint(%s, %s), 4326))"
                            ),
                            page_size=2500,
                            fetch=True,
                        )
                        for row_ret in ret:
                            if row_ret[0]:
                                inserted += 1
                            else:
                                updated_existing += 1

                    skipped_total = in_file_dups + max(0, len(records) - inserted - updated_existing)
                    cur.execute(
                        """
                        UPDATE upload_batches
                        SET inserted_rows = %s, updated_rows = %s, skipped_duplicates = %s
                        WHERE id = %s;
                        """,
                        (inserted, updated_existing, skipped_total, batch_id),
                    )
            else:
                cur = conn.execute(
                    """
                    INSERT INTO upload_batches (batch_type, filename, uploaded_by, total_rows, warning_count, warnings_json)
                    VALUES ('survey', ?, ?, ?, ?, ?)
                    """,
                    (filename, uploaded_by, total_rows, len(warnings), json.dumps(warnings[:50])),
                )
                batch_id = int(cur.lastrowid)

                hashes = [r["row_hash"] for r in records]
                existing_hashes = set()
                for i in range(0, len(hashes), 900):
                    sub = hashes[i : i + 900]
                    ph = ",".join(["?"] * len(sub))
                    for row in conn.execute(f"SELECT row_hash FROM survey_points WHERE row_hash IN ({ph})", sub):
                        existing_hashes.add(row[0])

                to_insert = []
                to_update = []
                for r in records:
                    if r["row_hash"] not in existing_hashes:
                        to_insert.append(
                            (
                                batch_id,
                                r["feature_id"],
                                r["x_utm"],
                                r["y_utm"],
                                r["z_elev"],
                                r["lon"],
                                r["lat"],
                                r.get("lokasi_raw") or r["lokasi"],
                                r["lokasi"],
                                r["contractor"],
                                r["survey_date"],
                                r.get("ni"),
                                r.get("fe"),
                                r.get("mgo"),
                                r.get("sio2"),
                                r["row_hash"],
                            )
                        )
                    elif any(r.get(k) is not None for k in ("ni", "fe", "mgo", "sio2")):
                        to_update.append((r.get("ni"), r.get("fe"), r.get("mgo"), r.get("sio2"), r["row_hash"]))

                if to_insert:
                    before_ins = conn.total_changes
                    conn.executemany(
                        """
                        INSERT OR IGNORE INTO survey_points (
                            batch_id, feature_id, x_utm, y_utm, z_elev, lon, lat,
                            lokasi_raw, lokasi, contractor, survey_date,
                            ni, fe, mgo, sio2, row_hash
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        to_insert,
                    )
                    inserted = conn.total_changes - before_ins

                if to_update:
                    before_upd = conn.total_changes
                    conn.executemany(
                        """
                        UPDATE survey_points
                        SET ni = COALESCE(?, ni),
                            fe = COALESCE(?, fe),
                            mgo = COALESCE(?, mgo),
                            sio2 = COALESCE(?, sio2),
                            assay_updated_at = datetime('now','localtime')
                        WHERE row_hash = ?
                        """,
                        to_update,
                    )
                    updated_existing = conn.total_changes - before_upd

                skipped_total = in_file_dups + max(0, len(records) - inserted - updated_existing)
                conn.execute(
                    """
                    UPDATE upload_batches
                    SET inserted_rows = ?, updated_rows = ?, skipped_duplicates = ?
                    WHERE id = ?
                    """,
                    (inserted, updated_existing, skipped_total, batch_id),
                )

        return {
            "batch_id": batch_id,
            "batch_type": "survey",
            "filename": filename,
            "uploaded_by": uploaded_by,
            "total_rows": total_rows,
            "inserted_rows": inserted,
            "updated_rows": updated_existing,
            "skipped_duplicates": skipped_total,
            "warning_count": len(warnings),
            "warnings": warnings[:30],
        }

    def update_assay_batch(
        self,
        parsed: Dict[str, Any],
        filename: str,
        uploaded_by: str,
    ) -> Dict[str, Any]:
        """
        Mode 2 Upload (Lab Assay K-N update by Feature ID).
        Never overwrites existing non-null assay values with NULL; reports unmatched IDs.
        """
        records: List[Dict[str, Any]] = parsed["records"]
        warnings: List[str] = parsed["warnings"]
        total_rows: int = parsed["total_rows"]
        skipped_empty: int = parsed["skipped_empty"]

        fids = [r["feature_id"] for r in records]
        matched_fids = set()
        updated_points = 0

        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    for i in range(0, len(fids), 2000):
                        chunk_fids = fids[i : i + 2000]
                        cur.execute(
                            "SELECT DISTINCT feature_id FROM survey_points WHERE feature_id = ANY(%s);",
                            (chunk_fids,),
                        )
                        for row in cur.fetchall():
                            matched_fids.add(row[0])

                    matched_recs = [r for r in records if r["feature_id"] in matched_fids]
                    for i in range(0, len(matched_recs), 2000):
                        chunk = matched_recs[i : i + 2000]
                        vals = [(r["feature_id"], r["ni"], r["fe"], r["mgo"], r["sio2"]) for r in chunk]
                        psycopg2.extras.execute_values(
                            cur,
                            """
                            UPDATE survey_points AS sp
                            SET ni = COALESCE(v.ni, sp.ni),
                                fe = COALESCE(v.fe, sp.fe),
                                mgo = COALESCE(v.mgo, sp.mgo),
                                sio2 = COALESCE(v.sio2, sp.sio2),
                                assay_updated_at = NOW()
                            FROM (VALUES %s) AS v(feature_id, ni, fe, mgo, sio2)
                            WHERE sp.feature_id = v.feature_id;
                            """,
                            vals,
                            template="(%s, %s::double precision, %s::double precision, %s::double precision, %s::double precision)",
                            page_size=2000,
                        )
                        updated_points += cur.rowcount

                    cur.execute(
                        """
                        INSERT INTO upload_batches (
                            batch_type, filename, uploaded_by, total_rows,
                            inserted_rows, updated_rows, skipped_duplicates, warning_count, warnings_json
                        )
                        VALUES ('assay', %s, %s, %s, 0, %s, %s, %s, %s::jsonb)
                        RETURNING id;
                        """,
                        (
                            filename,
                            uploaded_by,
                            total_rows,
                            updated_points,
                            skipped_empty,
                            len(warnings),
                            json.dumps(warnings[:50]),
                        ),
                    )
                    batch_id = int(cur.fetchone()[0])
            else:
                for i in range(0, len(fids), 900):
                    chunk_fids = fids[i : i + 900]
                    ph = ",".join(["?"] * len(chunk_fids))
                    for row in conn.execute(
                        f"SELECT DISTINCT feature_id FROM survey_points WHERE feature_id IN ({ph})",
                        chunk_fids,
                    ):
                        matched_fids.add(row[0])

                matched_recs = [r for r in records if r["feature_id"] in matched_fids]
                if matched_recs:
                    before_changes = conn.total_changes
                    conn.executemany(
                        """
                        UPDATE survey_points
                        SET ni = COALESCE(?, ni),
                            fe = COALESCE(?, fe),
                            mgo = COALESCE(?, mgo),
                            sio2 = COALESCE(?, sio2),
                            assay_updated_at = datetime('now','localtime')
                        WHERE feature_id = ?
                        """,
                        [(r["ni"], r["fe"], r["mgo"], r["sio2"], r["feature_id"]) for r in matched_recs],
                    )
                    updated_points = conn.total_changes - before_changes

                cur = conn.execute(
                    """
                    INSERT INTO upload_batches (
                        batch_type, filename, uploaded_by, total_rows,
                        inserted_rows, updated_rows, skipped_duplicates, warning_count, warnings_json
                    )
                    VALUES ('assay', ?, ?, ?, 0, ?, ?, ?, ?)
                    """,
                    (
                        filename,
                        uploaded_by,
                        total_rows,
                        updated_points,
                        skipped_empty,
                        len(warnings),
                        json.dumps(warnings[:50]),
                    ),
                )
                batch_id = int(cur.lastrowid)

        unmatched = [fid for fid in fids if fid not in matched_fids]
        return {
            "batch_id": batch_id,
            "batch_type": "assay",
            "filename": filename,
            "uploaded_by": uploaded_by,
            "total_rows": total_rows,
            "matched_ids": len(matched_fids),
            "updated_points": updated_points,
            "skipped_empty_rows": skipped_empty,
            "unmatched_ids_count": len(unmatched),
            "unmatched_ids_sample": unmatched[:25],
            "warning_count": len(warnings),
            "warnings": warnings[:30],
        }

    def list_locations_admin(self) -> Dict[str, Any]:
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute("SELECT lokasi, COUNT(*) FROM survey_points GROUP BY lokasi ORDER BY lokasi ASC;")
                    locations = [{"value": r[0], "count": int(r[1])} for r in cur.fetchall()]
                    cur.execute(
                        """
                        SELECT alias, canonical, updated_by,
                               TO_CHAR(updated_at AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI')
                        FROM location_aliases
                        ORDER BY canonical ASC, alias ASC;
                        """
                    )
                    aliases = [
                        {"alias": r[0], "canonical": r[1], "updated_by": r[2], "updated_at": r[3]}
                        for r in cur.fetchall()
                    ]
            else:
                locations = [
                    {"value": r[0], "count": int(r[1])}
                    for r in conn.execute(
                        "SELECT lokasi, COUNT(*) FROM survey_points GROUP BY lokasi ORDER BY lokasi ASC"
                    ).fetchall()
                ]
                aliases = [
                    {"alias": r[0], "canonical": r[1], "updated_by": r[2], "updated_at": r[3]}
                    for r in conn.execute(
                        "SELECT alias, canonical, updated_by, updated_at FROM location_aliases ORDER BY canonical ASC, alias ASC"
                    ).fetchall()
                ]
        return {"locations": locations, "aliases": aliases}

    def merge_locations(
        self,
        sources: Sequence[str],
        target: str,
        save_alias: bool = True,
        actor: str = "admin",
    ) -> Dict[str, Any]:
        clean_target = sanitize_upper(target, default="")
        if not clean_target:
            raise ValueError("Nama lokasi tujuan tidak boleh kosong.")
        clean_sources = sorted({sanitize_upper(s) for s in sources if sanitize_upper(s) and sanitize_upper(s) != clean_target})
        if not clean_sources:
            raise ValueError("Pilih minimal satu lokasi asal yang berbeda dari lokasi tujuan.")

        updated_points = 0
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE survey_points
                        SET lokasi_raw = COALESCE(lokasi_raw, lokasi),
                            lokasi = %s
                        WHERE lokasi = ANY(%s);
                        """,
                        (clean_target, clean_sources),
                    )
                    updated_points = cur.rowcount
                    if save_alias:
                        for src in clean_sources:
                            cur.execute(
                                """
                                INSERT INTO location_aliases (alias, canonical, updated_by, updated_at)
                                VALUES (%s, %s, %s, NOW())
                                ON CONFLICT (alias) DO UPDATE SET
                                    canonical = EXCLUDED.canonical,
                                    updated_by = EXCLUDED.updated_by,
                                    updated_at = NOW();
                                """,
                                (src, clean_target, actor),
                            )
            else:
                ph = ",".join(["?"] * len(clean_sources))
                cur = conn.execute(
                    f"""
                    UPDATE survey_points
                    SET lokasi_raw = COALESCE(lokasi_raw, lokasi),
                        lokasi = ?
                    WHERE lokasi IN ({ph})
                    """,
                    [clean_target, *clean_sources],
                )
                updated_points = cur.rowcount
                if save_alias:
                    for src in clean_sources:
                        conn.execute(
                            """
                            INSERT INTO location_aliases (alias, canonical, updated_by, updated_at)
                            VALUES (?, ?, ?, datetime('now','localtime'))
                            ON CONFLICT(alias) DO UPDATE SET
                                canonical = excluded.canonical,
                                updated_by = excluded.updated_by,
                                updated_at = datetime('now','localtime')
                            """,
                            (src, clean_target, actor),
                        )

        return {
            "sources": clean_sources,
            "target": clean_target,
            "updated_points": updated_points,
            "saved_alias": save_alias,
        }

    def delete_location_alias(self, alias: str) -> bool:
        clean_alias = sanitize_upper(alias, default="")
        if not clean_alias:
            return False
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute("DELETE FROM location_aliases WHERE alias = %s;", (clean_alias,))
                    return cur.rowcount > 0
            cur = conn.execute("DELETE FROM location_aliases WHERE alias = ?", (clean_alias,))
            return cur.rowcount > 0

    def update_point_lokasi(self, point_id: int, new_lokasi: str) -> Optional[Dict[str, Any]]:
        clean_lok = sanitize_upper(new_lokasi, default="")
        if not clean_lok:
            raise ValueError("Nama lokasi baru tidak boleh kosong.")
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        """
                        UPDATE survey_points
                        SET lokasi_raw = COALESCE(lokasi_raw, lokasi),
                            lokasi = %s
                        WHERE id = %s
                        RETURNING id, feature_id, lokasi;
                        """,
                        (clean_lok, point_id),
                    )
                    row = cur.fetchone()
                    return dict(row) if row else None
            row = conn.execute("SELECT id, feature_id FROM survey_points WHERE id = ?", (point_id,)).fetchone()
            if not row:
                return None
            conn.execute(
                """
                UPDATE survey_points
                SET lokasi_raw = COALESCE(lokasi_raw, lokasi),
                    lokasi = ?
                WHERE id = ?
                """,
                (clean_lok, point_id),
            )
            return {"id": int(row["id"]), "feature_id": row["feature_id"], "lokasi": clean_lok}

    def list_batches(self, limit: int = 30) -> List[Dict[str, Any]]:
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT b.id, b.batch_type, b.filename, b.uploaded_by,
                               TO_CHAR(b.uploaded_at AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI') AS uploaded_at,
                               b.total_rows, b.inserted_rows, b.updated_rows, b.skipped_duplicates,
                               b.warning_count, b.warnings_json,
                               COUNT(p.id) AS active_points
                        FROM upload_batches b
                        LEFT JOIN survey_points p ON p.batch_id = b.id
                        GROUP BY b.id
                        ORDER BY b.id DESC
                        LIMIT %s;
                        """,
                        (limit,),
                    )
                    rows = [dict(r) for r in cur.fetchall()]
            else:
                cur = conn.execute(
                    """
                    SELECT b.id, b.batch_type, b.filename, b.uploaded_by, b.uploaded_at,
                           b.total_rows, b.inserted_rows, b.updated_rows, b.skipped_duplicates,
                           b.warning_count, b.warnings_json,
                           COUNT(p.id) AS active_points
                    FROM upload_batches b
                    LEFT JOIN survey_points p ON p.batch_id = b.id
                    GROUP BY b.id
                    ORDER BY b.id DESC
                    LIMIT ?
                    """,
                    (limit,),
                )
                rows = [dict(r) for r in cur.fetchall()]

        for r in rows:
            if isinstance(r.get("warnings_json"), str):
                try:
                    r["warnings"] = json.loads(r["warnings_json"])
                except Exception:
                    r["warnings"] = []
            else:
                r["warnings"] = r.get("warnings_json") or []
            r.pop("warnings_json", None)
            r["active_points"] = int(r.get("active_points") or 0)
            r["updated_rows"] = int(r.get("updated_rows") or 0)
        return rows

    def delete_batch(self, batch_id: int) -> Optional[Dict[str, Any]]:
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute("SELECT id, filename, batch_type FROM upload_batches WHERE id = %s;", (batch_id,))
                    batch = cur.fetchone()
                    if not batch:
                        return None
                    cur.execute("SELECT COUNT(*) AS cnt FROM survey_points WHERE batch_id = %s;", (batch_id,))
                    deleted_pts = int(cur.fetchone()["cnt"])
                    cur.execute("DELETE FROM upload_batches WHERE id = %s;", (batch_id,))
                    return {"batch_id": batch_id, "filename": batch["filename"], "deleted_points": deleted_pts}
            else:
                batch = conn.execute(
                    "SELECT id, filename, batch_type FROM upload_batches WHERE id = ?", (batch_id,)
                ).fetchone()
                if not batch:
                    return None
                deleted_pts = int(
                    conn.execute("SELECT COUNT(*) FROM survey_points WHERE batch_id = ?", (batch_id,)).fetchone()[0]
                )
                conn.execute("DELETE FROM upload_batches WHERE id = ?", (batch_id,))
                return {"batch_id": batch_id, "filename": batch["filename"], "deleted_points": deleted_pts}

    def get_filter_metadata(self) -> Dict[str, Any]:
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute("SELECT lokasi, COUNT(*) FROM survey_points GROUP BY lokasi ORDER BY lokasi ASC;")
                    lokasi = [{"value": r[0], "count": int(r[1])} for r in cur.fetchall()]

                    cur.execute("SELECT contractor, COUNT(*) FROM survey_points GROUP BY contractor ORDER BY contractor ASC;")
                    contractors = [{"value": r[0], "count": int(r[1])} for r in cur.fetchall()]

                    cur.execute(
                        """
                        SELECT COUNT(*), MIN(survey_date)::text, MAX(survey_date)::text,
                               MIN(z_elev), MAX(z_elev),
                               COUNT(CASE WHEN ni IS NOT NULL OR fe IS NOT NULL OR mgo IS NOT NULL OR sio2 IS NOT NULL THEN 1 END),
                               MIN(ni), MAX(ni)
                        FROM survey_points;
                        """
                    )
                    total, min_dt, max_dt, min_z, max_z, assay_cnt, min_ni, max_ni = cur.fetchone()

                    cur.execute(
                        """
                        SELECT TO_CHAR(survey_date, 'YYYY-MM') AS ym, COUNT(*)
                        FROM survey_points
                        WHERE survey_date IS NOT NULL
                        GROUP BY ym
                        ORDER BY ym DESC;
                        """
                    )
                    months = [{"ym": r[0], "count": int(r[1])} for r in cur.fetchall()]
            else:
                lokasi = [
                    {"value": r[0], "count": int(r[1])}
                    for r in conn.execute(
                        "SELECT lokasi, COUNT(*) FROM survey_points GROUP BY lokasi ORDER BY lokasi ASC"
                    ).fetchall()
                ]
                contractors = [
                    {"value": r[0], "count": int(r[1])}
                    for r in conn.execute(
                        "SELECT contractor, COUNT(*) FROM survey_points GROUP BY contractor ORDER BY contractor ASC"
                    ).fetchall()
                ]
                total, min_dt, max_dt, min_z, max_z, assay_cnt, min_ni, max_ni = conn.execute(
                    """
                    SELECT COUNT(*), MIN(survey_date), MAX(survey_date),
                           MIN(z_elev), MAX(z_elev),
                           SUM(CASE WHEN ni IS NOT NULL OR fe IS NOT NULL OR mgo IS NOT NULL OR sio2 IS NOT NULL THEN 1 ELSE 0 END),
                           MIN(ni), MAX(ni)
                    FROM survey_points
                    """
                ).fetchone()
                months = [
                    {"ym": r[0], "count": int(r[1])}
                    for r in conn.execute(
                        """
                        SELECT substr(survey_date, 1, 7) AS ym, COUNT(*)
                        FROM survey_points
                        WHERE survey_date IS NOT NULL AND survey_date != ''
                        GROUP BY ym
                        ORDER BY ym DESC
                        """
                    ).fetchall()
                ]

        batches = self.list_batches(limit=1)
        return {
            "total_points": int(total or 0),
            "assay_points": int(assay_cnt or 0),
            "lokasi": lokasi,
            "contractors": contractors,
            "min_date": min_dt,
            "max_date": max_dt,
            "min_date_indo": format_indo_date(min_dt),
            "max_date_indo": format_indo_date(max_dt),
            "min_z": round(float(min_z), 3) if min_z is not None else None,
            "max_z": round(float(max_z), 3) if max_z is not None else None,
            "min_ni": round(float(min_ni), 3) if min_ni is not None else None,
            "max_ni": round(float(max_ni), 3) if max_ni is not None else None,
            "months": months,
            "last_batch": batches[0] if batches else None,
        }

    def _build_where_clause(
        self,
        id_query: str = "",
        lokasi_list: Optional[Sequence[str]] = None,
        contractor_list: Optional[Sequence[str]] = None,
        date_from: str = "",
        date_to: str = "",
        month: str = "",
        assay_status: str = "",
        ni_min: Optional[float] = None,
        ni_max: Optional[float] = None,
    ) -> Tuple[str, List[Any]]:
        ph = "%s" if self.engine == "postgres" else "?"
        clauses: List[str] = []
        params: List[Any] = []

        if id_query:
            tokens = [t.strip().upper() for t in id_query.replace(",", " ").split() if t.strip()]
            if len(tokens) == 1:
                op = "ILIKE" if self.engine == "postgres" else "LIKE"
                clauses.append(f"feature_id {op} {ph}")
                params.append(f"%{tokens[0]}%")
            elif len(tokens) > 1:
                sub = []
                op = "ILIKE" if self.engine == "postgres" else "LIKE"
                for tok in tokens[:25]:
                    sub.append(f"feature_id {op} {ph}")
                    params.append(f"%{tok}%")
                clauses.append("(" + " OR ".join(sub) + ")")

        if lokasi_list:
            clean_lok = [v.strip().upper() for v in lokasi_list if v and v.strip()]
            if clean_lok:
                placeholders = ", ".join([ph] * len(clean_lok))
                clauses.append(f"lokasi IN ({placeholders})")
                params.extend(clean_lok)

        if contractor_list:
            clean_con = [v.strip().upper() for v in contractor_list if v and v.strip()]
            if clean_con:
                placeholders = ", ".join([ph] * len(clean_con))
                clauses.append(f"contractor IN ({placeholders})")
                params.extend(clean_con)

        if month and len(month) == 7:
            if self.engine == "postgres":
                clauses.append(f"TO_CHAR(survey_date, 'YYYY-MM') = {ph}")
            else:
                clauses.append(f"substr(survey_date, 1, 7) = {ph}")
            params.append(month)
        else:
            if date_from:
                clauses.append(f"survey_date >= {ph}")
                params.append(date_from)
            if date_to:
                clauses.append(f"survey_date <= {ph}")
                params.append(date_to)

        if assay_status == "filled":
            clauses.append("(ni IS NOT NULL OR fe IS NOT NULL OR mgo IS NOT NULL OR sio2 IS NOT NULL)")
        elif assay_status == "empty":
            clauses.append("(ni IS NULL AND fe IS NULL AND mgo IS NULL AND sio2 IS NULL)")

        if ni_min is not None:
            clauses.append(f"ni >= {ph}")
            params.append(float(ni_min))
        if ni_max is not None:
            clauses.append(f"ni <= {ph}")
            params.append(float(ni_max))

        where_sql = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        return where_sql, params

    def query_points_compact(
        self,
        id_query: str = "",
        lokasi_list: Optional[Sequence[str]] = None,
        contractor_list: Optional[Sequence[str]] = None,
        date_from: str = "",
        date_to: str = "",
        month: str = "",
        assay_status: str = "",
        ni_min: Optional[float] = None,
        ni_max: Optional[float] = None,
    ) -> Dict[str, Any]:
        where_sql, params = self._build_where_clause(
            id_query=id_query,
            lokasi_list=lokasi_list,
            contractor_list=contractor_list,
            date_from=date_from,
            date_to=date_to,
            month=month,
            assay_status=assay_status,
            ni_min=ni_min,
            ni_max=ni_max,
        )
        date_expr = "survey_date::text" if self.engine == "postgres" else "survey_date"
        sql = f"""
            SELECT id, lon, lat, x_utm, y_utm, z_elev, feature_id, lokasi, contractor, {date_expr},
                   ni, fe, mgo, sio2
            FROM survey_points
            {where_sql}
            ORDER BY survey_date ASC, id ASC
        """

        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute(sql, params)
                    raw_rows = cur.fetchall()
            else:
                raw_rows = conn.execute(sql, params).fetchall()

        lokasi_dict: List[str] = []
        lokasi_idx_map: Dict[str, int] = {}
        contractor_dict: List[str] = []
        contractor_idx_map: Dict[str, int] = {}

        compact_rows: List[List[Any]] = []
        min_lon, min_lat = 999.0, 999.0
        max_lon, max_lat = -999.0, -999.0
        z_sum = 0.0
        z_count = 0
        z_min: Optional[float] = None
        z_max: Optional[float] = None

        assay_count = 0
        ni_sum = 0.0
        ni_cnt = 0
        elem_bounds: Dict[str, List[Optional[float]]] = {
            "ni": [None, None],
            "fe": [None, None],
            "mgo": [None, None],
            "sio2": [None, None],
        }

        for r in raw_rows:
            pid, lon, lat, x_utm, y_utm, z_elev, fid, lok, con, dt_str, ni, fe, mgo, sio2 = r
            lon_f = float(lon)
            lat_f = float(lat)
            if lon_f < min_lon:
                min_lon = lon_f
            if lon_f > max_lon:
                max_lon = lon_f
            if lat_f < min_lat:
                min_lat = lat_f
            if lat_f > max_lat:
                max_lat = lat_f

            if z_elev is not None:
                zf = float(z_elev)
                z_sum += zf
                z_count += 1
                if z_min is None or zf < z_min:
                    z_min = zf
                if z_max is None or zf > z_max:
                    z_max = zf
                z_out: Optional[float] = round(zf, 3)
            else:
                z_out = None

            ni_out = round(float(ni), 3) if ni is not None else None
            fe_out = round(float(fe), 3) if fe is not None else None
            mgo_out = round(float(mgo), 3) if mgo is not None else None
            sio2_out = round(float(sio2), 3) if sio2 is not None else None

            if ni_out is not None or fe_out is not None or mgo_out is not None or sio2_out is not None:
                assay_count += 1
            if ni_out is not None:
                ni_sum += ni_out
                ni_cnt += 1

            for key, val in (("ni", ni_out), ("fe", fe_out), ("mgo", mgo_out), ("sio2", sio2_out)):
                if val is not None:
                    b = elem_bounds[key]
                    if b[0] is None or val < b[0]:
                        b[0] = val
                    if b[1] is None or val > b[1]:
                        b[1] = val

            l_idx = lokasi_idx_map.get(lok)
            if l_idx is None:
                l_idx = len(lokasi_dict)
                lokasi_idx_map[lok] = l_idx
                lokasi_dict.append(lok)

            c_idx = contractor_idx_map.get(con)
            if c_idx is None:
                c_idx = len(contractor_dict)
                contractor_idx_map[con] = c_idx
                contractor_dict.append(con)

            compact_rows.append(
                [
                    int(pid),
                    round(lon_f, 7),
                    round(lat_f, 7),
                    round(float(x_utm), 3),
                    round(float(y_utm), 3),
                    z_out,
                    fid,
                    l_idx,
                    c_idx,
                    dt_str or "",
                    ni_out,
                    fe_out,
                    mgo_out,
                    sio2_out,
                ]
            )

        bbox = [min_lon, min_lat, max_lon, max_lat] if compact_rows else None
        return {
            "count": len(compact_rows),
            "bbox": bbox,
            "stats": {
                "z_min": round(z_min, 3) if z_min is not None else None,
                "z_max": round(z_max, 3) if z_max is not None else None,
                "z_avg": round(z_sum / z_count, 2) if z_count > 0 else None,
                "lokasi_count": len(lokasi_dict),
                "contractor_count": len(contractor_dict),
                "assay_count": assay_count,
                "ni_avg": round(ni_sum / ni_cnt, 2) if ni_cnt > 0 else None,
                "ni_min": elem_bounds["ni"][0],
                "ni_max": elem_bounds["ni"][1],
                "fe_min": elem_bounds["fe"][0],
                "fe_max": elem_bounds["fe"][1],
                "mgo_min": elem_bounds["mgo"][0],
                "mgo_max": elem_bounds["mgo"][1],
                "sio2_min": elem_bounds["sio2"][0],
                "sio2_max": elem_bounds["sio2"][1],
            },
            "lokasi_dict": lokasi_dict,
            "contractor_dict": contractor_dict,
            "columns": ["id", "lon", "lat", "x", "y", "z", "fid", "lok", "con", "dt", "ni", "fe", "mgo", "sio2"],
            "rows": compact_rows,
        }

    def search_ids(self, query: str, limit: int = 20) -> List[Dict[str, Any]]:
        q = query.strip().upper()
        if not q:
            return []
        ph = "%s" if self.engine == "postgres" else "?"
        op = "ILIKE" if self.engine == "postgres" else "LIKE"
        date_expr = "survey_date::text" if self.engine == "postgres" else "survey_date"
        sql = f"""
            SELECT id, feature_id, lon, lat, x_utm, y_utm, z_elev, lokasi, contractor,
                   {date_expr} AS survey_date, ni, fe, mgo, sio2
            FROM survey_points
            WHERE feature_id {op} {ph}
            ORDER BY
                CASE WHEN feature_id = {ph} THEN 0
                     WHEN feature_id LIKE {ph} THEN 1
                     ELSE 2 END,
                survey_date DESC NULLS LAST,
                id DESC
            LIMIT {int(limit)}
        """
        if self.engine == "sqlite":
            sql = sql.replace(" NULLS LAST", "")
        params = [f"%{q}%", q, f"{q}%"]

        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(sql, params)
                    rows = [dict(r) for r in cur.fetchall()]
            else:
                rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

        for r in rows:
            r["date_indo"] = format_indo_date(r.get("survey_date"))
        return rows

    # ── GEOTECH SLOPE MONITORING STAKES ───────────────────────────────────────
    @staticmethod
    def _enrich_geotech_series(stake: Dict[str, Any], raw_readings: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        base_x = float(stake["base_x"])
        base_y = float(stake["base_y"])
        base_z = float(stake["base_z"]) if stake.get("base_z") is not None else None
        safety_r = float(stake.get("safety_radius_cm") or 10.0)

        enriched: List[Dict[str, Any]] = []
        prev_x = base_x
        prev_y = base_y
        prev_z = base_z

        for idx, rd in enumerate(raw_readings):
            x = float(rd["x_utm"])
            y = float(rd["y_utm"])
            z = float(rd["z_elev"]) if rd.get("z_elev") is not None else None

            dx_base_cm = round((x - base_x) * 100.0, 2)
            dy_base_cm = round((y - base_y) * 100.0, 2)
            dz_base_cm = round((z - base_z) * 100.0, 2) if (z is not None and base_z is not None) else None
            r_base_cm = round(math.hypot(dx_base_cm, dy_base_cm), 2)

            if idx == 0:
                dx_daily_cm = dx_base_cm
                dy_daily_cm = dy_base_cm
                dz_daily_cm = dz_base_cm
            else:
                dx_daily_cm = round((x - prev_x) * 100.0, 2)
                dy_daily_cm = round((y - prev_y) * 100.0, 2)
                dz_daily_cm = round((z - prev_z) * 100.0, 2) if (z is not None and prev_z is not None) else None
            r_daily_cm = round(math.hypot(dx_daily_cm, dy_daily_cm), 2)

            cat, color = classify_geotech_daily_shift(r_daily_cm)
            obs_date = str(rd["obs_date"])[:10]
            enriched.append(
                {
                    "obs_date": obs_date,
                    "date_indo": format_indo_date(obs_date),
                    "x_utm": round(x, 4),
                    "y_utm": round(y, 4),
                    "z_elev": round(z, 4) if z is not None else None,
                    "dx_daily_cm": dx_daily_cm,
                    "dy_daily_cm": dy_daily_cm,
                    "dz_daily_cm": dz_daily_cm,
                    "r_daily_cm": r_daily_cm,
                    "dx_base_cm": dx_base_cm,
                    "dy_base_cm": dy_base_cm,
                    "dz_base_cm": dz_base_cm,
                    "r_base_cm": r_base_cm,
                    "status_category": cat,
                    "status_color": color,
                    "within_safety_radius": r_base_cm <= safety_r,
                }
            )
            prev_x, prev_y, prev_z = x, y, z

        return enriched

    def upsert_geotech_batch(
        self,
        parsed: Dict[str, Any],
        filename: str,
        uploaded_by: str = "admin",
    ) -> Dict[str, Any]:
        stakes = parsed.get("stakes") or []
        readings = parsed.get("readings") or []
        warnings = parsed.get("warnings") or []
        areas = parsed.get("areas") or []

        inserted_rows = 0
        updated_rows = 0

        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO upload_batches
                            (batch_type, filename, uploaded_by, total_rows, inserted_rows, updated_rows,
                             skipped_duplicates, warning_count, warnings_json)
                        VALUES (%s, %s, %s, %s, 0, 0, 0, %s, %s::jsonb)
                        RETURNING id;
                        """,
                        ("geotech", filename, uploaded_by, len(readings), len(warnings), json.dumps(warnings)),
                    )
                    batch_id = cur.fetchone()[0]

                    stake_id_map: Dict[str, int] = {}
                    for st in stakes:
                        cur.execute(
                            """
                            INSERT INTO geotech_stakes
                                (stake_name, area, base_x, base_y, base_z, lon, lat, safety_radius_cm, updated_at)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
                            ON CONFLICT (stake_name) DO UPDATE SET
                                area = EXCLUDED.area,
                                base_x = EXCLUDED.base_x,
                                base_y = EXCLUDED.base_y,
                                base_z = EXCLUDED.base_z,
                                lon = EXCLUDED.lon,
                                lat = EXCLUDED.lat,
                                safety_radius_cm = EXCLUDED.safety_radius_cm,
                                updated_at = NOW()
                            RETURNING id;
                            """,
                            (
                                st["stake_name"],
                                st["area"],
                                st["base_x"],
                                st["base_y"],
                                st["base_z"],
                                st["lon"],
                                st["lat"],
                                st.get("safety_radius_cm", 10.0),
                            ),
                        )
                        stake_id_map[st["stake_name"]] = int(cur.fetchone()[0])

                    for rd in readings:
                        sid = stake_id_map.get(rd["stake_name"])
                        if sid is None:
                            continue
                        cur.execute(
                            """
                            INSERT INTO geotech_readings (batch_id, stake_id, obs_date, x_utm, y_utm, z_elev)
                            VALUES (%s, %s, %s, %s, %s, %s)
                            ON CONFLICT (stake_id, obs_date) DO UPDATE SET
                                batch_id = EXCLUDED.batch_id,
                                x_utm = EXCLUDED.x_utm,
                                y_utm = EXCLUDED.y_utm,
                                z_elev = EXCLUDED.z_elev
                            RETURNING (xmax = 0) AS is_insert;
                            """,
                            (batch_id, sid, rd["obs_date"], rd["x_utm"], rd["y_utm"], rd["z_elev"]),
                        )
                        is_insert = bool(cur.fetchone()[0])
                        if is_insert:
                            inserted_rows += 1
                        else:
                            updated_rows += 1

                    cur.execute(
                        "UPDATE upload_batches SET inserted_rows = %s, updated_rows = %s WHERE id = %s;",
                        (inserted_rows, updated_rows, batch_id),
                    )
            else:
                cur = conn.execute(
                    """
                    INSERT INTO upload_batches
                        (batch_type, filename, uploaded_by, total_rows, inserted_rows, updated_rows,
                         skipped_duplicates, warning_count, warnings_json)
                    VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?)
                    """,
                    ("geotech", filename, uploaded_by, len(readings), len(warnings), json.dumps(warnings)),
                )
                batch_id = int(cur.lastrowid)

                stake_id_map = {}
                for st in stakes:
                    conn.execute(
                        """
                        INSERT INTO geotech_stakes
                            (stake_name, area, base_x, base_y, base_z, lon, lat, safety_radius_cm, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
                        ON CONFLICT(stake_name) DO UPDATE SET
                            area = excluded.area,
                            base_x = excluded.base_x,
                            base_y = excluded.base_y,
                            base_z = excluded.base_z,
                            lon = excluded.lon,
                            lat = excluded.lat,
                            safety_radius_cm = excluded.safety_radius_cm,
                            updated_at = datetime('now','localtime')
                        """,
                        (
                            st["stake_name"],
                            st["area"],
                            st["base_x"],
                            st["base_y"],
                            st["base_z"],
                            st["lon"],
                            st["lat"],
                            st.get("safety_radius_cm", 10.0),
                        ),
                    )
                    row = conn.execute(
                        "SELECT id FROM geotech_stakes WHERE stake_name = ?",
                        (st["stake_name"],),
                    ).fetchone()
                    stake_id_map[st["stake_name"]] = int(row[0])

                for rd in readings:
                    sid = stake_id_map.get(rd["stake_name"])
                    if sid is None:
                        continue
                    ex = conn.execute(
                        "SELECT id FROM geotech_readings WHERE stake_id = ? AND obs_date = ?",
                        (sid, rd["obs_date"]),
                    ).fetchone()
                    if ex:
                        conn.execute(
                            """
                            UPDATE geotech_readings
                            SET batch_id = ?, x_utm = ?, y_utm = ?, z_elev = ?
                            WHERE id = ?
                            """,
                            (batch_id, rd["x_utm"], rd["y_utm"], rd["z_elev"], int(ex[0])),
                        )
                        updated_rows += 1
                    else:
                        conn.execute(
                            """
                            INSERT INTO geotech_readings (batch_id, stake_id, obs_date, x_utm, y_utm, z_elev)
                            VALUES (?, ?, ?, ?, ?, ?)
                            """,
                            (batch_id, sid, rd["obs_date"], rd["x_utm"], rd["y_utm"], rd["z_elev"]),
                        )
                        inserted_rows += 1

                conn.execute(
                    "UPDATE upload_batches SET inserted_rows = ?, updated_rows = ? WHERE id = ?",
                    (inserted_rows, updated_rows, batch_id),
                )

        return {
            "batch_id": batch_id,
            "filename": filename,
            "areas": areas,
            "stakes_count": len(stakes),
            "total_rows": len(readings),
            "inserted_rows": inserted_rows,
            "updated_rows": updated_rows,
            "warning_count": len(warnings),
            "warnings": warnings[:25],
        }

    def list_geotech_stakes(self) -> Dict[str, Any]:
        date_expr = "obs_date::text" if self.engine == "postgres" else "obs_date"
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT id, stake_name, area, base_x, base_y, base_z, lon, lat, safety_radius_cm
                        FROM geotech_stakes
                        ORDER BY area ASC, stake_name ASC;
                        """
                    )
                    stakes = [dict(r) for r in cur.fetchall()]
                    cur.execute(
                        f"""
                        SELECT stake_id, {date_expr} AS obs_date, x_utm, y_utm, z_elev
                        FROM geotech_readings
                        ORDER BY stake_id ASC, obs_date ASC;
                        """
                    )
                    all_readings = [dict(r) for r in cur.fetchall()]
            else:
                stakes = [
                    dict(r)
                    for r in conn.execute(
                        """
                        SELECT id, stake_name, area, base_x, base_y, base_z, lon, lat, safety_radius_cm
                        FROM geotech_stakes
                        ORDER BY area ASC, stake_name ASC
                        """
                    ).fetchall()
                ]
                all_readings = [
                    dict(r)
                    for r in conn.execute(
                        f"""
                        SELECT stake_id, {date_expr} AS obs_date, x_utm, y_utm, z_elev
                        FROM geotech_readings
                        ORDER BY stake_id ASC, obs_date ASC
                        """
                    ).fetchall()
                ]

        readings_by_stake: Dict[int, List[Dict[str, Any]]] = {}
        for rd in all_readings:
            readings_by_stake.setdefault(int(rd["stake_id"]), []).append(rd)

        result_stakes: List[Dict[str, Any]] = []
        min_lon = min_lat = float("inf")
        max_lon = max_lat = float("-inf")
        areas = set()

        for st in stakes:
            sid = int(st["id"])
            series = self._enrich_geotech_series(st, readings_by_stake.get(sid, []))
            latest = series[-1] if series else None
            lon_f = float(st["lon"])
            lat_f = float(st["lat"])
            if lon_f < min_lon:
                min_lon = lon_f
            if lon_f > max_lon:
                max_lon = lon_f
            if lat_f < min_lat:
                min_lat = lat_f
            if lat_f > max_lat:
                max_lat = lat_f
            areas.add(st["area"])

            result_stakes.append(
                {
                    "id": sid,
                    "stake_name": st["stake_name"],
                    "area": st["area"],
                    "base_x": round(float(st["base_x"]), 4),
                    "base_y": round(float(st["base_y"]), 4),
                    "base_z": round(float(st["base_z"]), 4) if st["base_z"] is not None else None,
                    "lon": round(lon_f, 7),
                    "lat": round(lat_f, 7),
                    "safety_radius_cm": float(st.get("safety_radius_cm") or 10.0),
                    "reading_count": len(series),
                    "latest_date": latest["obs_date"] if latest else None,
                    "latest_date_indo": latest["date_indo"] if latest else "-",
                    "dx_daily_cm": latest["dx_daily_cm"] if latest else 0.0,
                    "dy_daily_cm": latest["dy_daily_cm"] if latest else 0.0,
                    "dz_daily_cm": latest["dz_daily_cm"] if latest else None,
                    "r_daily_cm": latest["r_daily_cm"] if latest else 0.0,
                    "dx_base_cm": latest["dx_base_cm"] if latest else 0.0,
                    "dy_base_cm": latest["dy_base_cm"] if latest else 0.0,
                    "dz_base_cm": latest["dz_base_cm"] if latest else None,
                    "r_base_cm": latest["r_base_cm"] if latest else 0.0,
                    "status_category": latest["status_category"] if latest else "Aman",
                    "status_color": latest["status_color"] if latest else "#16a34a",
                    "within_safety_radius": latest["within_safety_radius"] if latest else True,
                }
            )

        bbox = [min_lon, min_lat, max_lon, max_lat] if result_stakes else None
        return {
            "count": len(result_stakes),
            "areas": sorted(areas),
            "bbox": bbox,
            "stakes": result_stakes,
        }

    def get_geotech_stake_history(self, stake_id: int) -> Optional[Dict[str, Any]]:
        ph = "%s" if self.engine == "postgres" else "?"
        date_expr = "obs_date::text" if self.engine == "postgres" else "obs_date"
        with self.connection() as conn:
            if self.engine == "postgres":
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        f"""
                        SELECT id, stake_name, area, base_x, base_y, base_z, lon, lat, safety_radius_cm
                        FROM geotech_stakes
                        WHERE id = {ph};
                        """,
                        (stake_id,),
                    )
                    st = cur.fetchone()
                    if not st:
                        return None
                    st = dict(st)
                    cur.execute(
                        f"""
                        SELECT {date_expr} AS obs_date, x_utm, y_utm, z_elev
                        FROM geotech_readings
                        WHERE stake_id = {ph}
                        ORDER BY obs_date ASC;
                        """,
                        (stake_id,),
                    )
                    raw_readings = [dict(r) for r in cur.fetchall()]
            else:
                row = conn.execute(
                    f"""
                    SELECT id, stake_name, area, base_x, base_y, base_z, lon, lat, safety_radius_cm
                    FROM geotech_stakes
                    WHERE id = {ph}
                    """,
                    (stake_id,),
                ).fetchone()
                if not row:
                    return None
                st = dict(row)
                raw_readings = [
                    dict(r)
                    for r in conn.execute(
                        f"""
                        SELECT {date_expr} AS obs_date, x_utm, y_utm, z_elev
                        FROM geotech_readings
                        WHERE stake_id = {ph}
                        ORDER BY obs_date ASC
                        """,
                        (stake_id,),
                    ).fetchall()
                ]

        series = self._enrich_geotech_series(st, raw_readings)
        latest = series[-1] if series else None
        return {
            "stake": {
                "id": int(st["id"]),
                "stake_name": st["stake_name"],
                "area": st["area"],
                "base_x": round(float(st["base_x"]), 4),
                "base_y": round(float(st["base_y"]), 4),
                "base_z": round(float(st["base_z"]), 4) if st["base_z"] is not None else None,
                "lon": round(float(st["lon"]), 7),
                "lat": round(float(st["lat"]), 7),
                "safety_radius_cm": float(st.get("safety_radius_cm") or 10.0),
                "reading_count": len(series),
                "latest": latest,
            },
            "readings": series,
        }


db_manager = DatabaseManager()
