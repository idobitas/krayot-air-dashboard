// Headless UI check at 390px (Playwright Chromium). Run: node tests/ui.js
// Serves the repo locally, visits all 3 tabs in both benchmark modes and asserts:
// no console/page errors, no horizontal overflow / clipped / overlapping controls,
// LTR isolation of units & formulas, no banned text on the default view.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..'), SHOTS = path.join(__dirname, 'screenshots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }); res.end(buf);
  });
});

let fails = 0, passes = 0;
const ok = (cond, msg) => { if (cond) passes++; else { fails++; console.error('FAIL: ' + msg); } };

// runs inside the page: layout + RTL + banned-text audit of the visible tab
function audit({ banned }) {
  const issues = { overflow: null, clipped: [], overlap: [], rtl: [], nested: [], small: [], contrast: [], banned: [] };
  const vw = window.innerWidth;
  if (document.documentElement.scrollWidth > vw) issues.overflow = `${document.documentElement.scrollWidth} > ${vw}`;
  // Chrome keeps boxes for content of a CLOSED <details>; anything outside its <summary> is not visible
  const inClosedDetails = el => { for (let d = el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) { if (!d.open && !d.querySelector(':scope > summary')?.contains(el)) return true; } return false; };
  const visible = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && el.offsetParent !== null && !inClosedDetails(el); };
  const fixedish = el => { for (let e = el; e; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
  const inHScroll = el => { for (let e = el.parentElement; e; e = e.parentElement) { const cs = getComputedStyle(e); if (/(auto|scroll)/.test(cs.overflowX) && e.scrollWidth > e.clientWidth) return true; } return false; };
  const label = el => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const panel = document.querySelector('.tab-panel:not(.hidden)');
  const controls = [...document.querySelectorAll('button, a[href], summary, .rounded-full')].filter(el => visible(el) && !fixedish(el) && (panel ? panel.contains(el) || el.closest('#decisionCard') : true));
  controls.forEach(el => {
    const r = el.getBoundingClientRect();
    const truncated = el.closest('.truncate') || el.querySelector('.truncate');
    if (!truncated && el.scrollWidth > el.clientWidth + 1) issues.clipped.push(`${label(el)} (content ${el.scrollWidth} > box ${el.clientWidth})`);
    if (!inHScroll(el) && (r.right > vw + 1 || r.left < -1)) issues.clipped.push(`${label(el)} (off-screen ${Math.round(r.left)}..${Math.round(r.right)})`);
  });
  const boxes = controls.filter(el => el.matches('button, a[href], summary') && !inHScroll(el)).map(el => ({ el, r: el.getBoundingClientRect() }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (w > 2 && h > 2) issues.overlap.push(`"${label(a.el)}" × "${label(b.el)}"`);
  }
  // RTL: units / formulas in dynamic station content must sit inside dir="ltr" or <bdi>
  const TOKEN = /PM2\.5|µg\/m³|NO₂|O₃|\bppb\b|WHO|IARC|\d°|m\/s/;
  ['#decisionCard', '#stationPillsStrip', '#stationInspectorCard', '#pollutantCardsGrid', '#stationAdvanced', '#trendChartSummary', '#paramCardsGrid'].forEach(sel => {
    const root = document.querySelector(sel); if (!root || !visible(root)) return;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!TOKEN.test(n.nodeValue) || !n.parentElement || !visible(n.parentElement)) continue;
      if (!n.parentElement.closest('bdi, [dir="ltr"]')) issues.rtl.push(`${sel}: "${n.nodeValue.trim().slice(0, 50)}"`);
    }
  });
  // no nested parentheses in a standards sub-note, e.g. "(תקן: 37.5 (יעד WHO: 15))"
  document.querySelectorAll('#pollutantCardsGrid span').forEach(el => { if (visible(el) && /\([^()]*\(/.test(el.textContent)) issues.nested.push(label(el)); });
  // touch targets: every visible button / summary in header, card and tab is >= 40px tall (the ⚙️ also wide)
  [document.querySelector('header'), document.getElementById('decisionCard'), panel].filter(Boolean).forEach(root => root.querySelectorAll('button, summary').forEach(el => {
    if (!visible(el)) return; const r = el.getBoundingClientRect();
    if (r.height < 39.5 || r.width < 39.5) issues.small.push(`${label(el) || el.id} ${Math.round(r.width)}×${Math.round(r.height)}`);
  }));
  // WCAG AA text contrast (4.5:1, 3:1 for large text) incl. inherited opacity
  const rgb = c => (c.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number);
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const mix = (t, b) => { const a = t[3] == null ? 1 : t[3]; return [0, 1, 2].map(i => t[i] * a + b[i] * (1 - a)); };
  const bgOf = el => { const st = []; for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length === 4 && c[3] === 0) continue; st.push(c); if (c.length === 3 || c[3] === 1) break; }
    let base = rgb(getComputedStyle(document.body).backgroundColor).slice(0, 3); for (let i = st.length - 1; i >= 0; i--) base = mix(st[i], base); return base; };
  [document.querySelector('header'), document.getElementById('decisionCard'), panel, document.querySelector('footer')].filter(Boolean).forEach(root => root.querySelectorAll('*').forEach(el => {
    if (![...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim()) || !visible(el)) return;
    const cs = getComputedStyle(el), bg = bgOf(el); let fg = rgb(cs.color); if (fg.length === 4) fg = mix(fg, bg);
    let op = 1; for (let e = el; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity); if (op < 1) fg = mix([...fg, op], bg);
    const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize), need = (size >= 24 || (parseInt(cs.fontWeight) >= 700 && size >= 18.66)) ? 3 : 4.5;
    if (ratio < need) issues.contrast.push(`${label(el)} ${ratio.toFixed(2)}`);
  }));
  const text = document.body.innerText;
  banned.forEach(b => { if (text.includes(b)) issues.banned.push(b); });
  return issues;
}

// runs inside the page: readable + consistent font sizes on the visible tab (footer excluded)
function fontAudit() {
  const out = { small: [], big: [], mismatch: [] };
  const inClosed = el => { for (let d = el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) { if (!d.open && !d.querySelector(':scope > summary')?.contains(el)) return true; } return false; };
  const shown = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && el.offsetParent !== null && !inClosed(el); };
  const fs = el => parseFloat(getComputedStyle(el).fontSize);
  const label = el => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  const panel = document.querySelector('.tab-panel:not(.hidden)');
  const scope = [document.querySelector('header'), document.getElementById('decisionCard'), panel].filter(Boolean);
  const texty = el => [...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim());
  const STRICT = '.station-pill, #stationInspectorCard, button, a[href].rounded-full, #pollutantCardsGrid summary';
  scope.forEach(root => root.querySelectorAll('*').forEach(el => {
    if (!texty(el) || !shown(el) || el.closest('footer, script, style, svg, canvas')) return;
    const f = fs(el);
    if (f < 12) out.small.push(`${label(el)} (${f}px)`);
    else if (el.closest(STRICT) && f < 13) out.big.push(`${label(el)} (${f}px)`);
  }));
  // consistency between siblings of the same kind
  const same = (name, els) => { const v = [...new Set(els.filter(shown).map(fs))]; if (v.length > 1) out.mismatch.push(`${name}: ${v.join(' / ')}px`); };
  same('station buttons (name)', [...document.querySelectorAll('.station-pill')].map(p => p.querySelector('.font-extrabold')).filter(Boolean));
  same('accordion row titles', [...document.querySelectorAll('#pollutantCardsGrid > details > summary > span:first-child > span:first-child')]);
  same('accordion row status', [...document.querySelectorAll('#pollutantCardsGrid > details > summary > span:nth-child(2)')]);
  same('report buttons', [...document.querySelectorAll('#decisionCard .mt-2 > .flex > a, #decisionCard .mt-2 > .flex > button')]);
  if (panel) same('section headers', [...panel.querySelectorAll('h2')].filter(h => !h.closest('#stationInspectorCard')));
  return out;
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' })).newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.station-pill').length > 0 && !/טוען/.test(document.getElementById('decisionCard').textContent), null, { timeout: 30000 });

  // open accordion rows survive mode / unit toggles, without a scroll jump
  await page.evaluate(() => { const d = document.querySelector('#pollutantCardsGrid details[data-pol]'); d.open = true; d.scrollIntoView({ block: 'center' }); });
  const keep = await page.evaluate(async () => {
    const key = document.querySelector('#pollutantCardsGrid details[data-pol][open]').dataset.pol, out = {};
    const row = () => document.querySelector(`#pollutantCardsGrid details[data-pol="${key}"]`);
    const top0 = row().getBoundingClientRect().top, shift = () => Math.round(Math.abs(row().getBoundingClientRect().top - top0));
    document.getElementById('btnBenchTarget').click(); out.mode = !!row()?.open; out.dyMode = shift();
    document.getElementById('btnUnitPpb').click(); out.unit = !!row()?.open; out.dyUnit = shift();
    document.getElementById('btnUnitUg').click(); document.getElementById('btnBenchEnv').click(); out.back = !!row()?.open; out.dyBack = shift();
    return out;
  });
  ok(keep.mode && keep.unit && keep.back, `open row stays open across mode/unit toggles (${JSON.stringify(keep)})`);
  ok(keep.dyMode < 2 && keep.dyUnit < 2 && keep.dyBack < 2, `open row does not move on screen (${keep.dyMode}/${keep.dyUnit}/${keep.dyBack}px)`);
  await page.evaluate(() => { document.querySelectorAll('#pollutantCardsGrid details[open]').forEach(d => d.open = false); window.scrollTo(0, 0); });

  // at the top of the page the toggles never drift the page down (with or without an open row)
  const top = await page.evaluate(async () => {
    const out = {}, tick = () => new Promise(r => requestAnimationFrame(() => r()));
    const run = async () => { const ys = []; for (const id of ['btnBenchTarget', 'btnUnitPpb', 'btnUnitUg', 'btnBenchEnv']) { document.getElementById(id).click(); await tick(); ys.push(Math.round(window.scrollY)); } return ys; };
    window.scrollTo(0, 0); await tick(); out.closed = await run();
    document.querySelector('#pollutantCardsGrid details[data-pol]').open = true; window.scrollTo(0, 0); await tick(); out.open = await run();
    document.querySelectorAll('#pollutantCardsGrid details[open]').forEach(d => d.open = false);
    const y = 400; window.scrollTo(0, y); await tick(); out.scrolledNoRow = await run(); out.y = y;
    window.scrollTo(0, 0);
    return out;
  });
  ok(top.closed.every(v => v === 0) && top.open.every(v => v === 0), `toggles at the top keep scrollY 0 (${JSON.stringify(top)})`);
  ok(top.scrolledNoRow.every(v => Math.abs(v - top.y) <= 1), `toggles with no open row keep scrollY (${top.scrolledNoRow})`);

  // Now tab: no smoke jump button (the "מגמות ואירועים" tab covers it); explanation stays in "מקרא סימונים" (🚨)
  const smoke = await page.evaluate(() => {
    const p = document.getElementById('pirateFireIntelPanel'), ex = document.querySelector('details .smoke-explainer');
    const nowTab = document.querySelector('.tab-panel:not(.hidden)');
    return { empty: !p || (p.innerHTML.trim() === '' && p.classList.contains('hidden')),
      jump: [...(nowTab ? nowTab.querySelectorAll('button') : [])].some(x => x.textContent.includes('מתי היו סימני עשן')),
      ex: !!ex && ex.textContent.startsWith('🚨'), fire: /🔥 שריפות גזם/.test(document.body.innerHTML) };
  });
  ok(smoke.empty && !smoke.jump, `Now tab has no smoke jump button (${JSON.stringify(smoke)})`);
  ok(smoke.ex && !smoke.fire, 'smoke explanation sits in the legend with 🚨');
  // expanded pollutant rows: no inner header / "עכשיו:" pill; PM hourly row names the daily threshold; 💡 tips = 3 short lines
  const acc = await page.evaluate(() => {
    const out = { pills: document.querySelectorAll('#pollutantCardsGrid .now-badge').length, inner: [], pm: {}, tips: {} };
    const st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId), mode0 = APP_STATE.benchmarkMode;
    document.querySelectorAll('#pollutantCardsGrid details[data-pol]').forEach(d => {
      const name = d.querySelector(':scope > summary .font-extrabold').textContent.trim();
      const body = [...d.children].filter(x => x.tagName !== 'SUMMARY').map(x => x.textContent).join(' ');
      const hdr = [...d.querySelectorAll(':scope > div span.font-extrabold')].some(x => x.textContent.trim() === name);
      if (hdr || body.includes('עכשיו:')) out.inner.push(d.dataset.pol);
      const tip = d.querySelector('details[data-pol-tip] .tip-lines');
      if (tip) out.tips[d.dataset.pol] = [...tip.querySelectorAll('p')].map(p => p.textContent.replace(/\s+/g, ' ').trim());
    });
    // force a last-hour value so the check never depends on a live sensor gap
    const kept = {}; ['PM25', 'PM10'].forEach(k => { if (st.metrics[k]) { kept[k] = st.metrics[k].hourly; st.metrics[k].hourly = 20; } });
    for (const mode of ['env', 'target']) {
      APP_STATE.benchmarkMode = mode; renderMatrix();
      ['PM25', 'PM10'].forEach(k => { const d = document.querySelector(`#pollutantCardsGrid details[data-pol="${k}"]`); if (d) out.pm[mode + k] = d.textContent.replace(/\s+/g, ' '); });
    }
    Object.entries(kept).forEach(([k, v]) => { st.metrics[k].hourly = v; });
    APP_STATE.benchmarkMode = mode0; renderMatrix();
    return out;
  });
  ok(acc.pills === 0 && !acc.inner.length, `no inner header or "עכשיו:" pill in expanded rows (${acc.pills} / ${acc.inner})`);
  const pmOk = (txt, lim) => !txt || (txt.includes('שעה אחרונה') && txt.includes('ללא תקן שעתי • מושווה לסף יממתי: ' + lim));
  ok(pmOk(acc.pm.envPM25, 37.5) && pmOk(acc.pm.targetPM25, 15) && pmOk(acc.pm.envPM10, 130) && pmOk(acc.pm.targetPM10, 45), 'PM hourly row shows the active daily threshold');
  const tipKeys = Object.keys(acc.tips);
  ok(tipKeys.length > 0 && tipKeys.every(k => acc.tips[k].length === 3 && acc.tips[k][0].startsWith('🏭 מה זה ומאיפה:') && acc.tips[k][1].startsWith('📈 מתי עולה אצלנו:') && /^📏 מדרגות הייחוס: .*(תקן חוקי|יעד WHO)/.test(acc.tips[k][2])),
    `💡 tips are 3 lines (${JSON.stringify(acc.tips).slice(0, 300)})`);
  ok(!acc.tips.PM25 || acc.tips.PM25[2] === '📏 מדרגות הייחוס: יעד WHO: 15 (שנתי 5) • תקן חוקי: 37.5 (שנתי 25)', 'PM2.5 reference line: ' + (acc.tips.PM25 || [])[2]);

  // formula pill in every collapsed accordion header; no "אינוורסיה" on the page text
  const pill = await page.evaluate(() => { const rows = [...document.querySelectorAll('#pollutantCardsGrid > details > summary')];
    return { rows: rows.length, pills: rows.filter(r => { const p = r.querySelector('.formula-pill'); return p && getComputedStyle(p).borderTopWidth !== '0px' && p.textContent.trim(); }).length,
      inv: /אינוורסי|אינברסי/.test(document.body.innerText) }; });
  ok(pill.rows > 0 && pill.pills === pill.rows, `formula pill in each accordion header (${pill.pills}/${pill.rows})`);
  ok(!pill.inv, 'no "אינוורסיה" in visible text');

  // lagging / missing data: last-reading time only where data is missing; never on live readings
  const lag = await page.evaluate(() => {
    const st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId), out = {};
    if (!st.metrics.PM25) return null;
    const keep = { h: st.metrics.PM25.hourly, hist: st.history24h, stale: st.stale, live: st.live };
    const t0 = '2026-11-24T14:30:00+02:00';
    st.history24h = [{ t: '2026-11-24T14:00:00+02:00', PM25: 5 }, { t: t0, PM25: 4 }, { t: '2026-11-24T15:00:00+02:00' }];
    st.metrics.PM25.hourly = null; renderMatrix();
    const row = document.querySelector('#pollutantCardsGrid details[data-pol="PM25"]');
    out.head = row.querySelector(':scope > summary').textContent.replace(/\s+/g, ' ');
    out.body = row.textContent.replace(/\s+/g, ' ');
    out.fmt = fmtLastAt(t0); out.ltr = row.querySelectorAll('bdi[dir="ltr"]').length;
    out.font = Math.min(...[...row.querySelectorAll('.last-at')].map(e => parseFloat(getComputedStyle(e).fontSize)));
    st.metrics.PM25.hourly = 12; renderMatrix();
    out.liveClean = !document.querySelector('#pollutantCardsGrid details[data-pol="PM25"] > summary .last-at');
    st.stale = true; st.live = Object.assign({}, st.live, { measuredAt: t0 }); renderMatrix();
    out.pill = (document.querySelector(`.station-pill[data-station-id="${st.id}"] .stale-at`) || {}).textContent;
    Object.assign(st.metrics.PM25, { hourly: keep.h }); st.history24h = keep.hist; st.stale = keep.stale; st.live = keep.live; renderMatrix();
    return out;
  });
  ok(!lag || (lag.head.includes('(אחרון: ' + lag.fmt + ')') && lag.body.includes('אין נתון (אחרון: ' + lag.fmt + ')') && lag.ltr >= 2 && lag.font >= 12),
    `missing last hour shows the last reading time (${JSON.stringify(lag)})`);
  ok(!lag || lag.liveClean, 'no timestamp on a live reading');
  ok(!lag || lag.pill === 'נתון מ-' + lag.fmt, `stale station pill shows "נתון מ-" (${lag && lag.pill})`);

  // wind risk: no particle sensor -> 0 station points (no fake 18); a live refresh drops values that turned null
  const risk = await page.evaluate(async () => {
    const slot = { ws: 1, wd: 100, gust: 0, time: '22:00' };
    const out = { noPm: computeCombinedHourRisk(slot, { metrics: {} }).score, pm35: computeCombinedHourRisk(slot, { metrics: { PM25: { hourly: 35 } } }).score };
    const st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId);
    st.metrics.FAKE_STALE = { hourly: 99 }; st.last30m.FAKE_STALE = 99;
    // the real 10-min refresh path (the "רענן נתוני אמת" button calls loadLiveData)
    const btn = document.getElementById('btnRefreshLive'); btn.click();
    for (let i = 0; i < 100 && !/רוענן|שגיאה/.test(btn.textContent); i++) await new Promise(r => setTimeout(r, 100));
    out.btn = btn.textContent.trim();
    out.cleared = out.btn.includes('רוענן') && !st.metrics.FAKE_STALE && !(st.last30m && 'FAKE_STALE' in st.last30m);
    out.hasLive = Object.keys(st.metrics).length > 0;
    renderMatrix();
    return out;
  });
  ok(risk.noPm === 75 && risk.pm35 === 100, `wind risk: no PM -> 0 station points (${JSON.stringify(risk)})`);
  ok(risk.cleared && risk.hasLive, 'live refresh clears stale metrics and reloads fresh ones');

  // v3.5.14: no-data card, honest refresh, real-only trend, per-station forecast, scanner escaping
  const r2 = await page.evaluate(async () => {
    const out = {}, st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId);
    const keepStale = st.stale; st.stale = true; renderMatrix();
    out.card = document.getElementById('decisionCard').textContent.includes('אין מספיק נתונים עדכניים');
    out.cardGreen = /איכות אוויר טובה/.test(document.getElementById('decisionCard').textContent);
    out.pill = (document.querySelector(`.station-pill[data-station-id="${st.id}"]`) || {}).textContent.includes('אין נתונים');
    st.stale = keepStale; renderMatrix();
    // honest refresh: make live_krayot.json fail with 503 once
    const realFetch = window.fetch; window.fetch = (u, o) => String(u).includes('live_krayot.json') ? Promise.resolve(new Response('x', { status: 503 })) : realFetch(u, o);
    const btn = document.getElementById('btnRefreshLive');
    for (let i = 0; i < 50 && btn.disabled; i++) await new Promise(r => setTimeout(r, 100)); // previous refresh label resets after 2 s
    btn.click();
    for (let i = 0; i < 100 && !/רוענן|שגיאה/.test(btn.textContent); i++) await new Promise(r => setTimeout(r, 100));
    out.refresh = btn.textContent.trim(); window.fetch = realFetch;
    // trend: hourly with too few real rows -> message, never a profile curve
    const keepH = window.HISTORY_90D; window.HISTORY_90D = { [st.id]: { rows: [{ t: '2026-11-24T10:00:00+02:00', PM25: 9 }] } };
    document.getElementById('trendHorizonSelect').value = 'hourly'; updateCharts();
    out.trendMsg = document.getElementById('trendChartSummary').textContent.includes('אין עדיין מספיק נתונים לטווח הזה');
    window.HISTORY_90D = keepH; updateCharts();
    out.pmLabel = st.metrics.PM25 ? /שעות מעל ערך הייחוס היממתי|אין עדיין מספיק נתונים/.test(document.getElementById('trendChartSummary').textContent) : true;
    out.noProfile = !/פרופיל|בסיס היסטורי/.test(document.body.innerHTML);
    // monthly view comes from the archive files
    document.getElementById('trendHorizonSelect').value = 'monthly'; updateCharts();
    for (let i = 0; i < 80 && !window.__archMonthly && !window.__archMonthlyErr; i++) await new Promise(r => setTimeout(r, 100));
    updateCharts();
    out.monthly = Array.isArray(window.__archMonthly) && window.__archMonthly.length > 0;
    document.getElementById('trendHorizonSelect').value = 'hourly'; updateCharts();
    return out;
  });
  ok(r2.card && !r2.cardGreen && r2.pill, `stale station -> grey "אין מספיק נתונים עדכניים" card + pill (${JSON.stringify(r2)})`);
  ok(/שגיאה/.test(r2.refresh) && !/רוענן ✓/.test(r2.refresh), `503 on refresh is reported as an error (${r2.refresh})`);
  ok(r2.trendMsg && r2.pmLabel && r2.noProfile, 'trend shows real data only (message when too few hours, PM label)');
  ok(r2.monthly, 'monthly trend loads the archive_YYYY_MM.json files');

  // v3.5.15 / v3.5.19: 12-h wind strip — neutral unless smoke / non-O3 exceedance (states forced via a guidance stub)
  const airProbe = async () => {
    const st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId), keepFc = WIND_FC_BY_STATION[st.id], orig = AQGuidance.computeGuidance;
    const force = o => { AQGuidance.computeGuidance = (s, ctx) => Object.assign(orig(s, ctx), { noData: false, stale: false, smoke: null, isDust: false, trapped: true, goodWindow: { time: '15:00', date: '' } }, o); };
    const slots = (mk) => Array.from({ length: 12 }, (_, i) => ({ time: String((8 + i) % 24).padStart(2, '0') + ':00', date: '29/11', ...mk(i) }));
    const read = () => { const el = document.getElementById('airingStrip'), sum = document.getElementById('airingSummary'), card = document.getElementById('decisionCard');
      const tiles = [...el.querySelectorAll('.airing-tile')];
      return { sum: sum.textContent.trim(), sumCls: sum.className, sumShown: sum.getBoundingClientRect().height > 0, sumLtr: sum.querySelectorAll('bdi[dir="ltr"]').length, text: el.textContent,
        ranges: tiles.map(t => (t.querySelector('bdi[dir="ltr"]') || {}).textContent), icons: tiles.map(t => (t.querySelector('.airing-icon') || {}).textContent || ''),
        neutral: tiles.every(t => t.classList.contains('airing-neutral') && !/emerald|orange|rose|amber/.test(t.className)),
        minPx: Math.min(...tiles.flatMap(t => [...t.querySelectorAll('*')].map(x => parseFloat(getComputedStyle(x).fontSize)))),
        iconPx: tiles.some(t => t.querySelector('.airing-icon')) ? Math.min(...tiles.map(t => parseFloat(getComputedStyle(t.querySelector('.airing-icon')).fontSize))) : 99,
        cardSlow: /פיזור אוויר איטי|תנאי פיזור מוגבלים|צפוי פיזור טוב יותר/.test(card.textContent), compass: !!card.querySelector('.wind-tag-text') }; };
    const run = (o, mk) => { force(o); WIND_FC_BY_STATION[st.id] = slots(mk); renderDecisionCard(); renderAiringStrip(); return read(); };
    const EAST_WEAK = () => ({ ws: 1, wd: 100, gust: 0 }), MIX = i => i === 5 ? { ws: 6, wd: 270, gust: 9 } : { ws: 1, wd: 100, gust: 0 };
    if (!st.metrics.PM25) st.metrics.PM25 = {}; const keepPm = st.metrics.PM25.hourly; st.metrics.PM25.hourly = 40;
    const out = {
      good: run({ lvl: 0, worst: { key: 'PM25' } }, MIX),
      o3: run({ lvl: 1, worst: { key: 'O3' } }, i => ({ ws: i < 4 ? 1 : i < 8 ? 3 : 6, wd: 100, gust: 0 })),
      red: run({ lvl: 1, worst: { key: 'PM25' } }, EAST_WEAK),
      west: run({ lvl: 1, worst: { key: 'PM10' } }, () => ({ ws: 1, wd: 180, gust: 0 })),
      mix: run({ lvl: 0, smoke: 'watch' }, MIX),
      // v3.5.27: first slot amber (weak wind, score ~63), a good hour later -> amber summary that leads with the current state
      amber: run({ lvl: 1, worst: { key: 'PM25' } }, i => i === 0 ? { ws: 3, wd: 100, gust: 0 } : i === 5 ? { ws: 6, wd: 270, gust: 9 } : { ws: 1, wd: 100, gust: 0 }),
      green: run({ lvl: 2, worst: { key: 'PM25' } }, () => ({ ws: 6, wd: 270, gust: 9 }))
    };
    AQGuidance.computeGuidance = orig; st.metrics.PM25.hourly = keepPm; WIND_FC_BY_STATION[st.id] = keepFc; renderDecisionCard(); renderAiringStrip();
    return out;
  };
  const air = await page.evaluate(airProbe);
  // v3.5.20: hero card shows ONE 🌬️ dispersion line (window within 12 h -> merged; none -> slow-dispersion note)
  const disp = await page.evaluate(() => {
    const st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId), keepFc = WIND_FC_BY_STATION[st.id], orig = AQGuidance.computeGuidance;
    const dm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit' }).format(new Date());
    WIND_FC_BY_STATION[st.id] = Array.from({ length: 12 }, (_, i) => ({ time: String((8 + i) % 24).padStart(2, '0') + ':00', date: dm, ws: 1, wd: 100, gust: 0 }));
    const read = o => { AQGuidance.computeGuidance = (s, c) => Object.assign(orig(s, c), { noData: false, stale: false, smoke: null, lvl: 1, worst: { key: 'PM25' }, trapped: true }, o); renderDecisionCard();
      const n = [...document.querySelectorAll('#decisionCard .disp-note')]; return { n: n.length, t: n.map(x => x.textContent.trim()), ltr: n.map(x => (x.querySelector('bdi[dir="ltr"]') || {}).textContent || ''), px: Math.min(99, ...n.map(x => parseFloat(getComputedStyle(x).fontSize))),
        all: (document.getElementById('decisionCard').textContent.match(/🌬️/g) || []).length }; };
    const keepW = st.last30m; const setW = s => { st.last30m = { windDir: 100, windSpeed: s }; renderDecisionCard(); };
    setW(0.8); const weak = { win: read({ goodWindow: { time: '13:00', date: dm } }), none: read({ goodWindow: null }) };
    setW(2.1); const strong = { win: read({ goodWindow: { time: '13:00', date: dm } }), none: read({ goodWindow: null }) };
    setW(0.8); const far = read({ goodWindow: { time: '23:00', date: '01/01' } });
    st.last30m = keepW; const out = { weak, strong, far };
    AQGuidance.computeGuidance = orig; WIND_FC_BY_STATION[st.id] = keepFc; renderDecisionCard(); return out; });
  ok(disp.weak.win.n === 1 && disp.weak.win.all === 1 && disp.weak.win.t[0] === '🌬️ רוח חלשה כרגע – פיזור טוב יותר צפוי מהיום ב-13:00' && disp.weak.win.ltr[0] === '13:00' && disp.weak.win.px >= 12, `weak measured wind (0.8 m/s) -> "רוח חלשה כרגע" merged line (${JSON.stringify(disp.weak.win)})`);
  ok(disp.strong.win.n === 1 && disp.strong.win.t[0] === '🌬️ תנאי פיזור מוגבלים כרגע – פיזור טוב יותר צפוי מהיום ב-13:00', `measured 2.1 m/s -> "תנאי פיזור מוגבלים כרגע", no "רוח חלשה" (${JSON.stringify(disp.strong.win)})`);
  ok(disp.weak.none.n === 1 && disp.weak.none.t[0] === '🌬️ רוח חלשה בשעות הקרובות – פיזור אוויר איטי', `weak wind, no window -> slow-dispersion line (${JSON.stringify(disp.weak.none)})`);
  ok(disp.strong.none.n === 1 && disp.strong.none.t[0] === '🌬️ תנאי פיזור מוגבלים בשעות הקרובות', `strong wind, no window -> "תנאי פיזור מוגבלים בשעות הקרובות" (${JSON.stringify(disp.strong.none)})`);
  ok(disp.far.n === 1 && disp.far.t[0].includes('פיזור אוויר איטי'), `window beyond 12 h -> slow-dispersion line (${JSON.stringify(disp.far)})`);
  // v3.5.22: Trends station summary has no detector-internals sentence
  await page.evaluate(() => switchTab('trends')); await page.waitForTimeout(300);
  { const t = await page.evaluate(() => document.querySelector('.tab-panel:not(.hidden)').innerText);
    ok(!/בגלאי v2b|האירועים מחושבים מהארכיון/.test(t) && /ממוצע 30 יום/.test(t), 'trends: summary without the v2b sentence, 30-day average kept'); }
const calmProbe = async () => {
    const sel = APP_STATE.selectedStationId, mode0 = APP_STATE.benchmarkMode, origEp = FireV2B.episodes, calls = [];
    const R0 = window.FIRE_LIVE || window.FIRE_V2B, last = R0.axis.length - 1;
    // forced: Motzkin has no smoke event; Kiryat Ata (kiryat_binyamin) has one inside the last 24 h
    FireV2B.episodes = (RR, id) => { calls.push(RR); return id === 'kiryat_binyamin' ? [{ start: last - 1, end: last, peak: 66 }] : []; };
    APP_STATE.selectedStationId = 'kiryat_motzkin_z2';
    const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const rgb = c => (c.match(/[\d.]+/g) || []).map(Number);
    const mix = (t, b) => { const a = t[3] == null ? 1 : t[3]; return [0, 1, 2].map(i => t[i] * a + b[i] * (1 - a)); };
    const bgOf = el => { const st = []; for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length === 4 && c[3] === 0) continue; st.push(c); if (c.length === 3 || c[3] === 1) break; }
      let base = rgb(getComputedStyle(document.body).backgroundColor).slice(0, 3); for (let i = st.length - 1; i >= 0; i--) base = mix(st[i], base); return base; };
    const ratio = el => { const bg = bgOf(el); let fg = rgb(getComputedStyle(el).color); if (fg.length === 4) fg = mix(fg, bg); const a = lum(fg), b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
    const measure = () => { renderPirateFirePanel(); const q = document.querySelector('.calm24'); if (!q) return null;
      const kids = [...q.children];
      return { title: kids[0].textContent.trim(), sub: kids[1].textContent.replace(/\s+/g, ' ').trim(), subLtr: [...kids[1].querySelectorAll('bdi[dir="ltr"]')].map(x => x.textContent),
        nb: kids[2] ? kids[2].textContent.replace(/\s+/g, ' ').trim() : '', nbLtr: kids[2] ? [...kids[2].querySelectorAll('bdi[dir="ltr"]')].map(x => x.textContent) : [],
        align: getComputedStyle(q).textAlign, minRatio: Math.min(...kids.map(ratio)), px: Math.min(...kids.map(k => parseFloat(getComputedStyle(k).fontSize))),
        cls: q.className }; };
    APP_STATE.benchmarkMode = 'target'; const tgt = measure();
    APP_STATE.benchmarkMode = 'env'; const env = measure();
    APP_STATE.benchmarkMode = mode0; FireV2B.episodes = origEp; APP_STATE.selectedStationId = sel; renderPirateFirePanel();
    return { tgt, env, tailOk: !window.FIRE_LIVE || (calls.length > 0 && calls.every(RR => RR === window.FIRE_LIVE)), calls: calls.length }; };
  // v3.5.26: Trends box 1 — calm neutral card, live tail, mean vs mode, neighbour line
  await page.evaluate(() => switchTab('trends')); await page.waitForTimeout(300);
  const calm = await page.evaluate(calmProbe);
  ok(calm && calm.tgt && calm.tgt.title === 'לא זוהו אירועי עשן בתחנה ב-24 השעות האחרונות' && calm.tgt.cls.includes('calm24') && !/orange|rose|emerald/.test(calm.tgt.cls) && calm.tgt.align.match(/right|start/) && calm.tgt.minRatio >= 4.5 && calm.tgt.px >= 12, `dark: calm neutral card (not green/orange), AA, right-aligned (${JSON.stringify(calm && calm.tgt && { title: calm.tgt.title, minRatio: calm.tgt.minRatio })})`);
  ok(calm && /יעד WHO ליממה 15\)/.test(calm.tgt.sub) && /תקן ליממה 37\.5\)/.test(calm.env.sub) && calm.tgt.subLtr.length >= 2 && /^\d\d\.\d\d, \d\d:\d\d$/.test(calm.tgt.subLtr[calm.tgt.subLtr.length - 1]), `dark: 24 h mean vs mode (WHO 15 / legal 37.5) + LTR "DD.MM, HH:MM" peak`);
  ok(calm && calm.tgt.nb.includes("💨 באזור ב-24ש': קריית אתא") && calm.tgt.nbLtr.some(x => /^\d\d:\d\d–\d\d:\d\d$/.test(x)), `dark: neighbour smoke line with LTR range`);
  ok(calm && calm.tailOk && calm.calls > 0, `dark: box 1 reads FIRE_LIVE (archive + live tail)`);
    await page.evaluate(() => switchTab('matrix')); await page.waitForTimeout(300);
  const RANGE = /^\d\d:\d\d–\d\d:\d\d$/;
  for (const k of ['good', 'o3']) { const x = air[k];
    ok(x.neutral && x.icons.every(i => !i) && !x.sumShown && !/עשן מהמזרח|פיזור איטי/.test(x.text) && !x.cardSlow && x.compass && x.minPx >= 12,
      `${k}: neutral grey strip, no icons/summary/slow-dispersion notes, 🧭 kept (${JSON.stringify(x)})`); }
  ok(air.o3.text.includes('רוח חלשה') && air.o3.text.includes('רוח מתונה') && air.o3.text.includes('רוח ערה') && air.o3.ranges.join() === '08:00–12:00,12:00–16:00,16:00–20:00', `O3-only: neutral strength words + ranges (${air.o3.ranges})`);
  ok(air.red.sum === '✕ כרגע פיזור איטי • אין שעות עם פיזור טוב ב-12 השעות הקרובות' && air.red.sumCls.includes('text-rose-300') && !air.red.sumCls.includes('emerald') && air.red.icons.every(x => x === '✕') && air.red.text.includes('פיזור איטי · רוח ממזרח') && air.red.cardSlow, `PM alert, weak east -> ✕ "פיזור איטי · רוח ממזרח" + summary + card note (${JSON.stringify(air.red)})`);
  ok(air.west.icons.every(x => x === '✕') && air.west.text.includes('פיזור איטי מאוד'), `PM10 alert, weak south (not east) -> ✕ "פיזור איטי מאוד" (${air.west.text})`);
  ok([air.red, air.west, air.mix, air.green].every(x => !/עשן מהמזרח/.test(x.text)), 'strip never says "עשן מהמזרח"');
  // v3.5.27: first (current) hour is red -> no green summary even though a good hour follows
  ok(air.mix.sum.startsWith('✕ כרגע פיזור איטי • פיזור טוב צפוי ב-') && air.mix.sumLtr === 1 && air.mix.sumCls.includes('text-rose-300') && !air.mix.sumCls.includes('emerald') && air.mix.icons.includes('✓') && air.mix.icons.includes('✕'), `current red + later good -> red summary leads with status (${air.mix.sum})`);
  ok(air.amber.sum.startsWith('⚠ כרגע פיזור איטי • פיזור טוב צפוי ב-') && air.amber.sumLtr === 1 && air.amber.sumCls.includes('text-amber-300') && !air.amber.sumCls.includes('emerald'), `current amber + later good -> amber summary, never green (${air.amber.sum})`);
  ok(air.green.sumCls.includes('text-emerald-300'), 'first slot good -> green summary allowed');
  ok(Object.values(air).every(x => x.ranges.length && x.ranges.every(r => RANGE.test(r))) && air.mix.ranges.includes('13:00–14:00'), `every tile is an HH:MM–HH:MM range, single hours too (${air.mix.ranges})`);
  ok(air.green.sum === '✓ רוח טובה לפיזור צפויה ב-08:00–20:00' && air.green.icons.every(x => x === '✓'), `all-green summary (${air.green.sum})`);
  ok(Object.values(air).every(x => x.iconPx >= 12 && x.minPx >= 12), 'strip text + icons >= 12px');

  // v3.5.17: field-delay note under "עודכן HH:MM • station" (contrast is covered by the AA audit of #decisionCard)
  const dn = await page.evaluate(() => { const n = document.querySelector('#decisionCard .delay-note'); if (!n) return null;
    const r = n.getBoundingClientRect(), b = n.querySelector('bdi[dir="ltr"]');
    const sibs = [...n.parentElement.children].filter(x => x !== n && x.getBoundingClientRect().height > 0).map(x => x.getBoundingClientRect());
    return { text: n.textContent.replace(/\s+/g, ' ').trim(), px: parseFloat(getComputedStyle(n).fontSize), ltr: b && b.textContent,
      inside: r.left >= -0.5 && r.right <= window.innerWidth + 0.5, overlap: sibs.some(q => r.top < q.bottom - 0.5 && r.bottom > q.top + 0.5 && r.left < q.right && r.right > q.left) }; });
  ok(dn && dn.text === "⏱️ עדכון בדיליי טבעי של כ-20–60 דק' מהשטח" && dn.ltr === '20–60' && dn.px >= 12 && dn.inside && !dn.overlap, `dark: hero delay note 12px+, LTR range, no overlap at 390px (${JSON.stringify(dn)})`);

  // v3.5.16: wind badge renders "141° · 0.2 מ/ש" with real spaces (flex must not swallow them)
  const wtag = await page.evaluate(() => { const t = document.querySelector('#decisionCard .wind-tag-text'); return t ? t.innerText.replace(/\s+/g, ' ').trim() : null; });
  ok(!wtag || (/\d+° · \d+(\.\d)? מ\/ש/.test(wtag) || /\d+°( · |$)/.test(wtag)) && !/°·|·\d/.test(wtag), `wind badge spacing (${wtag})`);

  // one "last hour": card / buttons / MOEP summary read rolling.hourly, same as the detector
  const roll = await page.evaluate(() => { const bad = []; let n = 0;
    STATIONS_DATA.forEach(st => { const h = st.live && st.live.rolling && st.live.rolling.hourly; if (!h) return;
      Object.keys(st.metrics || {}).forEach(k => { if (k === 'O3' || h[k] == null || !Number.isFinite(Number(h[k]))) return; n++; if (Number(st.metrics[k].hourly) !== Number(h[k])) bad.push(`${st.id}/${k} ${st.metrics[k].hourly}≠${h[k]}`); }); });
    return { n, bad }; });
  ok(roll.n > 0 && !roll.bad.length, `metrics.hourly follows rolling.hourly (${roll.n} values) → ${roll.bad.slice(0, 4).join(' | ')}`);
  // a cached wind forecast must not re-render the card (transient state survives)
  const late = await page.evaluate(async () => {
    const card = document.getElementById('decisionCard'), marker = card.firstElementChild; marker.dataset.uiMark = '1';
    const before = window.__windFcRenders || 0;
    await fetchWindForecast(); await fetchWindForecast(); await new Promise(r => setTimeout(r, 300));
    return { kept: card.firstElementChild === marker && marker.dataset.uiMark === '1', renders: (window.__windFcRenders || 0) - before };
  });
  ok(late.kept && late.renders === 0, `cached forecast keeps the card as is (${JSON.stringify(late)})`);

  // default view: banned strings
  const d = await page.evaluate(audit, { banned: ['NaN', 'undefined', 'HBUA', 'py-air-sviva-api', 'סף חשד'] });
  ok(!d.banned.length, 'default view free of banned text: ' + d.banned.join(', '));

  fs.mkdirSync(SHOTS, { recursive: true });
  for (const mode of ['env', 'target']) {
    await page.click(mode === 'env' ? '#btnBenchEnv' : '#btnBenchTarget');
    for (const tab of ['matrix', 'trends', 'guide']) {
      const navBtn = page.locator(`nav[aria-label="ניווט מובייל"] [data-tab="${tab}"]`);
      if (await navBtn.count()) await navBtn.first().click(); else await page.evaluate(t => switchTab(t), tab);
      await page.waitForTimeout(600);
      const where = `${mode}/${tab}`;
      const r = await page.evaluate(audit, { banned: [] });
      ok(!r.overflow, `${where}: no horizontal overflow ${r.overflow || ''}`);
      ok(!r.clipped.length, `${where}: no clipped controls → ${r.clipped.slice(0, 6).join(' | ')}`);
      ok(!r.overlap.length, `${where}: no overlapping controls → ${r.overlap.slice(0, 6).join(' | ')}`);
      ok(!r.rtl.length, `${where}: units/formulas LTR-isolated → ${r.rtl.slice(0, 8).join(' | ')}`);
      ok(!r.nested.length, `${where}: no nested parentheses → ${r.nested.slice(0, 4).join(' | ')}`);
      ok(!r.small.length, `${where}: touch targets >= 40px → ${r.small.slice(0, 8).join(' | ')}`);
      ok(!r.contrast.length, `${where}: text contrast >= AA → ${r.contrast.slice(0, 8).join(' | ')}`);
      { const c = await page.evaluate(() => { const a = document.getElementById('contactLink'), r = a && a.getBoundingClientRect(), cap = document.querySelector('#decisionCard .smell-caption'), smell = [...document.querySelectorAll('#decisionCard a')].find(x => x.textContent.includes('יומן ריח קהילתי'));
        return { ok: !!a && r.height >= 40 && r.width > 0 && getComputedStyle(a).display !== 'none' && a.target === '_blank' && /noopener/.test(a.rel) && /noreferrer/.test(a.rel) && a.href === 'https://forms.gle/xFaUqyk5zSPzRLgy9',
          cap: !!cap && !!smell && cap.getBoundingClientRect().bottom <= smell.getBoundingClientRect().top + 1 && cap.textContent.includes('לא עובר לרשויות'), h: r && Math.round(r.height) }; });
        ok(c.ok, `${where}: footer "צור קשר" link visible, >= 40px, new tab, noopener (${c.h}px)`);
        ok(c.cap, `${where}: smell-log caption sits above the community log button`); }
      const f = await page.evaluate(fontAudit);
      ok(!f.small.length, `${where}: text >= 12px → ${f.small.slice(0, 8).join(' | ')}`);
      ok(!f.big.length, `${where}: cards/buttons/accordion labels >= 13px → ${f.big.slice(0, 8).join(' | ')}`);
      ok(!f.mismatch.length, `${where}: consistent font sizes → ${f.mismatch.join(' | ')}`);
      if (r.overflow || r.clipped.length || r.overlap.length || r.rtl.length) await page.screenshot({ path: path.join(SHOTS, `${mode}-${tab}.png`), fullPage: true });
    }
  }
  // ---- light theme pass: phone in light mode -> "auto" resolves to the daylight palette ----
  const lctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', colorScheme: 'light' });
  const lp = await lctx.newPage();
  lp.on('console', m => { if (m.type() === 'error') errors.push('light console: ' + m.text()); });
  lp.on('pageerror', e => errors.push('light pageerror: ' + e.message));
  await lp.goto(base, { waitUntil: 'networkidle' });
  await lp.waitForFunction(() => document.querySelectorAll('.station-pill').length > 0, null, { timeout: 30000 });
  const lum = await lp.evaluate(() => {
    const m = getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number);
    return { theme: document.documentElement.dataset.theme, pref: document.documentElement.dataset.themePref, bg: (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255 };
  });
  ok(lum.pref === 'auto' && lum.theme === 'light', `auto follows the phone (light) → ${lum.pref}/${lum.theme}`);
  ok(lum.bg > 0.85, `light background (luminance ${lum.bg.toFixed(2)})`);
  for (const tab of ['matrix', 'trends', 'guide']) {
    const navBtn = lp.locator(`nav[aria-label="ניווט מובייל"] [data-tab="${tab}"]`);
    if (await navBtn.count()) await navBtn.first().click(); else await lp.evaluate(t => switchTab(t), tab);
    await lp.waitForTimeout(600);
    if (tab === 'matrix') {
      for (const mode of ['neutral', 'alert']) {
        await lp.evaluate(m => { const st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId);
          WIND_FC_BY_STATION[st.id] = Array.from({ length: 12 }, (_, i) => ({ time: String((8 + i) % 24).padStart(2, '0') + ':00', date: '29/11', ws: i % 3 ? 1 : 6, wd: i % 3 ? 100 : 270, gust: 0 }));
          const orig = AQGuidance.__orig || (AQGuidance.__orig = AQGuidance.computeGuidance);
          AQGuidance.computeGuidance = (s, c) => Object.assign(orig(s, c), m === 'alert' ? { noData: false, lvl: 1, worst: { key: 'PM25' }, smoke: null } : { noData: false, lvl: 0, smoke: null });
          renderAiringStrip(); }, mode);
        const sr = await lp.evaluate(audit, { banned: [] });
        const stripBad = sr.contrast.filter(x => /רוח|פיזור|\d\d:\d\d/.test(x));
        ok(!stripBad.length, `light/strip ${mode}: contrast >= AA → ${stripBad.slice(0, 6).join(' | ')}`);
      }
      await lp.evaluate(() => { AQGuidance.computeGuidance = AQGuidance.__orig; renderAiringStrip(); });
    }
    if (tab === 'matrix') { const ldn = await lp.evaluate(() => { const n = document.querySelector('#decisionCard .delay-note'); if (!n) return null;
    const r = n.getBoundingClientRect(), b = n.querySelector('bdi[dir="ltr"]');
    const sibs = [...n.parentElement.children].filter(x => x !== n && x.getBoundingClientRect().height > 0).map(x => x.getBoundingClientRect());
    return { text: n.textContent.replace(/\s+/g, ' ').trim(), px: parseFloat(getComputedStyle(n).fontSize), ltr: b && b.textContent,
      inside: r.left >= -0.5 && r.right <= window.innerWidth + 0.5, overlap: sibs.some(q => r.top < q.bottom - 0.5 && r.bottom > q.top + 0.5 && r.left < q.right && r.right > q.left) }; });
  ok(ldn && ldn.text === "⏱️ עדכון בדיליי טבעי של כ-20–60 דק' מהשטח" && ldn.ltr === '20–60' && ldn.px >= 12 && ldn.inside && !ldn.overlap, `light: hero delay note 12px+, LTR range, no overlap at 390px (${JSON.stringify(ldn)})`);
    }
    if (tab === 'trends') { const lcalm = await lp.evaluate(calmProbe);
      ok(lcalm && lcalm.tgt && lcalm.tgt.title === 'לא זוהו אירועי עשן בתחנה ב-24 השעות האחרונות' && lcalm.tgt.cls.includes('calm24') && !/orange|rose|emerald/.test(lcalm.tgt.cls) && lcalm.tgt.align.match(/right|start/) && lcalm.tgt.minRatio >= 4.5 && lcalm.tgt.px >= 12, `light: calm neutral card (not green/orange), AA, right-aligned (${JSON.stringify(lcalm && lcalm.tgt && { title: lcalm.tgt.title, minRatio: lcalm.tgt.minRatio })})`);
      ok(lcalm && /יעד WHO ליממה 15\)/.test(lcalm.tgt.sub) && /תקן ליממה 37\.5\)/.test(lcalm.env.sub) && lcalm.tgt.subLtr.length >= 2 && /^\d\d\.\d\d, \d\d:\d\d$/.test(lcalm.tgt.subLtr[lcalm.tgt.subLtr.length - 1]), `light: 24 h mean vs mode (WHO 15 / legal 37.5) + LTR "DD.MM, HH:MM" peak`);
      ok(lcalm && lcalm.tgt.nb.includes("💨 באזור ב-24ש': קריית אתא") && lcalm.tgt.nbLtr.some(x => /^\d\d:\d\d–\d\d:\d\d$/.test(x)), `light: neighbour smoke line with LTR range`);
      ok(lcalm && lcalm.tailOk && lcalm.calls > 0, `light: box 1 reads FIRE_LIVE (archive + live tail)`);
    }
    const r = await lp.evaluate(audit, { banned: [] });
    ok(!r.overflow, `light/${tab}: no horizontal overflow ${r.overflow || ''}`);
    ok(!r.clipped.length, `light/${tab}: no clipped controls → ${r.clipped.slice(0, 6).join(' | ')}`);
    ok(!r.overlap.length, `light/${tab}: no overlapping controls → ${r.overlap.slice(0, 6).join(' | ')}`);
    ok(!r.rtl.length, `light/${tab}: units/formulas LTR-isolated → ${r.rtl.slice(0, 8).join(' | ')}`);
    ok(!r.nested.length, `${'light/' + tab}: no nested parentheses → ${r.nested.slice(0, 4).join(' | ')}`);
    ok(!r.small.length, `${'light/' + tab}: touch targets >= 40px → ${r.small.slice(0, 8).join(' | ')}`);
    ok(!r.contrast.length, `${'light/' + tab}: text contrast >= AA → ${r.contrast.slice(0, 8).join(' | ')}`);
    { const c = await lp.evaluate(() => { const a = document.getElementById('contactLink'), r = a && a.getBoundingClientRect(), cap = document.querySelector('#decisionCard .smell-caption'), smell = [...document.querySelectorAll('#decisionCard a')].find(x => x.textContent.includes('יומן ריח קהילתי'));
        return { ok: !!a && r.height >= 40 && r.width > 0 && getComputedStyle(a).display !== 'none' && a.target === '_blank' && /noopener/.test(a.rel) && /noreferrer/.test(a.rel) && a.href === 'https://forms.gle/xFaUqyk5zSPzRLgy9',
          cap: !!cap && !!smell && cap.getBoundingClientRect().bottom <= smell.getBoundingClientRect().top + 1 && cap.textContent.includes('לא עובר לרשויות'), h: r && Math.round(r.height) }; });
      ok(c.ok, `${'light/' + tab}: footer "צור קשר" link visible, >= 40px, new tab, noopener (${c.h}px)`);
      ok(c.cap, `${'light/' + tab}: smell-log caption sits above the community log button`); }
    if (r.overflow || r.clipped.length || r.overlap.length) await lp.screenshot({ path: path.join(SHOTS, `light-${tab}.png`), fullPage: true });
  }
  // ⚙️ closes on an outside tap; unit buttons fill the row like the theme buttons
  await lp.click('details[data-gear] > summary');
  const fill = await lp.evaluate(() => { const row = document.getElementById('btnUnitUg').parentElement, a = document.getElementById('btnUnitUg').getBoundingClientRect(), b = document.getElementById('btnUnitPpb').getBoundingClientRect(); return (a.width + b.width) / (row.clientWidth - 4); });
  ok(fill > 0.95, `unit buttons fill their row (${fill.toFixed(2)})`);
  await lp.mouse.click(200, 600);
  ok(await lp.evaluate(() => !document.querySelector('details[data-gear]').open), '⚙️ closes on a tap outside');
  // manual choice wins over the phone and survives a reload
  await lp.click('details[data-gear] > summary');
  await lp.click('[data-theme-choice="dark"]');
  await lp.reload({ waitUntil: 'networkidle' });
  ok(await lp.evaluate(() => document.documentElement.dataset.theme === 'dark' && localStorage.getItem('krayot.theme') === 'dark'), 'manual "לילה" persists over a light phone');
  await lp.click('details[data-gear] > summary');
  await lp.click('[data-theme-choice="auto"]');
  ok(await lp.evaluate(() => document.documentElement.dataset.theme === 'light'), 'back to auto -> light again');
  await lctx.close();

  // ?dev=1 JSON import: imported text is shown as text, never parsed as HTML
  { const dctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
    const dp = await dctx.newPage();
    await dp.goto(base + '?dev=1', { waitUntil: 'networkidle' });
    await dp.waitForFunction(() => document.querySelectorAll('.station-pill').length > 0, null, { timeout: 30000 });
    const x = await dp.evaluate(async () => {
      const bad = '<img src=x onerror="window.__xss=1">';
      document.getElementById('jsonImportTextarea').value = JSON.stringify({ name: bad, shortName: bad, code: bad, location: bad, sensors: { 'PM2.5_ugm3': 12 } });
      document.getElementById('btnParseJson').click();
      await new Promise(r => setTimeout(r, 800));
      const st = STATIONS_DATA.find(o => o.id === APP_STATE.selectedStationId);
      return { xss: !!window.__xss, img: !!document.querySelector('img[src="x"]'), escaped: /&lt;img/.test(st.shortName), status: document.getElementById('jsonImportStatus').textContent };
    });
    ok(!x.xss && !x.img && x.escaped, `dev JSON import escapes imported text (${JSON.stringify(x)})`);
    await dctx.close(); }

  ok(!errors.length, 'zero console/page errors → ' + errors.slice(0, 5).join(' | '));
  await browser.close(); server.close();
  console.log(`ui: ${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
