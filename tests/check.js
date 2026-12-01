// Zero-dependency checks for js/standards.js + js/guidance.js.  Run: node tests/check.js
'use strict';
const S = require('../js/standards.js');
const G = require('../js/guidance.js');

let fails = 0, passes = 0;
function ok(cond, msg) { if (cond) passes++; else { fails++; console.error('FAIL:', msg); } }
const MODES = ['env', 'target'];
const station = (id, shortName, metrics) => ({ id, shortName, group: 'krayot', metrics });
const hourly = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, { hourly: v, daily: null }]));
const clearCtx = mode => ({ mode, sig: { level: 'none', isMineralDust: false }, live: null, forecast: [] });

// the three surfaces: hero card (computeGuidance.lvl), station button (stationLvl), collapsed bars (barStatus)
function surfaces(st, mode) {
  const g = G.computeGuidance(st, clearCtx(mode));
  const bars = Object.keys(st.metrics).map(k => G.barStatus(k, st.metrics[k].hourly, mode)).filter(b => b.lvl != null);
  return { card: g.lvl, button: g.stationLvl, bars: bars.length ? Math.max(...bars.map(b => b.lvl)) : 0, g };
}

// 1. card / button / bar parity across modes on a grid of values around every band edge
const edges = [];
Object.values(S.NOW_BANDS_BY_MODE).forEach(bands => Object.entries(bands).forEach(([k, [a, b]]) =>
  [0, a - 0.1, a, a + 0.1, (a + b) / 2, b - 0.1, b, b + 0.1, b * 2].forEach(v => edges.push([k, +v.toFixed(2)]))));
MODES.forEach(mode => edges.forEach(([k, v]) => {
  const s = surfaces(station('x', 'בדיקה', hourly({ [k]: v })), mode);
  ok(s.card === s.button && s.button === s.bars, `parity ${mode} ${k}=${v}: card ${s.card} button ${s.button} bars ${s.bars}`);
}));
// mixed station: the worst bar drives card and button
MODES.forEach(mode => {
  const s = surfaces(station('mix', 'מעורב', hourly({ PM25: 12, PM10: 70, NO2: 40, O3: 60, SO2: 5, C6H6: 0.8 })), mode);
  ok(s.card === s.button && s.button === s.bars, `parity mixed ${mode}: ${s.card}/${s.button}/${s.bars}`);
});

// 2. Motzkin PM2.5 22.6: never green under the WHO (health) target — and moderate under legal too (MoEP yellow)
const motzkin = station('kiryat_motzkin_z2', 'קריית מוצקין', hourly({ PM25: 22.6, PM10: 40 }));
const mzT = surfaces(motzkin, 'target'), mzE = surfaces(motzkin, 'env');
ok(mzT.card !== 0 && mzT.button !== 0 && mzT.bars !== 0, `Motzkin 22.6 WHO mode not green (${mzT.card}/${mzT.button}/${mzT.bars})`);
ok(G.barStatus('PM25', 22.6, 'target').word === 'בינוני', 'Motzkin 22.6 WHO bar word = בינוני');
ok(mzE.card === 1, 'Motzkin 22.6 legal = MoEP yellow (moderate)');

// 3. Kiryat Haim PM2.5 26.6 in legal mode: all three surfaces agree (moderate: 50%–100% of 37.5)
const haim = station('kiryat_haim_regavim', 'קריית חיים', hourly({ PM25: 26.6, PM10: 50 }));
const kh = surfaces(haim, 'env');
ok(kh.card === 1 && kh.button === 1 && kh.bars === 1, `Kiryat Haim 26.6 legal consistent = 1 (${kh.card}/${kh.button}/${kh.bars})`);
ok(G.barStatus('PM25', 26.6, 'env').word === 'בינוני', 'Kiryat Haim 26.6 legal bar word = בינוני');
ok(/PM2\.5/.test(kh.g.because), 'Kiryat Haim "because" names PM2.5');
// band edges: legal yellow starts above 50% of the limit, red at the limit
ok(S.nowLevel('env', 'PM25', 18.5) === 0 && S.nowLevel('env', 'PM25', 18.6) === 1 && S.nowLevel('env', 'PM25', 37.5) === 2, 'PM2.5 legal edges 18.5/18.6/37.5');
ok(S.nowLevel('target', 'PM25', 15) === 0 && S.nowLevel('target', 'PM25', 15.1) === 1, 'PM2.5 WHO edge 15');
ok(S.nowLevel('target', 'PM10', 45) === 0 && S.nowLevel('target', 'PM10', 46) === 1 && S.nowLevel('env', 'PM10', 46) === 0, 'PM10 WHO 45 vs legal 65');

// health mode is never more lenient than legal mode, for every pollutant
Object.keys(S.NOW_BANDS_BY_MODE.env).forEach(k => {
  const t = S.NOW_BANDS_BY_MODE.target[k], e = S.NOW_BANDS_BY_MODE.env[k];
  ok(t && t[0] <= e[0] && t[1] <= e[1], `bands ${k}: target ${t} <= env ${e}`);
});
// O3 (8-h mean): yellow only above WHO 100, red at legal 140 (Motzkin O3 86 stays fine)
MODES.forEach(mode => {
  ok(S.nowLevel(mode, 'O3', 86) === 0 && S.nowLevel(mode, 'O3', 100) === 0, `O3 86/100 fine in ${mode}`);
  ok(S.nowLevel(mode, 'O3', 101) === 1 && S.nowLevel(mode, 'O3', 140) === 2, `O3 101 moderate / 140 high in ${mode}`);
});

// 4. ppb applies to gases only
['PM25', 'PM10', 'BaP'].forEach(k => {
  ok(S.unitLabel(k, 'ppb') === 'µg/m³', `${k} unit stays µg/m³ in ppb mode`);
  ok(S.formatGas(20, k, 'ppb', 1) === '20.0', `${k} value not converted in ppb mode`);
  ok(S.convertLabel('תקן יממתי: 37.5', k, 'ppb') === 'תקן יממתי: 37.5', `${k} label not converted`);
});
['NO2', 'O3', 'SO2', 'C6H6'].forEach(k => {
  ok(S.unitLabel(k, 'ppb') === 'ppb' && S.unitLabel(k, 'ug') === 'µg/m³', `${k} unit label follows mode`);
  ok(Math.abs(parseFloat(S.formatGas(S.GAS_CONVERSION[k] * 10, k, 'ppb', 2)) - 10) < 0.01, `${k} µg→ppb conversion`);
});
ok(S.convertLabel('תקן יממתי: 80 (יעד WHO: 25)', 'NO2', 'ppb') === 'תקן יממתי: 42.5 ppb (יעד WHO: 13.3 ppb)', 'NO2 label converted to ppb');
ok(S.formatGas(null, 'NO2', 'ppb') === '—' && S.formatGas(NaN, 'PM25', 'ug') === '—', 'missing value -> dash');

// 5. station 517 (Kishon: benzene only) — no NaN anywhere
const hasNaN = o => /NaN|undefined/.test(JSON.stringify(o, (k, v) => (typeof v === 'number' && isNaN(v) ? 'NaN' : v === undefined ? 'undefined' : v)));
[[0.6], [3.1], [7], [null]].forEach(([c6]) => MODES.forEach(mode => {
  const kishon = station('kishon_mobile5', 'קישון', { C6H6: { hourly: c6, daily: null, monthly: null } });
  const g = G.computeGuidance(kishon, clearCtx(mode));
  // v3.5.14: no valid reading -> neutral "no data" (lvl null), never a default green 0
  ok(g && !hasNaN(g) && (c6 === null ? (g.noData === true && g.lvl === null) : [0, 1, 2].includes(g.lvl)), `517 guidance no NaN (C6H6=${c6}, ${mode})`);
  ['C6H6', 'PM25', 'NO2'].forEach(k => {
    const b = G.barStatus(k, k === 'C6H6' ? c6 : undefined, mode);
    ok(!hasNaN(b) && isFinite(b.pct) && isFinite(b.width), `517 bar ${k} no NaN (C6H6=${c6}, ${mode})`);
  });
}));
ok(G.barStatus('C6H6', 0.6, 'env').word === 'אינדיקטיבי', 'benzene low = indicative');
ok(G.barStatus('C6H6', 7, 'env').word === 'חריגה', 'benzene 7 = high');

// 6. detector / network events still override the bands
const fireCtx = { ...clearCtx('env'), live: { kind: 'fire', stations: [{ id: 'kiryat_bialik_z4', level: 'high' }] }, nameOf: () => 'ביאליק' };
ok(G.computeGuidance(station('a', 'א', hourly({ PM25: 5 })), fireCtx).lvl === 0, 'fire at ANOTHER station never colours the selected card');
ok(/^🚨 באזור: .*ביאליק/.test(G.computeGuidance(station('a', 'א', hourly({ PM25: 5 })), fireCtx).area), 'fire elsewhere -> separate area note');
{
  const smokeCtx = { ...clearCtx('env'), live: { kind: 'smoke', stations: [{ id: 'kiryat_bialik_z4', level: 'watch' }] }, nameOf: id => id === 'kiryat_bialik_z4' ? 'קריית ביאליק' : id };
  const mz = G.computeGuidance(station('kiryat_motzkin_z2', 'קריית מוצקין', hourly({ PM25: 10 })), smokeCtx);
  ok(mz.lvl === 0 && mz.smoke === null && mz.area === '💨 באזור: ייתכן עשן בקריית ביאליק', 'Motzkin stays green; Bialik smoke shown as area note');
  const bi = G.computeGuidance(station('kiryat_bialik_z4', 'קריית ביאליק', hourly({ PM25: 30 })), { ...smokeCtx, sig: { level: 'watch' } });
  ok(bi.smoke === 'watch' && bi.lvl >= 1 && bi.area === '' && !/ייתכן ריח/.test(bi.reason), 'own smoke: smoke flag, no self area note, reason does not repeat the title');
  const hi = G.computeGuidance(station('kiryat_bialik_z4', 'קריית ביאליק', hourly({ PM25: 30 })), { ...clearCtx('env'), sig: { level: 'high' } });
  ok(hi.smoke === 'high' && hi.lvl === 2, 'own 🚨 -> high');
}
// WHO 24 h note only in health mode
{
  const w24 = [{ label: 'PM2.5', value: 17.1, limit: 15 }];
  ok(G.computeGuidance(station('a', 'א', hourly({ PM25: 10 })), { ...clearCtx('env'), who24: w24 }).avg24 === '', 'no WHO 24 h note in legal mode');
  ok(/יעד WHO ליממה 15/.test(G.computeGuidance(station('a', 'א', hourly({ PM25: 10 })), { ...clearCtx('target'), who24: w24 }).avg24), 'WHO 24 h note in health mode');
}
ok(G.computeGuidance(station('a', 'א', hourly({ PM25: 5 })), fireCtx).stationLvl === 0, 'network fire leaves the station button on its own bands');
ok(G.computeGuidance({ metrics: {} }, clearCtx('env')) === null, 'no metrics -> null');

// 6b. neutral factual wording: status labels, no behavioural advice, disclaimer on every tab
const fs = require('fs'), path = require('path');
const appSrc = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
const htmlSrc = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
['איכות אוויר טובה', 'רמת מזהמים מוגברת', 'רמת זיהום גבוהה', 'פיזור טוב יותר צפוי '].forEach(t =>
  ok(appSrc.includes(t), `decision card uses "${t}"`));
['אפשר לפתוח חלונות', 'עדיף לא לפתוח חלון', 'כדאי לסגור חלונות', 'שעת אוורור מומלצת', '🏃', 'מומלץ לסגור חלונות.'].forEach(t =>
  ok(!appSrc.includes(t), `decision card no longer says "${t}"`));
ok(!/לסגור חלונות|מאמץ בחוץ|מפעילות גופנית בחוץ/.test(appSrc + htmlSrc), 'no window / exercise advice anywhere on the site');
// the only allowed window line is the smoke-alert wink from guidance.js
const WINK = '🪟 רמז מהאוויר: נראה שזה הזמן לסגור חלונות 😉';
ok(G.computeGuidance(station('w', 'בדיקה', hourly({ PM25: 5 })), clearCtx('env')).wink === '', 'no wink on clean air');
ok(G.computeGuidance(station('w', 'בדיקה', hourly({ PM25: 30 })), clearCtx('env')).wink === '', 'no wink on plain moderate PM (no smoke)');
ok(G.computeGuidance(station('w', 'בדיקה', hourly({ PM25: 5 })), { ...clearCtx('env'), sig: { level: 'watch' } }).wink === WINK, 'wink on station 💨');
ok(G.computeGuidance(station('w', 'בדיקה', hourly({ PM25: 5 })), { ...clearCtx('env'), live: { kind: 'smoke', stations: [{ id: 'other', level: 'watch' }] } }).wink === '', 'no wink for smoke at another station');
ok(G.computeGuidance(station('w', 'בדיקה', hourly({ PM25: 5 })), { ...clearCtx('env'), sig: { level: 'high' } }).wink === WINK, 'wink on station 🚨');
ok(G.computeGuidance(station('w', 'בדיקה', hourly({ PM25: 5 })), { ...clearCtx('env'), live: { kind: 'dust', stations: [] } }).wink === '', 'no wink on dust');
// v3.5.11: no softNote at all (it leaked a WHO line into the legal mode)
for (const mode of MODES) { const g = G.computeGuidance(station('s', 'בדיקה', hourly({ PM25: 17, PM10: 50 })), clearCtx(mode)); ok(g && !('softNote' in g), 'no softNote in ' + mode); }
ok(!/softNote/.test(appSrc), 'app.js renders no softNote');
const footer = htmlSrc.indexOf('<footer'), mainEnd = htmlSrc.indexOf('</main>');
ok(footer > mainEnd && htmlSrc.includes('הבהרה: המידע באתר מבוסס על נתוני ניטור ציבוריים'), 'disclaimer footer sits outside the tabs (all tabs)');

// 6c. report buttons: *6911 = plain tel link; MoEP form = real link in a new tab, honest summary, label resets
ok(appSrc.includes('href="tel:%2A6911"') && !appSrc.includes('call6911'), '*6911 is a plain tel: link');
ok(/<a href="\$\{SVIVA_FORM_URL\}" target="_blank" rel="noopener noreferrer" onclick="copySvivaSummary\(this\)"/.test(appSrc), 'MoEP form opens as <a target=_blank>');
ok(!/window\.open\(SVIVA_FORM_URL/.test(appSrc) && !/location\.href = SVIVA_FORM_URL/.test(appSrc), 'MoEP form never navigates the dashboard away');
ok(/setTimeout\(\(\) => \{ link\.textContent = label; \}, 3000\)/.test(appSrc), 'form button label resets after 3 s');
['לפי דיווח התושב', '(שעה אחרונה)', '(ממוצע יומי)', 'נמדד בקריית אתא'].forEach(t => ok(appSrc.includes(t), `summary labels "${t}"`));
ok(!appSrc.includes('report6911Text') && appSrc.includes('function reportSummaryText()'), 'summary builder renamed to reportSummaryText');

// 6e. smoke titles, LTR values on station buttons, Kiryat Yam without the station code
ok(appSrc.includes("{ icon: '🚨', title: 'סבירות גבוהה מאוד לריח חריף / עשן' }") && appSrc.includes("{ icon: '💨', title: 'ייתכן ריח חריף / עשן' }"), 'smoke titles on the card');
ok(/<span dir="ltr" class="mono font-extrabold \$\{wlv/.test(appSrc), 'station button value + unit are LTR');
ok(!/קריית ים \(Z1\)/.test(appSrc), 'Kiryat Yam shown without (Z1)');

// 6f. station area subtitles + nearest station (client-side Haversine, geolocation only on click, nothing sent)
{
  const fn = appSrc.match(/function haversineKm\(lat1, lon1, lat2, lon2\) \{[\s\S]*?\n    \}/);
  ok(!!fn, 'haversineKm exists');
  if (fn) {
    const hk = new Function(fn[0] + '; return haversineKm;')();
    ok(Math.abs(hk(32.8392, 35.0831, 32.8144, 35.0783) - 2.79) < 0.05, 'Motzkin→Bialik ≈ 2.8 km');
    ok(hk(32.8, 35.08, 32.8, 35.08) === 0, 'same point = 0 km');
  }
  const near = appSrc.slice(appSrc.indexOf('window.selectNearestStation'), appSrc.indexOf('function getFilteredStations'));
  ok(/getCurrentPosition\(/.test(near) && !/fetch\(|XMLHttpRequest|sendBeacon|localStorage\.setItem\('krayot\.loc/.test(near), 'location used locally only (no upload, not stored)');
  ok(/err\.code === 1/.test(near) && near.includes('אין הרשאת מיקום'), 'denied permission handled');
  ok(htmlSrc.includes('onclick="selectNearestStation(this)"') && htmlSrc.includes('📍 הכי קרובה אליי'), 'nearest button next to "בחר תחנה"');
  ['kiryat_motzkin_z2', 'kiryat_yam_z1', 'kiryat_bialik_z4', 'kiryat_binyamin', 'kiryat_haim_regavim', 'kishon_mobile5'].forEach(id =>
    ok(new RegExp(id + `: (?:'[^']+'|"[^"]+")`).test(appSrc.slice(appSrc.indexOf('const STATION_AREA'))), `area subtitle for ${id}`));
  { const area = appSrc.slice(appSrc.indexOf('const STATION_AREA'), appSrc.indexOf('const STATION_COORDS'));
    [['kiryat_bialik_z4', 'דרום'], ['kiryat_binyamin', 'קריית בנימין'], ['kiryat_haim_regavim', 'מערבית'], ['kiryat_yam_z1', "שכונה ד'"], ['kiryat_motzkin_z2', 'נווה גנים']]
      .forEach(([id, t]) => ok(area.includes(`${id}: ${t.includes("'") ? '"' + t + '"' : "'" + t + "'"}`), `${id} subtitle = ${t}`)); }
}

// 6g. one unified selected-station card; clean RTL in "פרטים מתקדמים"
ok(/<div id="stationInspectorCard"><\/div>\s*<div id="pollutantCardsGrid"[^>]*><\/div>\s*<div id="stationAdvanced"><\/div>/.test(htmlSrc), 'station header, accordions and advanced details live in ONE card');
ok(!htmlSrc.includes('המזהמים בתחנה'), 'no separate pollutant box above the accordions');
ok(!appSrc.includes('"30 יום" = ') && appSrc.includes('״30 יום״ הוא ממוצע אמיתי'), '30-day note uses gershayim, no ASCII quotes / "="');
ok(/<bdi dir="ltr">' \+ \(measured\.join/.test(appSrc), 'measured pollutant list isolated LTR');

// 6d. SemVer: footer version == README "גרסה נוכחית"
const readmeSrc = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
const vFooter = (htmlSrc.match(/id="appVersion"[^>]*>[^<]*?v(\d+\.\d+\.\d+)</) || [])[1];
const vReadme = (readmeSrc.match(/גרסה נוכחית: v(\d+\.\d+\.\d+)/) || [])[1];
ok(vFooter && vFooter === vReadme, `version in footer (${vFooter}) matches README (${vReadme})`);

// 7. fire_v2b.js invariants (engine frozen: these lock its safety rules on a synthetic fixture)
const FireV2B = require('../js/fire_v2b.js');
const FX = require('./fire_fixture.js');
const R = FireV2B.compute(FX.build());
ok(R && R.S, 'fire_v2b computes on the fixture');
if (R && R.S) {
  const bia = R.S.kiryat_bialik_z4, haim = R.S.kiryat_haim_regavim, yam = R.S.kiryat_yam_z1, mot = R.S.kiryat_motzkin_z2;
  const E = FX.EV;
  ok(bia.S[E.smoke + 1] >= FireV2B.HIGH, `sanity: 2 strong hours reach HIGH (${bia.S[E.smoke + 1]})`);
  // (a) dust kill-switch: a low PM2.5/PM10 ratio zeroes the hour, whatever the other signals
  ok(haim.flags[E.dust].dust && haim.T[E.dust] === 0 && haim.S[E.dust + 1] === 0, 'dust kill-switch: dust hour score = 0');
  FireV2B.IDS.forEach(id => R.S[id].T.forEach((t, i) => {
    if (R.S[id].flags[i].dust && t !== null) ok(t === 0, `dust kill-switch ${id} hour ${i}: ${t}`);
  }));
  // (b) a single strong hour after a missing hour never exceeds 69 (fire needs 2 real hours)
  ok(bia.T[E.afterNull - 1] === null && bia.T[E.afterNull] >= FireV2B.HIGH, 'fixture: strong hour right after a missing hour');
  ok(bia.S[E.afterNull] <= 69, `single hour after null <= 69 (${bia.S[E.afterNull]})`);
  FireV2B.IDS.forEach(id => R.S[id].S.forEach((s, i) => {
    if (i > 0 && R.S[id].T[i - 1] === null && s !== null) ok(s <= 69, `after-null cap ${id} hour ${i}: ${s}`);
  }));
  // (c) Yam (92) can't raise fire on its own: capped at 59 while Motzkin (382) is missing
  ok(mot.S[E.yam + 1] === null && yam.T[E.yam + 1] > 59, 'fixture: Yam strong while Motzkin missing');
  ok(yam.S[E.yam + 1] !== null && yam.S[E.yam + 1] <= 59, `station 92 blocked when 382 missing (${yam.S[E.yam + 1]})`);
  yam.S.forEach((s, i) => { if (mot.S[i] === null && s !== null) ok(s <= 59, `Yam cap hour ${i}: ${s}`); });
}

// ---- round 2 (v3.4.7): limits from standards.js, forecast nulls, SRI, dead code ----
{
  ok(S.limit('PM25', 'd', 'env') === 37.5 && S.limit('PM25', 'd', 'target') === 15 && S.limit('PM25', 'm', 'target') === 5, 'limit(): PM2.5 37.5 / 15 / 5');
  ok(S.limit('NO2', 'm', 'env') === 40 && S.limit('NO2', 'm', 'target') === 10 && S.limit('PM10', 'd', 'env') === 130, 'limit(): NO2 40/10, PM10 130');
  ok(S.limit('C6H6', 'd', 'env') === 3.9 && S.limit('CH2O', 'h', 'env') === 15 && S.limit('XX', 'd', 'env') === null, 'limit(): benzene 3.9, CH2O 15, unknown -> null');
  for (const mode of MODES) for (const k of ['PM25', 'PM10', 'NO2']) ok(S.limit(k, 'm', 'target') <= S.limit(k, 'm', 'env'), `limit(): ${k} health target <= legal (${mode})`);
  // no numeric limit literals left in the threshold sites of app.js
  [/pm25_max24h > 37\.5/, /pm10_max24h > 130/, /no2_annual > 40/, /c6h6 > 3\.9/, /ch2o > 15/, /if \(v > 15\) n\+\+/, /isTarget \? (10|5|15) : (40|25|50)/, /dcount\('C6H6', 3\.9\)/]
    .forEach(re => ok(!re.test(appSrc), 'no hardcoded threshold in app.js: ' + re));
  ok(/ws: num\(h\.wind_speed_10m\[i\], 1\)/.test(appSrc) && !/wind_speed_10m\[i\] \?\? 0/.test(appSrc), 'forecast: missing wind stays null (no ?? 0)');
  ok(/timeZone: 'Asia\/Jerusalem'[^\n]*\n[^\n]*\n\s*const nowStr/.test(appSrc), 'forecast: nowStr computed in Asia/Jerusalem');
  ok(/slot\.ws == null \|\| slot\.wd == null\) return \{ score: 0, level: 'na', missing: true \}/.test(appSrc), 'forecast: a slot without wind is "na", not stagnant air');
  const trap = G.computeGuidance(station('s', 'בדיקה', hourly({ PM25: 40 })), { ...clearCtx('env'), forecast: [{ time: '10:00', date: '01/01', ws: null, wd: null }], riskOf: () => ({ score: 0, level: 'na', missing: true }) });
  ok(trap && trap.trapped === false && trap.goodWindow === null, 'guidance: missing forecast hours are neither trapped air nor a good window');
  ['chart.js@', 'lucide@'].forEach(lib => ok(new RegExp('<script src="[^"]*' + lib.replace('.', '\\.') + '[^"]*" integrity="sha384-[A-Za-z0-9+/=]{64}" crossorigin="anonymous"').test(htmlSrc), 'SRI integrity on ' + lib));
  ['countStationExceedances', 'plainLabel', 'chartStationProfile', 'matrixFilter', 'matrixSearch', 'timeframeView', 'const plim'].forEach(w => ok(!appSrc.includes(w) && !htmlSrc.includes(w), 'dead code removed: ' + w));
  ok(/OFFLINE FALLBACK ONLY[\s\S]{0,400}function detectPirateFireSignatureLegacy/.test(appSrc), 'legacy detector marked as offline fallback');
  ok(htmlSrc.includes('התקן החוקי') && htmlSrc.includes('יעד בריאותי (מחמיר)'), 'mode toggle labels');
}

// v3.5.0: the decision card has no '▾ פרטים נוספים' fold (user removed it)
ok(!appSrc.includes('פרטים נוספים</summary>'), 'decision card has no פרטים נוספים fold');

// v3.5.4: every local <script src="js/..."> carries ?v=<footer version>, so new HTML never runs with a cached app.js
{
  const ver = (htmlSrc.match(/id="appVersion"[^>]*>• v([\d.]+)</) || [])[1];
  const tags = [...htmlSrc.matchAll(/<script src="js\/([\w.-]+\.js)(?:\?v=([\d.]+))?"><\/script>/g)];
  ok(tags.length === 5 && tags.every(t => t[2] === ver), 'cache-buster ?v=' + ver + ' on all local scripts: ' + tags.map(t => t[1] + '?v=' + t[2]).join(', '));
}

// v3.5.5: pollutant guide has no behavioural advice and no old "action" lines; tips are what / when / refs
{
  const g = appSrc.slice(appSrc.indexOf('const INTUITIVE_GUIDE = {'), appSrc.indexOf('};', appSrc.indexOf('const INTUITIVE_GUIDE = {')));
  ok(!/\baction: '/.test(g), 'INTUITIVE_GUIDE has no action lines');
  ok(!/להימנע|ספורטיבית|מזגן|מאמץ|מומלץ|צריכים|להפחית/.test(g), 'INTUITIVE_GUIDE carries no directives');
  ['C6H6', 'PM25', 'PM10', 'NO2', 'O3', 'SO2'].forEach(k => ok(new RegExp(k + ": \\{[^}]*what: '[^']+',[^}]*when: '[^']+'").test(g), 'guide what/when for ' + k));
  ok(!appSrc.includes('now-badge'), 'no "עכשיו:" pill inside expanded rows');
}

// v3.5.6: plain Hebrew instead of "אינוורסיה" anywhere a neighbour reads (comments are fine)
{
  const visible = src => src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  ok(!/אינוורסי|אינברסי/.test(visible(appSrc)) && !/אינוורסי|אינברסי/.test(htmlSrc), 'no "אינוורסיה" in neighbour-facing text');
  ok(appSrc.includes('class="formula-pill'), 'accordion header formula is a pill');
}

// v3.5.8: Kiryat Ata station shows as 'קריית אתא' (subtitle 'קריית בנימין' carries the neighbourhood)
ok(/id: 'kiryat_binyamin',[\s\S]{0,120}shortName: 'קריית אתא',/.test(appSrc) && !appSrc.includes('קריית אתא (בנימין)'), 'Kiryat Ata short name');

// v3.5.9: station 88 (Kiryat Ata centre) is a silent archive only — history/monthly archives, never live, UI or detector
{
  const py = fs.readFileSync(path.join(__dirname, '../scripts/fetch_sviva.py'), 'utf8');
  const fireSrc = fs.readFileSync(path.join(__dirname, '../js/fire_v2b.js'), 'utf8');
  const block = (name) => (py.match(new RegExp('^' + name + ' = \\{[\\s\\S]*?^\\}', 'm')) || [''])[0];
  ok(/"arc_kiryat_ata_center": \(88,/.test(block('ARCHIVE_ONLY')), 'ARCHIVE_ONLY holds station 88');
  ok(!/\(88,/.test(block('STATIONS')) && !/\(88,/.test(block('REF_STATIONS')), 'station 88 is neither a live nor a reference station');
  ok(!/arc_kiryat_ata_center/.test(appSrc + htmlSrc + fireSrc), 'UI and detector never read the station-88 archive');
  ok(/for arc_id, \(api_id, name\) in ARCHIVE_ONLY\.items\(\):[\s\S]{0,600}hist_stations\[arc_id\]/.test(py) && !/references\.append\(\{"id": arc_id/.test(py), 'station 88 goes to history only, not to live references');
}

// v3.5.10: nightly 4-day refresh lives in fetch_sviva.py with mock tests; the UI always re-reads history / archives
{
  const py = fs.readFileSync(path.join(__dirname, '../scripts/fetch_sviva.py'), 'utf8');
  ok(/REGULAR_DAYS = 1/.test(py) && /REFRESH_DAYS = 4/.test(py) && /REFRESH_HOUR = 3/.test(py) && py.includes('"--refresh-4d"') && py.includes('lastRefreshDate'), 'fetch_sviva.py: nightly 4-day refresh wired');
  ok(fs.existsSync(path.join(__dirname, 'refresh_test.py')), 'tests/refresh_test.py exists');
  ok(/fetch\(`\$\{url\}\?t=\$\{Date\.now\(\)\}`, \{ cache: 'no-store' \}\)/.test(appSrc) && /fetchJson\('\.\/data\/history_90d\.json'\)/.test(appSrc) && /fetchJson\('\.\/' \+ opt\.dataset\.file\)/.test(appSrc), 'history and monthly archives are fetched no-store with a cache-buster');
}

// v3.5.11 audit fixes
{
  // stationWorst: severity first — a red O3 (lvl 2) beats an orange PM2.5 with a higher band ratio
  const w = G.stationWorst(station('x', 'בדיקה', hourly({ PM25: 35, O3: 141 })), 'env');
  ok(w && w.key === 'O3' && w.lvl === 2, 'stationWorst: red O3 141 wins over orange PM2.5 35 (' + (w && w.key) + ')');
  const w2 = G.stationWorst(station('x', 'בדיקה', hourly({ PM25: 30, PM10: 70 })), 'env');
  ok(w2 && w2.key === 'PM25', 'stationWorst: same level -> higher ratio wins (' + (w2 && w2.key) + ')');
  for (const mode of MODES) {
    const g = G.computeGuidance(station('x', 'בדיקה', hourly({ PM25: 35, O3: 141 })), clearCtx(mode));
    ok(g.worst && g.worst.key === 'O3' && g.lvl === 2, 'card follows the red pollutant in ' + mode);
  }
  // convertLabel: "סביבה" limits convert too (H2S 45 and 7 -> ppb)
  const h = S.convertLabel('סביבה ח"ש: 45 (יעד 7)', 'H2S', 'ppb');
  ok((h.match(/ppb/g) || []).length === 2 && !/: 45\b/.test(h) && !/יעד 7\b/.test(h), 'convertLabel converts סביבה and יעד for H2S: ' + h);
  ok(S.convertLabel('סביבה ח"ש: 45 (יעד 7)', 'H2S', 'ug') === 'סביבה ח"ש: 45 (יעד 7)', 'µg mode leaves the label as is');
  const py = fs.readFileSync(path.join(__dirname, '../scripts/fetch_sviva.py'), 'utf8');
  ok(/def mark_refresh\(history, refresh, failures/.test(py) && /mark_refresh\(history, refresh, failures\)/.test(py) && (py.match(/failures \+= 1/g) || []).length === 3, 'lastRefreshDate only after a run with no Sviva failures');
}

// v3.5.12 cleanups
ok(!/btnDownloadStandaloneHtml|הורדת קובץ HTML/.test(appSrc + htmlSrc), 'standalone HTML download removed');
ok(!/--tw-border-spacing-x/.test(htmlSrc) && /cdn\.tailwindcss\.com/.test(htmlSrc), 'no stale compiled Tailwind block (the CDN generates the classes)');
ok(/st\.live = live;[\s\S]{0,200}st\.metrics = \{\};[\s\S]{0,40}st\.last30m = \{\};/.test(appSrc), 'loadLiveData starts each refresh with empty metrics / last30m');
ok(!/st\.pm25_max24h \|\| 18/.test(appSrc), 'no fake PM2.5 = 18 in the wind risk');

// v3.5.13: data / pipeline reliability
{
  const py = fs.readFileSync(path.join(__dirname, '../scripts/fetch_sviva.py'), 'utf8');
  const fire = fs.readFileSync(path.join(__dirname, '../js/fire_v2b.js'), 'utf8').replace(/\r\n/g, '\n');
  // fire_v2b C-A weights / thresholds / bounds are byte-identical (header hash), only live alignment changed
  const head = fire.slice(0, fire.indexOf('function win('));
  ok(require('crypto').createHash('sha1').update(head).digest('hex').slice(0, 12) === 'a3a111254f4a', 'fire_v2b weights, thresholds and bounds unchanged');
  ok(/var W = \{ lvl: 10, anom: 14, rise: 12, ratio: 16, nox: 10, bz: 10, east: 8, lx: 20 \};/.test(fire) && /var HIGH = 70, WATCH = 55, REGIONAL = 8;/.test(fire), 'C-A weights 10/14/12/16/10/10/8/20, HIGH 70, WATCH 55');
  ok(/reason: 'misaligned'/.test(fire) && /liveStatus/.test(fire) && /tEnd <= archEnd/.test(fire), 'evaluateLive: common end, no archive overlap, explicit status');
  // fetch_sviva: per-pollutant coverage on the station timebase, ozone, stale, empty refs, aligned live windows
  ok(/def need_for\(times, minutes, frac=0\.5\)/.test(py) && /min\(cap, max\(5\.0, step\)\)/.test(py), 'coverage uses a 5-min baseline, step capped at 60 min');
  ok(/len\(v\) >= need\}/.test(py) && /len\(xs\) >= need\}/.test(py) && /len\(v\) >= MIN_HOURS_PER_DAY\}/.test(py), 'hourly_rows / rolling_hours / daily_series judge coverage per pollutant');
  ok(/"n": \{k: len\(xs\)/.test(py) && /"n": \{k: len\(v\)/.test(py), 'sample counts stored in rolling windows and daily series');
  ok(/need_for\(\[t for t, _ in points\], 8 \* 60, frac=0\.75\)/.test(py) && /o3 or \{"hourly": None, "daily": None, "window": "8h"\}/.test(py), 'ozone 8-h: station timebase; no valid window -> O3 hourly/daily null');
  ok(/STALE_AFTER = timedelta\(hours=2\)/.test(py) && /"stale": age > STALE_AFTER/.test(py) && /"ageMinutes"/.test(py), 'stale when the latest reading is > 2 h old');
  ok(/pts = points_of\(avg\)\n    if not pts:\n        raise RuntimeError/.test(py.replace(/\r\n/g, '\n')), 'fetch_reference raises on an empty answer');
  ok(/live_end = align_rolling\(stations, references\)/.test(py) && /ALIGN_WITHIN = timedelta\(minutes=30\)/.test(py), 'live windows aligned to one end before writing');
}

// v3.5.14 round 2
{
  for (const mode of MODES) {
    const none = G.computeGuidance(station('x', 'בדיקה', hourly({ PM25: null, PM10: null })), clearCtx(mode));
    ok(none && none.noData && none.lvl === null && none.stationLvl === null && none.reason === 'אין מספיק נתונים עדכניים', 'no valid reading -> neutral no-data (' + mode + ')');
    const stale = G.computeGuidance(station('x', 'בדיקה', hourly({ PM25: 50 })), { ...clearCtx(mode), stale: true });
    ok(stale && stale.noData && stale.stale && stale.lvl === null, 'stale station -> no-data even with an old high value (' + mode + ')');
    const fresh = G.computeGuidance(station('x', 'בדיקה', hourly({ PM25: 10 })), clearCtx(mode));
    ok(fresh && !fresh.noData && fresh.lvl === 0, 'fresh valid reading still green (' + mode + ')');
  }
  ok(/const now = mAt \? 'נמדד ב-'/.test(appSrc) && !/const now = new Date\(\)\.toLocaleString/.test(appSrc), 'MOEP summary uses measuredAt, not the current time');
  ok(!/\(פרופיל\)|בסיס היסטורי\)|byHour = \[0\.|const factors = pol === 'O3'|baseDaily = \[/.test(appSrc), 'no synthetic trend curves left');
  ok(/שעות מעל ערך הייחוס היממתי/.test(appSrc) && /אין עדיין מספיק נתונים לטווח הזה/.test(appSrc) && /function ensureMonthlyArchive/.test(appSrc), 'trend: real data only, PM hourly label, monthly from archives');
  ok(/status\.live = true;\n\s*\/\/ fast first paint[^\n]*\n\s*try \{ renderMatrix\(\); \}/.test(appSrc.replace(/\r\n/g, '\n')) && /return status;/.test(appSrc), 'live renders before the archive; loadLiveData returns a status');
  ok(/if \(!r \|\| !r\.live\) throw/.test(appSrc) && /שגיאה – הנתונים לא רועננו/.test(appSrc), 'refresh button reports failures honestly');
  ok(/const WIND_FC_BY_STATION = \{\};/.test(appSrc) && !/WIND_FORECAST_CACHE/.test(appSrc), 'wind forecast cached per station');
  ok(/אין תחזית זמינה/.test(appSrc) && /סיכון לעשן מהמזרח/.test(appSrc) && !/סיכון גבוה ללכידת עשן/.test(appSrc), 'no-forecast text + "סיכון לעשן מהמזרח"');
  ok(/\$\{escHtml\(f\.dt\)\}/.test(appSrc) && /f\.reasons\.map\(escHtml\)/.test(appSrc), 'dev scanner escapes file text');
}

// v3.5.15: 12-h wind strip
ok(htmlSrc.includes('🌬️ תנאי הרוח ב-12 השעות הקרובות') && htmlSrc.includes('id="airingSummary"') && !/מתי כדאי לאוורר|מתי הרוח תנקה/.test(htmlSrc + appSrc), 'airing strip heading + summary line');
ok(/const rangeOf = g => `\$\{g\.slots\[0\]\.time\}–\$\{nextHour/.test(appSrc) && !/g\.slots\.length > 1 \? /.test(appSrc), 'every tile label is a range (no bare single hour)');
ok(/' • אין שעות עם פיזור טוב ב-12 השעות הקרובות'/.test(appSrc) && /'✓ רוח טובה לפיזור צפויה ב-'/.test(appSrc), 'summary texts for good / no good hours');
// v3.5.27: summary leads with the CURRENT slot; green only when the first slot is good
ok(/first = groups\[0\]/.test(appSrc) && /if \(first && first\.s\[0\] === S\.low\[0\]\) \{\s*sumEl\.className = 'text-\[13px\] font-bold text-emerald-300';/.test(appSrc), 'summary green only when the first (current) slot is good');
ok(/const red = !!first && first\.s\[2\] === '✕';/.test(appSrc) && /text-rose-300' : 'text-amber-300'/.test(appSrc) && /\(red \? '✕' : '⚠'\) \+ ' כרגע פיזור איטי'/.test(appSrc), 'amber/red summary leads with current status, never green');
ok(/low: \['פיזור טוב', '[^']+', '✓'\]/.test(appSrc) && /med: \['רוח חלשה', '[^']+', '⚠'\]/.test(appSrc) && /high: \['פיזור איטי · רוח ממזרח', '[^']+', '✕'\]/.test(appSrc) && /'פיזור איטי מאוד', S\.high\[1\], '✕'/.test(appSrc), 'status icons ✓ / ⚠ / ✕ per tile');

// v3.5.16 polish
ok(appSrc.includes('רוח חלשה בשעות הקרובות – פיזור אוויר איטי') && !appSrc.includes('הזיהום מתפזר לאט'), 'trapped-air note does not imply active pollution');
ok(/<span class="wind-tag-text">🧭 רוח מ/.test(appSrc), 'wind badge text sits in one inline span (spacing kept)');

// v3.5.17: field-delay note under the hero "עודכן" line
ok(appSrc.includes('<div class="delay-note text-[12px] font-semibold mt-1 leading-snug">⏱️ עדכון בדיליי טבעי של כ-<bdi dir="ltr">20–60</bdi> דק\' מהשטח</div>'), 'hero card: delay note (12px, LTR range)');

// v3.5.18: benchmark label + toggle grouped (no split across desktop width)
ok(/<div class="flex items-center justify-start gap-3">\s*<span[^>]*>בסיס השוואה:<\/span>/.test(htmlSrc) && !htmlSrc.includes("בסיס השוואה לצבעים:"), "benchmark label short + grouped with toggle");

// v3.5.19: dispersion traffic light only on smoke / non-ozone exceedance
{ const G = require('../js/guidance.js'), da = G.dispersionAlert;
  ok(!da(null) && !da({ noData: true, smoke: 'high' }), 'dispersionAlert: no data -> neutral');
  ok(!da({ lvl: 0, worst: { key: 'PM25' } }), 'dispersionAlert: good air -> neutral');
  ok(!da({ lvl: 1, worst: { key: 'O3' } }) && !da({ lvl: 2, worst: { key: 'O3' } }), 'dispersionAlert: ozone-only -> neutral');
  ok(da({ lvl: 1, worst: { key: 'O3' }, isDust: true }), 'dispersionAlert: ozone + dust -> alert');
  ok(da({ lvl: 0, smoke: 'watch' }) && da({ lvl: 0, smoke: 'high' }), 'dispersionAlert: smoke 💨/🚨 -> alert');
  ok(['PM25', 'PM10', 'NO2', 'C6H6'].every(k => da({ lvl: 1, worst: { key: k } })), 'dispersionAlert: particle / non-O3 exceedance -> alert'); }
ok(!/עשן מהמזרח/.test(appSrc.slice(appSrc.indexOf('function renderAiringStrip'), appSrc.indexOf('function computeGuidance('))), 'strip never says "עשן מהמזרח"');
ok(/const trapNote = dispAlert && !gw12 && g\.trapped/.test(appSrc) && /const when = dispAlert && gw12/.test(appSrc), 'hero dispersion notes gated by dispersionAlert');
ok(/'רוח חלשה' : ws < 5 \? 'רוח מתונה' : 'רוח ערה'/.test(appSrc), 'neutral strip: wind strength words');

// v3.5.20: one dispersion line on the hero card + amber subtitle
ok(appSrc.includes("'מהיום ' : 'ממחר '") && !/מ-<strong>|החל מ-|מ-היום|מ-מחר/.test(appSrc.slice(appSrc.indexOf('function renderDecisionCard'), appSrc.indexOf('function renderDecisionCard') + 6000)), 'hero: "מהיום"/"ממחר" without a hyphen');
ok(appSrc.includes("windWeakNow ? 'רוח חלשה כרגע – ' : 'תנאי פיזור מוגבלים כרגע – '") && /פיזור טוב יותר צפוי \$\{fromDay\(gw12\)\}ב-<bdi dir="ltr">/.test(appSrc), 'hero: merged dispersion line with LTR time');
{ const G = require('../js/guidance.js'); const st = { id: 'x', shortName: 'בדיקה', metrics: { PM25: { hourly: 30 } } };
  const g = G.computeGuidance(st, { mode: 'target' }); ok(g && g.lvl === 1 ? g.reason === 'רמת המזהמים בשעה האחרונה מוגברת.' : true, 'amber subtitle: "מוגברת" (' + (g && g.reason) + ')'); }
ok(!require('fs').readFileSync(require('path').join(__dirname, '../js/guidance.js'), 'utf8').includes('בשעה האחרונה גבוהה.'), 'old "גבוהה." subtitle gone');

// v3.5.26: box 1 = archive + live tail; calm NEUTRAL card (station-scoped), real 24 h mean vs mode, neighbour line
ok(!appSrc.includes('אין אירוע עשן') && !appSrc.includes('quiet24') && !appSrc.includes('✓ לא זוהו'), 'no green "✓" / quiet24 leftovers in the 24 h box');
ok(appSrc.includes('לא זוהו אירועי עשן בתחנה ב-24 השעות האחרונות') && /class="calm24 w-full text-right rounded-lg border border-slate-600 bg-slate-800\/70/.test(appSrc), 'calm neutral card with station-scoped title');
ok(/const RL = window\.FIRE_LIVE && window\.FIRE_LIVE\.S/.test(appSrc) && /const eps = FireV2B\.episodes\(RL, st\.id\)/.test(appSrc), 'box 1 uses FIRE_LIVE (archive + live tail)');
ok(/AQStd\.limit\('PM25', 'd', mode\)/.test(appSrc) && /const mean = vals\.length >= 18/.test(appSrc), 'box 1 compares the 24 h mean (not hourly counts) with AQStd daily limit by mode');
ok(!/שעות מעל יעד WHO/.test(appSrc.slice(appSrc.indexOf('function runRetrospectiveFireScan'), appSrc.indexOf('function jumpToTrend'))), 'no hourly "שעות מעל יעד WHO" count in the scan');
ok(appSrc.includes("'💨 באזור ב-24ש\\': '") && /<div class="text-\[12px\] text-amber-200 mt-1">/.test(appSrc), 'neighbour smoke line (💨 באזור ב-24ש\': …)');
ok(appSrc.includes("'האוויר מאובק.'") && !appSrc.includes('לא עשן שריפה'), 'dust tile: no absolute "לא עשן שריפה"');

// v3.5.22: no v2b internals sentence in the Trends station summary
ok(!appSrc.includes("בגלאי v2b") && !appSrc.includes("האירועים מחושבים מהארכיון השעתי") && appSrc.includes("ממוצע 30 יום: <span class=\"mono text-white\">${st.pm25_annual ?? '—'} µg/m³</span>."), "trends summary: PM2.5 peak + 30d average only");

// v3.5.23: outdated dot legend removed from the desktop tab bar (colours live in "מקרא סימונים")
ok(!htmlSrc.includes("חריגה מתקן חוקי!") && !htmlSrc.includes("חריגה מיעד בריאותי</span>") && htmlSrc.includes("מקרא סימונים"), "tab bar: no floating colour-dot legend");

// v3.5.24: py-air-sviva-api link is dev-only; envihaifa.net labelled as the station owner
ok(/class="dev-only px-2\.5 py-1[^"]*"[^>]*>[^<]*py-air-sviva-api<\/a>/.test(htmlSrc) && htmlSrc.includes(">איגוד ערים חיפה (בעלי התחנות)</a>") && !/>envihaifa\.net<\/a>/.test(htmlSrc), "sources row: py-air-sviva-api dev-only, envihaifa labelled as station owner");

// v3.5.25: non-contradicting dust wording; "weak wind" only when measured wind < 1.5 m/s
{ const gsrc = require('fs').readFileSync(require('path').join(__dirname, '../js/guidance.js'), 'utf8');
  ok(!gsrc.includes('לא עשן שריפה') && gsrc.includes("'נמדדת עלייה באבק / אובך.'"), 'dust subtitle: "נמדדת עלייה באבק / אובך." instead of the absolute "(לא עשן שריפה)"'); }
ok(/const windWeakNow = Number\.isFinite\(curWs\) && curWs < 1\.5;/.test(appSrc) && /windWeakNow \? 'רוח חלשה בשעות הקרובות/.test(appSrc) && appSrc.includes("'תנאי פיזור מוגבלים בשעות הקרובות'"), 'dispersion wording gated by measured wind < 1.5 m/s');

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
