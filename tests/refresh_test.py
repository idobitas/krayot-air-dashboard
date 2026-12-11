"""Mock tests for the nightly 4-day refresh in scripts/fetch_sviva.py (no network, no repo writes).
Run: python tests/refresh_test.py"""
import asyncio, importlib.util, json, sys, tempfile, types
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace as NS

ROOT = Path(__file__).resolve().parent.parent
# the script imports aiohttp / py-air-sviva-api at module level; stub them when not installed
for mod in ("aiohttp", "air_sviva_api", "air_sviva_api.client"):
    try:
        __import__(mod)
    except ImportError:
        m = types.ModuleType(mod); sys.modules[mod] = m
        if mod == "air_sviva_api.client":
            m.SvivaAirClient = object
spec = importlib.util.spec_from_file_location("fetch_sviva", ROOT / "scripts" / "fetch_sviva.py")
fs = importlib.util.module_from_spec(spec); spec.loader.exec_module(fs)

passes = fails = 0
def ok(cond, msg):
    global passes, fails
    if cond: passes += 1
    else: fails += 1; print("FAIL:", msg)

TZ = timezone(timedelta(hours=2))
H1, H2, H3 = (datetime(2026, 11, 22, h, 0, tzinfo=TZ) for h in (10, 11, 12))
iso = lambda d: d.isoformat()

def recs(start, n, pm=10.0, valid=True, step=5):
    """n 5-min API records from `start`, one PM2.5 channel."""
    return [NS(datetime=(start + timedelta(minutes=step * i)).isoformat(),
               channels=[NS(name="PM2.5", value=pm, units="µg/m³", valid=valid)]) for i in range(n)]

class Fake:
    def __init__(self, data): self.data = data
    async def get_station_average(self, api_id, **kw): return NS(data=self.data)

run = lambda c: asyncio.run(c)

# 1) trigger: first run at/after 03:00 Israel time, once per calendar day; --refresh-4d forces it
il = fs.IL_TZ
ok(not fs.refresh_due({}, now=datetime(2026, 11, 25, 2, 50, tzinfo=il)), "no refresh before 03:00")
ok(fs.refresh_due({"lastRefreshDate": "2026-11-24"}, now=datetime(2026, 11, 25, 3, 5, tzinfo=il)), "refresh on first run after 03:00")
ok(not fs.refresh_due({"lastRefreshDate": "2026-11-25"}, now=datetime(2026, 11, 25, 9, 0, tzinfo=il)), "only once per day")
ok(fs.refresh_due({"lastRefreshDate": "2026-11-25"}, now=datetime(2026, 11, 25, 9, 0, tzinfo=il), force=True), "--refresh-4d forces it")
ok(fs.REGULAR_DAYS == 1 and fs.REFRESH_DAYS == 4 and fs.REFRESH_HOUR == 3, "windows: 1 day regular, 4 days nightly, at 03:00")

# 2) covered_hours: only complete hours with >= half the records; partial / empty responses cover nothing
full = recs(H1, 12) + recs(H2, 12) + recs(H3, 2)
cov = fs.covered_hours(NS(data=full))
ok(iso(H1) in cov and iso(H2) in cov and iso(H3) not in cov, f"covered = full complete hours only ({sorted(cov)})")
ok(iso(H1) not in fs.covered_hours(NS(data=recs(H1, 3) + recs(H2, 12) + recs(H3, 12))), "3 records do not cover an hour")
ok(fs.covered_hours(NS(data=[])) == set() and fs.covered_hours(NS(data=None)) == set(), "empty / failed response covers nothing")

# 3) invalidated hour (all records valid=False) is purged; an hour the API did not return is kept
existing = [{"t": iso(H1), "PM25": 99.0}, {"t": iso(H2), "PM25": 20.0}, {"t": iso(H3), "PM25": 30.0}]
api = recs(H1, 12, pm=99.0, valid=False) + recs(H2, 12, pm=21.0) + recs(H3, 12, pm=31.0) + recs(H3 + timedelta(hours=1), 12)
purged = set()
rows, _ = run(fs.fetch_reference(Fake(api), 1, existing, False, days_back=4, purged_out=purged))
ts = {r["t"] for r in rows}
ok(purged == {iso(H1)} and iso(H1) not in ts, f"invalidated hour purged ({purged})")
ok(next(r for r in rows if r["t"] == iso(H2))["PM25"] == 21.0, "corrected value replaces the stale one")

# 4) partial API response: records cover only part of the window -> nothing outside it is touched
partial = recs(H3, 12, pm=31.0) + recs(H3 + timedelta(hours=1), 12)
purged = set()
rows, _ = run(fs.fetch_reference(Fake(partial), 1, existing, False, days_back=4, purged_out=purged))
ok(not purged and {iso(H1), iso(H2)} <= {r["t"] for r in rows}, f"partial response never wipes uncovered hours ({purged})")
# a thin hour (2 records, below the half-hour threshold) is not "covered" either
purged = set()
rows, _ = run(fs.fetch_reference(Fake(recs(H1, 2, valid=False) + recs(H2, 12, pm=21.0) + recs(H3, 12)), 1, existing, False, days_back=4, purged_out=purged))
ok(not purged and iso(H1) in {r["t"] for r in rows}, "thin hour is never purged")

# 5) failed fetch (exception / no data) leaves history untouched
class Boom:
    async def get_station_average(self, *a, **k): raise RuntimeError("API down")
try:
    run(fs.fetch_reference(Boom(), 1, existing, False, days_back=4, purged_out=set())); ok(False, "exception expected")
except RuntimeError:
    ok(True, "API failure propagates (main keeps the old rows)")
purged = set()
try:  # v3.5.13: an empty answer is an error (like fetch_station), so main keeps the old rows untouched
    run(fs.fetch_reference(Fake([]), 1, existing, False, days_back=4, purged_out=purged)); ok(False, "empty response must raise")
except RuntimeError:
    ok(not purged, "empty reference response raises and purges nothing")

# 6) days_back reaches the API call
seen = {}
class Spy(Fake):
    async def get_station_average(self, api_id, **kw): seen.update(kw); return NS(data=recs(H1, 12))
run(fs.fetch_reference(Spy([]), 1, [], False, days_back=4))
ok((fs.today_il() - seen["from_date"]).days == 4, f"4-day window requested ({seen.get('from_date')})")
run(fs.fetch_reference(Spy([]), 1, [], False))
ok((fs.today_il() - seen["from_date"]).days == 1, "regular runs keep 1 day back")

# 7) update_archives drops purged hours from archive_YYYY_MM.json (and keeps others; archives still only grow)
with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    fs.ARCHIVE_DIR, fs.ARCHIVE_INDEX = tmp, tmp / "archives_index.json"
    sid = next(iter(fs.STATIONS))
    arc = tmp / "archive_2026_11.json"
    old_rows = [{"t": iso(H1), "PM25": 99.0}, {"t": iso(H2), "PM25": 20.0}, {"t": iso(datetime(2026, 11, 1, 5, tzinfo=TZ)), "PM25": 7.0}]
    arc.write_text(fs.history_text(iso(H2), {sid: {"apiStationId": 1, "rows": old_rows}}, ['"month": "2026-11",']), encoding="utf-8")
    hist = {sid: {"apiStationId": 1, "rows": [{"t": iso(H2), "PM25": 21.0}]}}
    fs.update_archives(hist, {sid: {iso(H1)}})
    rows = json.loads(arc.read_text(encoding="utf-8"))["stations"][sid]["rows"]
    tset = {r["t"]: r for r in rows}
    ok(iso(H1) not in tset, "purged hour removed from the monthly archive")
    ok(tset[iso(H2)]["PM25"] == 21.0 and iso(datetime(2026, 11, 1, 5, tzinfo=TZ)) in tset, "other hours kept / refreshed (old month rows stay)")
    fs.update_archives({sid: {"apiStationId": 1, "rows": []}})
    ok(iso(datetime(2026, 11, 1, 5, tzinfo=TZ)) in {r["t"] for r in json.loads(arc.read_text(encoding="utf-8"))["stations"][sid]["rows"]}, "without purge info archives only grow")
    # purge of a month with no fresh rows still rewrites that month
    hist2 = {sid: {"apiStationId": 1, "rows": []}}
    fs.update_archives(hist2, {sid: {iso(H2)}})
    ok(iso(H2) not in {r["t"] for r in json.loads(arc.read_text(encoding="utf-8"))["stations"][sid]["rows"]}, "purge applies even when the month has no fresh rows")

    # 8) history header keeps lastRefreshDate
    fs.HISTORY = tmp / "history_90d.json"
    fs.save_history({"updated": iso(H2), "lastRefreshDate": "2026-11-25", "stations": hist})
    doc = json.loads(fs.HISTORY.read_text(encoding="utf-8"))
    ok(doc.get("lastRefreshDate") == "2026-11-25" and doc["windowDays"] == fs.WINDOW_DAYS, "history_90d.json stores lastRefreshDate")

# 9) lastRefreshDate is recorded only when the refresh ran and no Sviva station failed
now = datetime(2026, 11, 25, 3, 10, tzinfo=il)
h = {"lastRefreshDate": "2026-11-24"}
ok(not fs.mark_refresh(h, True, 1, now=now) and h["lastRefreshDate"] == "2026-11-24", "a failed station keeps yesterday's date (retry next run)")
ok(fs.refresh_due(h, now=now + timedelta(minutes=10)), "so the next run refreshes again")
ok(not fs.mark_refresh(h, False, 0, now=now) and h["lastRefreshDate"] == "2026-11-24", "no refresh -> nothing marked")
ok(fs.mark_refresh(h, True, 0, now=now) and h["lastRefreshDate"] == "2026-11-25", "all stations OK -> today's date")
ok(not fs.refresh_due(h, now=now + timedelta(minutes=10)), "and no second refresh today")

# 10) v3.5.13 coverage is judged PER POLLUTANT and sample counts are stored
def mpts(start, n, step=5, **chans):
    """n points from start; chans = {key: value or callable(i) -> value|None}"""
    out = []
    for i in range(n):
        v = {}
        for k, x in chans.items():
            y = x(i) if callable(x) else x
            if y is not None:
                v[k] = y
        out.append((start + timedelta(minutes=step * i), v))
    return out
# PM2.5 every 5 min, NOX only twice in the hour -> hour row keeps PM2.5, drops NOX
pts = mpts(H1, 24, PM25=10.0, NOX=lambda i: 40.0 if i in (0, 1, 13) else None)
hr = fs.hourly_rows(pts)
ok(hr.get(iso(H1), {}).get("PM25") == 10.0 and "NOX" not in hr.get(iso(H1), {}), f"hourly_rows: thin NOX dropped, PM2.5 kept ({hr.get(iso(H1))})")
roll = fs.rolling_hours(pts)
ok(roll["hourly"] and "PM25" in roll["hourly"] and "NOX" not in roll["hourly"] and roll["hourly"]["n"]["PM25"] == 12 and roll["hourly"]["n"].get("NOX") == 1,
   f"rolling_hours: per-pollutant coverage + counts ({roll['hourly']})")
rows = [{"t": (H1 + timedelta(hours=h)).isoformat(), "PM25": 10.0, **({"NOX": 30.0} if h < 5 else {})} for h in range(14)]
ds = fs.daily_series(rows)
ok(ds and ds[-1].get("PM25") == 10.0 and "NOX" not in ds[-1] and ds[-1]["n"] == {"NOX": 5, "PM25": 14}, f"daily_series: per pollutant MIN_HOURS_PER_DAY + counts ({ds[-1] if ds else None})")

# 11) ozone 8-h mean: 2 readings 10 h apart never pass; a dense 8 h does
sparse = [(H1, {"O3": 80.0}), (H1 + timedelta(hours=10), {"O3": 90.0})]
ok(fs.ozone_8h(sparse, sparse[-1][0]) is None, "ozone_8h: two readings 10 h apart are not an 8-h mean")
dense = mpts(H1, 8 * 12, O3=60.0)
o = fs.ozone_8h(dense, dense[-1][0])
ok(o and o["hourly"] == 60.0 and o["window"] == "8h", f"ozone_8h: dense 8 h passes ({o})")

# 12) fetch_station: O3 nulled when no valid 8-h window; age-based stale
class FakeSt:
    def __init__(self, data): self.data = data
    async def get_station_average(self, api_id, **kw): return NS(data=self.data)
def chrecs(start, n, step=5, **vals):
    return [NS(datetime=(start + timedelta(minutes=step * i)).isoformat(),
               channels=[NS(name=k, value=v, units="µg/m³", valid=True) for k, v in vals.items()]) for i in range(n)]
data = chrecs(H1, 24, **{"PM2.5": 12.0, "O3": 70.0})  # only 2 h of ozone
now_fresh = H1 + timedelta(hours=2, minutes=10)
_, st = run(fs.fetch_station(FakeSt(data), "kiryat_motzkin_z2", 382, "x", [], False, now=now_fresh))
ok(st["metrics"]["O3"]["hourly"] is None and st["metrics"]["O3"]["daily"] is None and st["metrics"]["O3"]["window"] == "8h",
   f"O3 nulled without a valid 8-h window ({st['metrics']['O3']})")
ok(st["stale"] is False and st["ageMinutes"] == 15, f"fresh station not stale ({st['stale']}, {st['ageMinutes']})")
_, st2 = run(fs.fetch_station(FakeSt(data), "kiryat_motzkin_z2", 382, "x", [], False, now=H1 + timedelta(hours=5)))
ok(st2["stale"] is True and st2["ageMinutes"] > 120, f"latest reading > 2 h old -> stale ({st2['ageMinutes']} min)")

# 13) live windows of all fresh stations end at ONE time (no 12:20 / 12:30 mix), nobody dropped
e1 = H1 + timedelta(hours=2, minutes=20); e2 = e1 + timedelta(minutes=10); far = e1 - timedelta(minutes=50)
ok(fs.common_live_end([e1, e2]) == e1 and fs.common_live_end([e1, e2, far]) == e1 and fs.common_live_end([]) is None,
   "common end = earliest end within 30 min of the newest")
def mk(end, sid, stale=False):
    pts = mpts(end - timedelta(hours=3) + timedelta(minutes=5), 36, PM25=10.0)
    return {"id": sid, "measuredAt": end.isoformat(), "stale": stale, "rolling": fs.rolling_hours(pts), "_pts": pts}
sts = [mk(e1, "a"), mk(e2, "b"), mk(far, "c"), mk(e2, "d", stale=True)]
refs = [{"id": "r", "rolling": None, "_pts": mpts(e2 - timedelta(hours=3) + timedelta(minutes=5), 36, PM25=5.0)}]
end = fs.align_rolling(sts, refs)
ok(end == e1, f"aligned end ({end})")
ok(sts[0]["rolling"]["latest"] == e1.isoformat() and sts[1]["rolling"]["latest"] == e1.isoformat() and refs[0]["rolling"]["latest"] == e1.isoformat(),
   "newer station and reference recomputed to the common end")
ok(sts[1]["rolling"]["hourly"]["to"] == e1.isoformat() and sts[1]["rolling"]["hourly"]["n"]["PM25"] == 12, "the aligned window really ends at the common time")
ok(sts[2]["rolling"]["latest"] == far.isoformat(), "a station lagging > 30 min keeps its own end (flagged by the detector)")
ok(all("_pts" not in x for x in sts + refs), "private _pts never reach live_krayot.json")

# 14) envihaifa groundwork: channel aliases parse to the same keys/units; verified station map; live stays Sviva-only
def env_resp(t, chans):
    return NS(data=[NS(datetime=t.isoformat(), channels=[NS(name=n, value=v, valid=True, units=u) for n, v, u in chans])])
t0 = datetime(2026, 12, 10, 10, 5, tzinfo=il)
p = fs.points_of(env_resp(t0, [("WDD", 213.0, "DEG"), ("WDS", 1.7, "M/SEC"), ("TOLUEN", 3.4, "µg/m³"), ("PM2.5", 8.0, "µg/m³"),
                               ("CO", 1.145, "mg/m³"), ("NOX", 9.6, "µg/m³")]))
v = p[0][1] if p else {}
ok(v.get("windDir") == 213.0 and v.get("windSpeed") == 1.7, f"WDD/WDS -> windDir/windSpeed ({v})")
ok(v.get("Toluene") == 3.4 and fs.points_of(env_resp(t0, [("TOL", 2.6, "µg/m³")]))[0][1] == {"Toluene": 2.6}, "TOLUEN / TOL -> Toluene")
ok(v.get("PM25") == 8.0 and v.get("NOX") == 9.6 and v.get("CO") == 1.0, f"envihaifa ug/m³ untouched, CO mg/m³ -> 1 ppm ({v})")
sv = fs.points_of(env_resp(t0, [("WD", 213.0, "deg"), ("WS", 1.7, "m/s"), ("Toluene", 3.4, "µg/m³")]))[0][1]
ok(sv == {"windDir": 213.0, "windSpeed": 1.7, "Toluene": 3.4}, f"Sviva channel names still parse unchanged ({sv})")
ok(fs.points_of(env_resp(t0, [("TEMP", 14.8, "DEGC"), ("RH", 67.0, "%")])) == [], "unmapped envihaifa channels (TEMP/RH) are ignored")
E = fs.ENVIHAIFA_STATIONS
ok(E == {"kiryat_bialik_z4": 109, "kiryat_motzkin_z2": 110, "kiryat_binyamin": 31, "kiryat_haim_regavim": 152, "kiryat_yam_z1": 9,
         "kishon_mobile5": 155, "ref_neve_shaanan": 1, "ref_tivon": 7, "ref_nesher": 2, "arc_kiryat_ata_center": 3}, "verified envihaifa station map (517 -> 155)")
ok(set(E) == set(fs.STATIONS) | set(fs.REF_STATIONS) | set(fs.ARCHIVE_ONLY) and len(set(E.values())) == len(E), "every Sviva station has exactly one envihaifa id")
src = Path(fs.__file__).read_text(encoding="utf-8")
import re as _re
ok(not _re.search(r"ApiToken [0-9a-f]{8}-[0-9a-f]{4}", src), "no envihaifa token is hard-coded in the script")
ok(fs.ENV_BY_SVIVA == {380: 109, 382: 110, 97: 31, 499: 152, 92: 9, 517: 155, 86: 1, 137: 7, 87: 2, 88: 3}, f"Sviva id -> envihaifa id ({fs.ENV_BY_SVIVA})")

# 15) v3.5.29 envihaifa fallback: Sviva first, dynamic token + 401 retry, Toluene filter, hard failure
import contextlib, io
class Resp:
    def __init__(self, status=200, text="", js=None): self.status, self._text, self._js = status, text, js
    async def __aenter__(self): return self
    async def __aexit__(self, *a): return False
    def raise_for_status(self):
        if self.status >= 400: raise RuntimeError(f"HTTP {self.status}")
    async def text(self): return self._text
    async def json(self, content_type=None): return self._js
class Sess:
    def __init__(self, handler): self.handler, self.calls = handler, []
    def get(self, url, headers=None, timeout=None):
        self.calls.append((url, dict(headers or {}))); return self.handler(url, dict(headers or {}))
page = lambda tok: f'<script>WebConfig.connectProperty = {{ "Authorization": \'ApiToken {tok}\', "url": \'api.envihaifa.net\' }}</script>'
DOC = {"stationId": 110, "data": [{"datetime": "2026-12-11T10:05:00+02:00", "channels": [
    {"name": "PM2.5", "value": 8.0, "valid": True, "units": "µg/m³"}, {"name": "TOLUEN", "value": 3.4, "valid": True, "units": "µg/m³"},
    {"name": "WDD", "value": 213.0, "valid": True, "units": "DEG"}, {"name": "WDS", "value": 1.7, "valid": True, "units": "M/SEC"}]}]}
pages = iter(["tok-old", "tok-new"])
def handler(url, h):
    if url == fs.ENVIHAIFA_PAGE: return Resp(text=page(next(pages)))
    return Resp(401) if h.get("Authorization") == "ApiToken tok-old" else Resp(200, js=DOC)
sess = Sess(handler); ec = fs.EnvihaifaClient(sess)
buf = io.StringIO()
with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
    r = run(ec.get_station_average(382, from_date=fs.today_il() - timedelta(days=1), to_date=fs.today_il(), timebase=5))
pg = [u for u, _ in sess.calls if u == fs.ENVIHAIFA_PAGE]; api = [(u, h) for u, h in sess.calls if u != fs.ENVIHAIFA_PAGE]
ok(len(pg) == 2 and len(api) == 2 and api[-1][1]["Authorization"] == "ApiToken tok-new", f"token read from the page at runtime; 401 -> fresh token, one retry ({len(pg)} pages, {len(api)} api calls)")
ok("/stations/110/Average?" in api[0][0] and f"to={(fs.today_il() + timedelta(days=1)).isoformat()}T00:00:00" in api[0][0], "Sviva 382 -> envihaifa 110, 'to' covers all of today")
ok("tok-" not in buf.getvalue(), "the token is never printed")
p = fs.points_of(r)[0][1]
ok(p == {"PM25": 8.0, "windDir": 213.0, "windSpeed": 1.7}, f"Toluene dropped on a non-Kishon station, aliases parsed ({p})")
ok(fs.points_of(fs.envista_response(DOC, 517))[0][1].get("Toluene") == 3.4, "Kishon (517) keeps Toluene, like Sviva")
always401 = Sess(lambda url, h: Resp(text=page("x")) if url == fs.ENVIHAIFA_PAGE else Resp(401))
try:
    run(fs.EnvihaifaClient(always401).get_station_average(382)); ok(False, "persistent 401 must raise")
except RuntimeError as e:
    ok("unauthorized" in str(e) and sum(1 for u, _ in always401.calls if u != fs.ENVIHAIFA_PAGE) == 2, "persistent 401: exactly one retry, then a clear error")
ok(run(fs.EnvihaifaClient(Sess(lambda u, h: Resp(text=page("y")) if u == fs.ENVIHAIFA_PAGE else Resp(204))).get_station_average(517)).data == [],
   "204 No Content -> empty answer (fetch_station then raises 'no valid data points')")

class Cli:
    def __init__(self, name, token_ok=True): self.name, self.token_ok, self.calls = name, token_ok, 0
    async def generate_token(self):
        if not self.token_ok: raise RuntimeError("Invalid JSON response")
def mk_fetch(fail_on=()):
    async def f(c):
        c.calls += 1
        if c.name in fail_on: raise RuntimeError(f"{c.name} down")
        return c.name
    return f
with contextlib.redirect_stderr(io.StringIO()):
    sv, ev = Cli("sviva"), Cli("env"); s = fs.Sources(sv, ev); run(s.start())
    ok(run(s.run("x", mk_fetch())) == "sviva" and ev.calls == 0 and s.source_label(1) == "air.sviva.gov.il", "Sviva healthy -> Sviva only, envihaifa never called")
    ok(run(s.run("y", mk_fetch(fail_on=("sviva",)))) == "env" and s.used_env == ["y"] and s.source_label(2) == "air.sviva.gov.il + envihaifa.net (fallback)",
       "one Sviva station fails -> that station from envihaifa, labelled")
    sv2, ev2 = Cli("sviva", token_ok=False), Cli("env"); s2 = fs.Sources(sv2, ev2); run(s2.start())
    ok(run(s2.run("z", mk_fetch())) == "env" and sv2.calls == 0 and s2.source_label(1) == "envihaifa.net (fallback)", "Sviva token fails -> straight to envihaifa")
    s4 = fs.Sources(Cli("sviva"), Cli("env")); run(s4.start())
    try:
        run(s4.run("w", mk_fetch(fail_on=("sviva", "env")))); ok(False, "both down must raise")
    except RuntimeError as e:
        ok("sviva" in str(e) and "envihaifa" in str(e), f"both sources down -> error names both ({e})")
    # --refresh-4d: the fallback receives the same 4-day window
    seen = {}
    class EnvFake(Cli):
        async def get_station_average(self, api_id, **kw):
            seen.update(kw, api_id=api_id); return NS(data=recs(H1, 24, pm=12.0))
    s3 = fs.Sources(Cli("sviva", token_ok=False), EnvFake("env")); run(s3.start())
    rows3, st3 = run(s3.run("kiryat_motzkin_z2", lambda c: fs.fetch_station(c, "kiryat_motzkin_z2", 382, "x", [], False, days_back=fs.REFRESH_DAYS)))
    ok(seen.get("api_id") == 382 and (fs.today_il() - seen["from_date"]).days == 4 and st3["apiStationId"] == 382,
       "nightly 4-day refresh also falls back (same window; history keeps the Sviva id)")

# 16) main(): both sources down -> non-zero exit, outputs untouched
class Down:
    def __init__(self, session): pass
    async def generate_token(self): raise RuntimeError("down")
    async def get_station_average(self, *a, **k): raise RuntimeError("down")
class NoSess:
    async def __aenter__(self): return self
    async def __aexit__(self, *a): return False
keep = (fs.SvivaAirClient, fs.EnvihaifaClient, getattr(fs.aiohttp, "ClientSession", None), fs.load_history, fs.OPEN_METEO, fs.OUT)
with tempfile.TemporaryDirectory() as td:
    fs.SvivaAirClient, fs.EnvihaifaClient = Down, Down
    fs.aiohttp.ClientSession = NoSess
    fs.load_history = lambda: {"stations": {}}
    fs.OPEN_METEO = {}
    fs.OUT = Path(td) / "live_krayot.json"
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        rc = run(fs.main())
    ok(rc == 1 and not fs.OUT.exists(), f"Sviva AND envihaifa down -> exit 1, live_krayot.json untouched (rc={rc})")
fs.SvivaAirClient, fs.EnvihaifaClient, cs, fs.load_history, fs.OPEN_METEO, fs.OUT = keep
if cs is not None: fs.aiohttp.ClientSession = cs

print(f"refresh: {passes} passed, {fails} failed")
sys.exit(1 if fails else 0)
