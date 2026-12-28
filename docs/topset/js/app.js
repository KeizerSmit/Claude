// Topset — je krachtlog als losse app: schema's, trainingen afvinken, rusttimer, deload,
// notities plakken, PR's, voortgang, krachtindex en spierherstel. Alles lokaal op je telefoon.
import * as store from './store.js';
import { e1rm, parseNotes, allExercises, exerciseHistory, mergeDocs, newSession, exKey, matchExercise, LIBRARY, GROUPS, templateBaselines, activeTemplates, findTemplate, currentSet, setText, computeLoads } from './strength.js';
import { recommendTraining, progressionTip, splitOf } from './coach.js';
import { muscleFatigue, bodyMap, fatigueColor, fatigueLabel } from './bodymap.js';
import { line, spark, resetCharts } from './charts.js';
import { openSheet, closeSheet, isSheetOpen, enableCollapsingTitle, haptic, enableEdgeBack, enableLongPress } from './interact.js';
import { I, AI } from './icons.js';
import { today, addDays, fmtDateLong, fmtDateShort, fmtTime, fmtDur, num, esc, clamp, mean, uid, ymd, pad, parseYmd, weekdayShort, daysBetween, median } from './util.js';

const APP_VERSION = 't1';
const DEFAULTS = { defaultSets: 2, bodyweight: 80, theme: 'auto', style: 'hit', restTimer: true, restSec: 150, goals: { upper: 2, lower: 1 } };

const S = {
  settings: { ...DEFAULTS },
  strength: { sessions: [], templates: [], exerciseMap: {}, updatedAt: 0 },
  loads: {},
  editDraft: null,
  tplDraft: null,
  importDraft: null,
  draftRestored: false,
  lastBackup: null,
};
const app = document.getElementById('app');

async function loadAll() {
  await store.init();
  S.settings = { ...DEFAULTS, ...((await store.kv.get('settings')) || {}) };
  S.settings.goals = { ...DEFAULTS.goals, ...(S.settings.goals || {}) };
  S.strength = { sessions: [], templates: [], exerciseMap: {}, ...((await store.kv.get('strength')) || {}) };
  S.lastBackup = (await store.kv.get('lastBackup')) || null;
  applyTheme();
  recompute();
}

function recompute() {
  S.loads = computeLoads(S.strength.sessions.filter((s) => !s.deleted), SS());
}

async function saveSettings(patch) {
  S.settings = { ...S.settings, ...patch };
  await store.kv.set('settings', S.settings);
  applyTheme();
  recompute();
}

async function saveStrength(mutator) {
  mutator(S.strength);
  S.strength.updatedAt = Date.now();
  await store.kv.set('strength', S.strength);
  recompute();
}

function applyTheme() {
  const t = S.settings.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

function largeTitle(title, eyebrow = '', right = '') {
  return `<div class="large-title"><div>${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}<h1>${esc(title)}</h1></div><div style="display:flex;gap:8px;align-items:center">${right}</div></div>`;
}

function hasData() { return S.strength.sessions.some((s) => !s.deleted) || activeTemplates(S.strength).length > 0; }
function isStandalone() { return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches; }
function isIos() { return /iPhone|iPad|iPod/.test(navigator.userAgent); }
// ---------------------------------------------------------------- spierherstel, coach, weekdoel

function currentFatigue() {
  return muscleFatigue(S.strength.sessions.filter((s) => !s.deleted), S.loads).fatigue;
}

function muscleCard() {
  const fatigue = currentFatigue();
  const tired = Object.entries(fatigue).filter(([, f]) => f >= 0.4).sort((a, b) => b[1] - a[1]).map(([g]) => GROUPS[g]);
  const fresh = Object.entries(fatigue).filter(([, f]) => f < 0.12).map(([g]) => GROUPS[g]);
  return `<div class="card">
    <div class="card-head"><span class="t">Spierherstel</span><span class="small muted">tik op een spier</span></div>
    ${bodyMap(fatigue)}
    <div class="legend center-legend"><span><i style="background:var(--mus-fresh)"></i>Fris</span><span><i style="background:var(--mus-low)"></i>Bijna</span><span><i style="background:var(--mus-mid)"></i>Herstellend</span><span><i style="background:var(--mus-high)"></i>Vermoeid</span></div>
    <p class="small muted" style="margin:8px 0 0">${tired.length ? `Nog vermoeid: <b style="color:var(--text)">${esc(tired.slice(0, 4).join(', '))}</b>. ` : 'Alles is (bijna) hersteld. '}${fresh.length ? `Fris: ${esc(fresh.slice(0, 5).join(', '))}.` : ''}</p>
  </div>`;
}

/** Upper/Lower deze week (ma–zo), op naam of op de spieren die het zwaarst geraakt zijn. */
function weekSplit(start = weekStartOf(today())) {
  const end = addDays(start, 6);
  const out = { upper: 0, lower: 0, other: 0 };
  for (const s of S.strength.sessions) {
    if (s.deleted || !s.date || s.date < start || s.date > end) continue;
    out[splitOf(s.name, S.loads[s.id]?.groups) || 'other']++;
  }
  return out;
}

function weekStreak() {
  const g = S.settings.goals;
  const met = (st) => { const w = weekSplit(st); return w.upper >= g.upper && w.lower >= g.lower; };
  const cur = weekStartOf(today());
  let n = met(cur) ? 1 : 0;
  for (let w = 1; w < 104; w++) { if (met(addDays(cur, -7 * w))) n++; else break; }
  return n;
}

function todayRecommendation() {
  const w = weekSplit(), g = S.settings.goals;
  const doneToday = S.strength.sessions.some((s) => !s.deleted && s.date === today());
  return recommendTraining({ templates: activeTemplates(S.strength), sessions: S.strength.sessions, fatigue: currentFatigue(), recovery: null, today: today(), settings: SS(), doneToday, flag: null, weekNeed: { upper: g.upper - w.upper, lower: g.lower - w.lower } });
}

function coachCard() {
  const rec = todayRecommendation();
  if (!rec) return '';
  const icon = rec.kind === 'template' ? I.dumbbell : rec.kind === 'done' ? I.check : I.bed;
  const color = rec.kind === 'template' ? 'var(--muscle)' : rec.kind === 'done' ? 'var(--green)' : 'var(--sleep)';
  const w = weekSplit(), g = S.settings.goals;
  const streak = weekStreak();
  return `<div class="card coach">
    <div class="coach-k">Vandaag</div>
    <div class="coach-main"><div class="badge" style="background:${color}">${icon}</div><div class="grow"><div class="coach-t">${esc(rec.title)}</div><div class="small muted">${esc(rec.reason)}</div></div>
      ${rec.kind === 'template' ? `<button class="btn small" data-act="start-template" data-id="${rec.template.id}">Start</button>` : ''}</div>
    <div class="coach-row">
      <button class="coach-chip" data-act="goals"><span>Deze week</span><b>Upper ${w.upper}/${g.upper} · Lower ${w.lower}/${g.lower}</b></button>
      ${streak >= 2 ? `<div class="coach-chip"><span>Op rij</span><b>${streak} weken</b></div>` : ''}
    </div>
  </div>`;
}

function goalsSheet() {
  const g = S.settings.goals;
  const inp = (k, v) => `<input type="number" inputmode="numeric" step="1" min="0" max="7" data-set="goal.${k}" value="${v}"><span class="muted">&nbsp;×</span>`;
  return `<div class="sh-head"><div class="eyebrow">Per week</div><h2>Weekschema</h2></div>
  <div class="list mt">
    <div class="row"><div class="grow"><div class="title">Upper</div><div class="sub">bovenlichaam-trainingen per week</div></div>${inp('upper', g.upper)}</div>
    <div class="row"><div class="grow"><div class="title">Lower</div><div class="sub">benen-trainingen per week</div></div>${inp('lower', g.lower)}</div>
  </div>
  <p class="small muted">De tip van vandaag geeft voorrang aan wat je deze week nog nodig hebt, en kijkt naar welke spieren al weer fris zijn.</p>`;
}

function sessionRow(s) {
  const r = S.loads[s.id];
  const prs = (r?.exercises || []).filter((e) => e.isPR).length;
  return `<button class="row tap" data-go="#/session/${s.id}"><div class="badge" style="background:var(--muscle)">${I.dumbbell}</div><div class="grow"><div class="title">${esc(s.name || 'Training')}${s.deload ? ' <span class="pill">deload</span>' : ''}${prs ? ` <span class="pill pr">${prs} PR</span>` : ''}</div><div class="sub">${s.date ? `${weekdayShort(s.date)} ${fmtDateShort(s.date)}` : 'geen datum'} · ${(s.exercises || []).length} oefeningen${s.duration ? ` · ${fmtDur(s.duration)}` : ''}</div></div><span class="chev">${I.chev}</span></button>`;
}

// ---------------------------------------------------------------- schermen

function viewWelcome() {
  const needInstall = isIos() && !isStandalone();
  return `<div class="welcome fade-in">
    <div class="wl-logo">${I.dumbbell}</div>
    <h1>Topset</h1>
    <p class="muted">Je krachtlog: schema's, topsets, PR's en voortgang. Alles blijft op je telefoon.</p>
    ${needInstall ? `<div class="card" style="text-align:left"><b>Zet Topset eerst op je beginscherm</b><p class="small muted" style="margin:6px 0 0">Tik onderin Safari op <b>Deel</b> → <b>Zet op beginscherm</b>, en open Topset daarna vanaf je beginscherm. Pas dan overzetten: een beginscherm-app heeft zijn eigen opslag.</p></div>` : ''}
    <div class="card" style="text-align:left">
      <b>Overzetten uit Pulse</b>
      <ol class="small" style="padding-left:20px;margin:8px 0 0;line-height:1.6">
        <li>Open <b>Pulse</b> → <b>Profiel</b> → <b>Kopieer krachtlog voor Topset</b>.</li>
        <li>Kom terug naar Topset en tik hieronder op <b>Plak uit Pulse</b>.</li>
      </ol>
    </div>
    <button class="btn" data-act="paste-pulse">${I.download} Plak uit Pulse</button>
    <label class="btn secondary mt" style="display:flex">${I.doc} Back-upbestand kiezen<input type="file" accept="application/json,.json" data-act="import-backup" style="display:none"></label>
    <button class="btn secondary mt" data-go="#/import">Begin met een notitie</button>
  </div>`;
}

function viewTraining() {
  const sessions = S.strength.sessions.filter((s) => !s.deleted).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt || 0) - (a.createdAt || 0)));
  const tpls = activeTemplates(S.strength);
  const rec = todayRecommendation();
  const recId = rec?.kind === 'template' ? rec.template.id : null;
  const byMonth = {};
  for (const s of sessions.slice(0, showAllSessions ? 10000 : 0)) (byMonth[s.date ? s.date.slice(0, 7) : 'zonder datum'] ||= []).push(s);
  const monthName = (k) => (k === 'zonder datum' ? 'Zonder datum' : new Date(k + '-01T12:00').toLocaleDateString('nl-NL', { month: 'long', year: 'numeric' }));
  const backupOld = hasData() && (!S.lastBackup || Date.now() - S.lastBackup > 30 * 86400000);
  return `${largeTitle('Training', fmtDateLong(today()))}
  <div class="fade-in">
  ${backupOld ? `<button class="card stale-card" data-go="#/settings"><div class="badge" style="background:var(--yellow);color:#000">${I.download}</div><div class="grow"><div class="title">Maak een back-up</div><div class="sub">${S.lastBackup ? `Laatste back-up ${fmtDateShort(ymd(new Date(S.lastBackup)))}` : 'Nog geen back-up gemaakt'}. Je data staat alleen op deze telefoon.</div></div><span class="chev">${I.chev}</span></button>` : ''}
  ${coachCard()}
  <div class="section-title">Schema's <button data-go="#/template-edit/new">+ Nieuw</button></div>
  ${tpls.length ? `<div class="list">${tpls.map((t) => {
    const last = templateLastDate(t);
    return `<div class="row tap" data-go="#/template/${t.id}"><div class="badge" style="background:var(--muscle)">${I.dumbbell}</div><div class="grow"><div class="title">${esc(t.name)}${recId === t.id ? ' <span class="pill tip-pill">tip vandaag</span>' : ''}</div><div class="sub">${t.exercises.length} oefeningen · ${last ? `laatst ${weekdayShort(last)} ${fmtDateShort(last)}` : 'nog niet gelogd'}</div></div><button class="btn small" data-act="start-template" data-id="${t.id}">Start</button></div>`;
  }).join('')}</div>`
    : `<div class="card"><div class="small muted">Plak je notitie met je schema's (bijv. <b>Upper 6</b>, <b>Upper 7</b>, <b>Lower</b>) en je topsets.</div><button class="btn mt" data-go="#/import">${I.doc} Notitie plakken</button></div>`}
  <div class="btn-row mt"><button class="btn secondary" data-go="#/log/new">${I.plus} Losse training</button><button class="btn secondary" data-go="#/import">${I.doc} Notities</button></div>
  ${sessions.length ? `<div class="section-title">Recent</div><div class="list">${sessions.slice(0, 6).map(sessionRow).join('')}</div>` : ''}
  ${sessions.length > 6 && !showAllSessions ? `<button class="btn secondary mt" data-act="all-sessions">Alle ${sessions.length} trainingen</button>` : ''}
  ${showAllSessions ? `<div class="section-title">Alle trainingen</div>` + Object.entries(byMonth).map(([k, list]) => `<div class="list-header">${esc(monthName(k))}</div><div class="list">${list.map(sessionRow).join('')}</div>`).join('') : ''}
  </div>`;
}

function viewProgress() {
  const exs = allExercises(S.strength.sessions, { exerciseMap: S.strength.exerciseMap }).slice(0, 8);
  const wk = { count: 0, load: 0, sets: 0 };
  for (const s of S.strength.sessions) {
    if (s.deleted || !s.date || s.date < addDays(today(), -6)) continue;
    const r = S.loads[s.id]; if (!r) continue;
    wk.count++; wk.load += r.load; wk.sets += Object.values(r.fracSets || {}).reduce((a, b) => a + b, 0);
  }
  return `${largeTitle('Voortgang')}
  <div class="fade-in">
  <div class="stats three">
    ${stat('7 dagen', wk.count, wk.count === 1 ? 'training' : 'trainingen')}
    ${stat('Spierbelasting', num(wk.load, 0))}
    ${stat((S.settings.style || 'hit') === 'hit' ? 'Sets tot falen' : 'Zware sets', num(wk.sets, 0), '', 'geschat')}
  </div>
  ${strengthIndexCard()}
  ${volumeCard()}
  ${muscleCard()}
  ${exs.length ? `<div class="section-title">Oefeningen <a href="#/exercises">Alle</a></div><div class="list">${exs.map((e) => {
    const h = exerciseHistory(S.strength.sessions, e.key, SS());
    const last = h[h.length - 1];
    return `<button class="row tap" data-go="#/exercise/${encodeURIComponent(e.key)}"><div class="grow"><div class="title">${esc(e.name)}</div><div class="sub">${esc(e.lib.name)} · ${e.count}× · laatst ${esc(setText(last))}</div></div>${spark(h.slice(-12).map((x) => x.e1rm), { color: 'var(--muscle)' })}<span class="chev">${I.chev}</span></button>`;
  }).join('')}</div>` : ''}
  </div>`;
}

function viewRecords() {
  const exs = allExercises(S.strength.sessions, { exerciseMap: S.strength.exerciseMap });
  const hist = {};
  for (const ss of S.strength.sessions.filter((x) => !x.deleted && !x.deload && x.date).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : (x.createdAt || 0) - (y.createdAt || 0)))) {
    for (const ex of S.loads[ss.id]?.exercises || []) (hist[ex.key] ||= []).push({ ...ex, date: ss.date, sessionId: ss.id });
  }
  const rows = exs.map((e) => {
    const h = hist[e.key] || [];
    const best = h.reduce((a, x) => ((x.e1rm || 0) > (a?.e1rm || 0) ? x : a), null);
    const first = h.find((x) => x.e1rm);
    return { e, best, gain: best && first && first.e1rm ? (best.e1rm / first.e1rm - 1) * 100 : null };
  }).filter((r) => r.best);
  const allPRs = S.strength.sessions.filter((s) => !s.deleted && s.date).flatMap((s) => (S.loads[s.id]?.exercises || []).filter((e) => e.isPR).map((e) => ({ ...e, date: s.date }))).sort((a, b) => (a.date < b.date ? 1 : -1));
  const recentPRs = allPRs.filter((e) => e.date >= addDays(today(), -30));
  const count = S.strength.sessions.filter((s) => !s.deleted).length;
  return `${largeTitle('Records')}
  <div class="fade-in">
    <div class="stats three">
      ${stat('Trainingen', count)}
      ${stat('PR\'s 30 dagen', recentPRs.length)}
      ${stat('PR\'s totaal', allPRs.length)}
    </div>
    ${recentPRs.length ? `<div class="section-title">PR's laatste 30 dagen</div><div class="list">${recentPRs.slice(0, 12).map((e) => `<button class="row tap" data-go="#/exercise/${encodeURIComponent(e.key)}"><div class="badge" style="background:var(--muscle)">🏆</div><div class="grow"><div class="title">${esc(e.name)}</div><div class="sub">${fmtDateShort(e.date)} · e1RM ${num(e.e1rm, 1)} kg</div></div><div class="val"><b>${esc(setText({ ...e, sets: null }))}</b></div></button>`).join('')}</div>` : ''}
    <div class="section-title">Beste topset per oefening</div>
    ${rows.length ? `<div class="list">${rows.sort((a, b) => (b.best.e1rm || 0) - (a.best.e1rm || 0)).map((r) => `<button class="row tap wrap" data-go="#/exercise/${encodeURIComponent(r.e.key)}"><div class="grow"><div class="title">${esc(r.e.name)}</div><div class="sub">${esc(setText({ ...r.best, sets: null }))} · ${fmtDateShort(r.best.date)}${r.gain != null && r.gain > 0.5 ? ` · <span class="up">+${num(r.gain, 0)}% sinds start</span>` : ''}</div></div><div class="val"><b>${num(r.best.e1rm, 1)}</b> kg</div></button>`).join('')}</div>` : '<div class="card small muted">Nog geen records. Log een training om te beginnen.</div>'}
  </div>`;
}

function viewSession(id) {
  const s = S.strength.sessions.find((x) => x.id === id);
  if (!s) return `${navbar('Training', '#/training')}<div class="content card muted">Niet gevonden.</div>`;
  const r = S.loads[id] || { exercises: [], groups: {}, load: 0 };
  const groups = Object.entries(r.groups).sort((a, b) => b[1] - a[1]);
  const maxG = Math.max(1, ...groups.map((g) => g[1]));
  const pv = s.date ? prevSameSession(s) : null;
  const pl = pv ? S.loads[pv.id]?.load : null;
  return `${navbar(s.name || 'Training', '#/training', `<button class="nav-pill glass" data-go="#/log/${id}">Wijzig</button>`)}
  <div class="content fade-in">
  ${largeTitle(s.name || 'Training', `${s.date ? fmtDateLong(s.date) : 'Geen datum'}${s.deload ? ' · deload' : ''}`)}
  ${s.deload ? '<div class="card flat small muted" style="padding:10px 14px">Deload-training: telt mee voor je belasting, maar niet voor je topsets, PR\'s of voortgang.</div>' : ''}
  <div class="stats three">
    ${stat('Spierbelasting', num(r.load, 1), '', pl ? `${r.load >= pl ? '▲' : '▼'} ${num(Math.abs((r.load / pl - 1) * 100), 0)}% vs ${fmtDateShort(pv.date)}` : 'eerste keer')}
    ${stat('Tijd', s.start ? fmtTime(s.start) : '–', '', s.duration ? fmtDur(s.duration) : 'duur onbekend')}
    ${stat('Zwaarte', r.rpeUsed != null ? r.rpeUsed : '–', r.rpeUsed != null ? '/10' : '', r.rpeDefault ? 'standaard: tot falen' : s.rpe != null ? 'ingevuld' : 'niet ingevuld')}
  </div>
  <div class="section-title">Topsets</div>
  <div class="list">${r.exercises.map((e) => `<button class="row tap wrap" data-go="#/exercise/${encodeURIComponent(e.key)}"><div class="grow"><div class="title">${esc(e.name)} ${e.isPR ? '<span class="pill pr">PR</span>' : ''}</div><div class="sub">${esc(e.libName)}${e.e1rm ? ` · e1RM ${num(e.e1rm, 1)} kg` : ''}${e.note ? ` · ${esc(e.note)}` : ''}</div></div><div class="val"><b style="color:var(--text)">${esc(setText(e))}</b>${(() => { const p = prevExercise(e.key, s); if (!p) return '<small class="vs new">eerste keer</small>'; const d = (e.e1rm || 0) - (p.e1rm || 0); return `<small class="vs ${d > 0.05 ? 'up' : d < -0.05 ? 'down' : ''}">${d > 0.05 ? '▲' : d < -0.05 ? '▼' : '='} vorige: ${esc(setText({ ...p, sets: null }))}</small>`; })()}</div></button>`).join('')}</div>
  <div class="section-title">Spiergroepen</div>
  <div class="card">${groups.map(([g, v]) => `<div class="mg"><span>${GROUPS[g] || g}</span><div class="meter"><span style="width:${(v / maxG) * 100}%;background:var(--muscle)"></span></div><span class="n">${num(v, 1)}</span></div>`).join('')}</div>
  <button class="btn secondary" data-go="#/log/${id}">Bewerken</button>
  </div>`;
}

function workoutSummarySheet(id) {
  const s = S.strength.sessions.find((x) => x.id === id);
  const r = S.loads[id];
  if (!s || !r) return '<p>Training bewaard.</p>';
  const prs = r.exercises.filter((e) => e.isPR);
  let up = 0, same = 0, down = 0;
  for (const e of r.exercises) { const pv = prevExercise(e.key, s); if (!pv) continue; const d = (e.e1rm || 0) - (pv.e1rm || 0); if (d > 0.05) up++; else if (d < -0.05) down++; else same++; }
  const pv = prevSameSession(s);
  const pl = pv ? S.loads[pv.id]?.load : null;
  const top = Object.entries(r.groups).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => GROUPS[g]);
  const headline = s.deload ? 'Deload gedaan' : prs.length ? `${prs.length} ${prs.length === 1 ? 'record' : 'records'}!` : up > down ? 'Sterker dan vorige keer' : up === 0 && down === 0 ? 'Training bewaard' : down > up ? 'Zwaardere dag' : 'Stabiel';
  return `<div class="wo-sum">
    <div class="wo-badge">${prs.length ? '🏆' : I.check}</div>
    <div class="eyebrow center">${esc(s.name || 'Training')} · ${esc(fmtDateShort(s.date))}</div>
    <h2 class="center">${headline}</h2>
    <div class="stats three mt">
      ${s.deload ? stat('Oefeningen', r.exercises.length, '', 'licht gedaan') : stat('Beter', up, '', `${same} gelijk · ${down} lager`)}
      ${stat('Spierbelasting', num(r.load, 1), '', pl ? `${r.load >= pl ? '▲' : '▼'} ${num(Math.abs((r.load / pl - 1) * 100), 0)}% vs vorige` : 'eerste keer')}
      ${stat('Duur', s.duration ? fmtDur(s.duration) : '–')}
    </div>
    ${prs.length ? `<div class="list mt">${prs.map((e) => `<div class="row"><div class="badge" style="background:var(--yellow);color:#000">${I.flame}</div><div class="grow"><div class="title">${esc(e.name)}</div><div class="sub">e1RM ${num(e.e1rm, 1)} kg</div></div><div class="val"><b>${esc(setText({ ...e, sets: null }))}</b></div></div>`).join('')}</div>` : ''}
    <p class="small muted center mt">Vooral ${esc(top.join(', ').toLowerCase())} getraind. Eet binnen een paar uur ±0,4 g eiwit per kg en slaap vannacht genoeg — daar groei je van.</p>
    <button class="btn mt" data-act="close-sheet">Klaar</button>
  </div>`;
}

function viewSettings() {
  const st = S.settings;
  const row = (label, input, sub = '') => `<div class="row"><div class="grow">${label}${sub ? `<div class="sub">${sub}</div>` : ''}</div>${input}</div>`;
  const numIn = (k, v, ph = '', step = 1) => `<input type="number" inputmode="decimal" step="${step}" data-set="${k}" value="${v ?? ''}" placeholder="${ph}">`;
  const n = S.strength.sessions.filter((s) => !s.deleted).length;
  return `${largeTitle('Profiel')}
  <div class="fade-in">
  <div class="list-header">Kracht</div>
  <div class="list">
    ${row('Trainingsstijl', `<select data-set="style"><option value="hit" ${(st.style || 'hit') === 'hit' ? 'selected' : ''}>Laag volume, tot falen</option><option value="volume" ${st.style === 'volume' ? 'selected' : ''}>Meer volume</option></select>`, 'bepaalt de doelen bij volume per spiergroep')}
    ${row('Weekschema', `<button class="btn small" data-act="goals">Upper ${st.goals.upper}× · Lower ${st.goals.lower}×</button>`)}
    ${row('Zware sets per oefening', numIn('defaultSets', st.defaultSets, '2'), 'als je notitie geen sets noemt')}
    ${row('Lichaamsgewicht', numIn('bodyweight', st.bodyweight, '80', 0.5) + '<span class="muted">&nbsp;kg</span>', 'voor dips, pull-ups en andere BW-oefeningen')}
    ${row('Rusttimer', `<select data-set="restSec">${[[0, 'Uit'], [60, '1:00'], [90, '1:30'], [120, '2:00'], [150, '2:30'], [180, '3:00'], [240, '4:00']].map(([v, l]) => `<option value="${v}" ${(st.restTimer === false ? 0 : (st.restSec || 150)) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`, 'start bij afvinken, met een piepje')}
  </div>
  <div class="list-header">Weergave</div>
  <div class="list">${row('Thema', `<select data-set="theme"><option value="auto" ${st.theme === 'auto' ? 'selected' : ''}>Automatisch</option><option value="dark" ${st.theme === 'dark' ? 'selected' : ''}>Donker</option><option value="light" ${st.theme === 'light' ? 'selected' : ''}>Licht</option></select>`)}</div>
  <div class="list-header">Data · ${n} trainingen</div>
  <div class="list">
    <button class="row tap" data-act="export"><div class="badge" style="background:var(--green)">${I.download}</div><div class="grow"><div class="title">Back-up maken</div><div class="sub">${S.lastBackup ? `laatst ${fmtDateShort(ymd(new Date(S.lastBackup)))} · ` : ''}bewaar het bestand in Bestanden of iCloud</div></div><span class="chev">${I.chev}</span></button>
    <label class="row tap"><div class="badge" style="background:var(--accent)">${I.doc}</div><div class="grow"><div class="title">Back-up terugzetten</div><div class="sub">Topset- of Pulse-back-up; wordt samengevoegd</div></div><input type="file" accept="application/json,.json" data-act="import-backup" style="display:none"><span class="chev">${I.chev}</span></label>
    <button class="row tap" data-act="paste-pulse"><div class="badge" style="background:var(--muscle)">${I.download}</div><div class="grow"><div class="title">Plak uit Pulse</div><div class="sub">na "Kopieer krachtlog voor Topset" in Pulse</div></div><span class="chev">${I.chev}</span></button>
    <button class="row tap" data-act="copy-notes"><div class="grow">Kopieer schema's als notitie</div><span class="chev">${I.chev}</span></button>
  </div>
  <div class="list-footer">Je data staat alleen op deze telefoon. Maak af en toe een back-up, dan raak je niets kwijt als je van telefoon wisselt.</div>
  <p class="center tiny muted">Topset ${APP_VERSION}</p>
  </div>`;
}

function openSheetFor(spec) {
  const [kind, ...rest] = spec.split(':');
  if (kind === 'muscle') openSheet(muscleSheet(rest[0]));
  else if (kind === 'volume') openSheet(volumeAboutSheet());
}

/** Contextmenu bij lang drukken op een training, schema of oefening. */
function contextItems(el) {
  const go = el.dataset.go || '';
  const ic = (k) => `<span class="ctx-ic">${k}</span>`;
  if (go.startsWith('#/session/')) {
    const id = decodeURIComponent(go.slice(10));
    const s = S.strength.sessions.find((x) => x.id === id && !x.deleted);
    if (!s) return null;
    return [
      { label: 'Openen', icon: ic(I.chev), run: () => { location.hash = go; } },
      { label: 'Bewerken', icon: ic(I.edit), run: () => { location.hash = `#/log/${id}`; } },
      { label: 'Kopieer naar vandaag', icon: ic(I.copy), run: async () => {
        const now = Date.now();
        await saveStrength((doc) => doc.sessions.push({ id: uid(), date: today(), name: s.name, exercises: s.exercises.map((e) => ({ ...e })), createdAt: now, updatedAt: now }));
        toast(`${s.name || 'Training'} gekopieerd naar vandaag`); softRender(true);
      } },
      { label: 'Verwijderen', danger: true, icon: ic(I.trash), run: async () => {
        if (!confirm('Deze training verwijderen?')) return;
        await saveStrength((doc) => { const x = doc.sessions.find((y) => y.id === id); if (x) { x.deleted = true; x.updatedAt = Date.now(); x.exercises = []; } });
        toast('Training verwijderd'); if (location.hash === go) location.hash = '#/training'; else softRender(true);
      } },
    ];
  }
  if (go.startsWith('#/template/')) {
    const id = go.slice(11);
    const t = activeTemplates(S.strength).find((x) => x.id === id);
    if (!t) return null;
    return [
      { label: `Start ${t.name}`, icon: ic(I.dumbbell), run: () => actions['start-template']({ dataset: { id } }) },
      { label: 'Bekijken', icon: ic(I.chev), run: () => { location.hash = go; } },
      { label: 'Schema bewerken', icon: ic(I.edit), run: () => { location.hash = `#/template-edit/${id}`; } },
    ];
  }
  if (go.startsWith('#/exercise/')) return [{ label: 'Voortgang bekijken', icon: ic(I.chart), run: () => { location.hash = go; } }];
  return null;
}

function openPlusMenu() {
  const tpls = activeTemplates(S.strength);
  openSheet(`<div class="sh-head"><h2>Toevoegen</h2></div>
    <div class="list mt">
      ${tpls.map((t) => `<button class="row tap" data-act="start-template" data-id="${t.id}"><div class="badge" style="background:var(--muscle)">${I.dumbbell}</div><div class="grow"><div class="title">Start ${esc(t.name)}</div><div class="sub">${t.exercises.length} oefeningen</div></div><span class="chev">${I.chev}</span></button>`).join('')}
      <button class="row tap" data-go="#/log/new"><div class="badge" style="background:var(--card2);color:var(--text)">${I.plus}</div><div class="grow"><div class="title">Losse training</div><div class="sub">zonder schema</div></div><span class="chev">${I.chev}</span></button>
      <button class="row tap" data-go="#/import"><div class="badge" style="background:var(--strain)">${I.doc}</div><div class="grow"><div class="title">Notitie plakken</div><div class="sub">schema's of trainingen uit Notities</div></div><span class="chev">${I.chev}</span></button>
    </div>`);
}

// ---------------------------------------------------------------- router

function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, a, b] = h.split('/');
  return { name: name || 'training', a: a ? decodeURIComponent(a) : null, b: b || null };
}

const TABS = [['training', 'Training', I.dumbbell], ['progress', 'Voortgang', I.chart], ['records', 'Records', I.flame], ['settings', 'Profiel', I.gear]];

function updateTabbar(active, show) {
  if (!tabEl) {
    tabEl = document.createElement('nav');
    tabEl.className = 'tabbar';
    tabEl.innerHTML = `<div class="tb-pill glass"><span class="tb-drop"></span>${TABS.map(([k, l, ic]) => `<a href="#/${k}" data-tab="${k}">${ic}<span>${l}</span></a>`).join('')}</div><button class="tb-plus glass" data-act="plus" aria-label="Toevoegen">${AI.plus}</button>`;
    document.body.appendChild(tabEl);
  }
  tabEl.classList.toggle('hidden', !show);
  const i = Math.max(0, TABS.findIndex(([k]) => k === active));
  tabEl.style.setProperty('--ti', i);
  tabEl.querySelectorAll('a').forEach((a) => a.classList.toggle('on', a.dataset.tab === active));
}

const DEPTH = { training: 0, progress: 0, records: 0, settings: 0, welcome: 0, exercises: 1, session: 1, template: 1, import: 1, exercise: 2, log: 2, 'template-edit': 2 };

function render() {
  resetCharts();
  const r = parseRoute();
  if (!hasData() && !['import', 'log', 'template-edit', 'settings'].includes(r.name)) r.name = 'welcome';
  let html;
  let tab = null;
  switch (r.name) {
    case 'welcome': html = viewWelcome(); break;
    case 'progress': html = viewProgress(); tab = 'progress'; break;
    case 'records': html = viewRecords(); tab = 'records'; break;
    case 'settings': html = viewSettings(); tab = 'settings'; break;
    case 'exercises': html = viewExercises(); tab = 'progress'; break;
    case 'session': html = viewSession(r.a); tab = 'training'; break;
    case 'exercise': html = viewExercise(r.a); tab = 'progress'; break;
    case 'log': html = viewLog(r.a, r.b); tab = 'training'; break;
    case 'import': html = viewImport(); tab = 'training'; break;
    case 'template': html = viewTemplate(r.a); tab = 'training'; break;
    case 'template-edit': html = viewTemplateEdit(r.a || 'new'); tab = 'training'; break;
    default: html = viewTraining(); tab = 'training';
  }
  const showTabs = hasData() && !['welcome', 'log', 'template-edit'].includes(r.name);
  const key = location.hash;
  const same = key === lastRoute;
  html = html.replace(/ fade-in"/g, '"').replace(/class="fade-in"/g, 'class=""');
  const depth = DEPTH[r.name] ?? 1;
  let anim = '';
  if (!same) anim = r.name === lastName ? 'swap' : depth > lastDepth ? 'push' : depth < lastDepth ? 'pop' : 'fade';
  app.innerHTML = `<div class="page ${anim}">${html}</div>`;
  updateTabbar(tab || 'training', showTabs);
  document.documentElement.dataset.zone = 'none';
  if (!same) { window.scrollTo(0, 0); lastRoute = key; lastDepth = depth; lastName = r.name; }
  titleUpdate();
}

// ---------------------------------------------------------------- uit Pulse overgenomen (krachtdeel)

function toast(msg) {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast glass'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  const bad = /mislukt|fout|niet |geen |verlopen|offline/i.test(msg);
  el.classList.toggle('bad', bad);
  el.innerHTML = `<span class="toast-ic">${bad ? I.info : I.check}</span><span class="toast-t">${esc(msg)}</span>`;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function navbar(title, back = '#/today', right = '') {
  return `<div class="navbar"><button class="back glass" data-back="${esc(back)}" aria-label="Terug">${I.left}</button><div class="title">${esc(title)}</div><div class="right">${right}</div></div>`;
}

function stat(label, value, unit = '', delta = '', icon = '', go = '') {
  return `<div class="stat${go ? ' tap' : ''}" ${go ? `data-go="${go}"` : ''}><div class="l">${icon}${esc(label)}</div><div class="v">${value}${unit ? `<small>${unit}</small>` : ''}</div>${delta ? `<div class="d">${delta}</div>` : ''}</div>`;
}

function setsPerGroup(from, to) {
  const out = {};
  for (const s of S.strength.sessions) {
    if (s.deleted || !s.date || s.date < from || s.date > to) continue;
    const r = S.loads[s.id];
    if (r?.fracSets) for (const [g, v] of Object.entries(r.fracSets)) out[g] = (out[g] || 0) + v;
  }
  return out;
}

/** Krachtindex: mediane verhouding (beste e1RM tot dan / eerste e1RM) over al je oefeningen, per week. */

function strengthIndex(weeks = 16) {
  const sess = S.strength.sessions.filter((x) => !x.deleted && !x.deload && x.date).sort((a, b) => (a.date < b.date ? -1 : 1));
  const first = {}, best = {}, count = {};
  for (const x of sess) for (const e of S.loads[x.id]?.exercises || []) if (e.e1rm) count[e.key] = (count[e.key] || 0) + 1;
  const keys = new Set(Object.keys(count).filter((k) => count[k] >= 3));
  if (keys.size < 3) return null;
  const pts = [];
  let i = 0;
  const end = weekStartOf(today());
  for (let w = weeks - 1; w >= 0; w--) {
    const wEnd = addDays(end, -7 * w + 6);
    while (i < sess.length && sess[i].date <= wEnd) {
      for (const e of S.loads[sess[i].id]?.exercises || []) {
        if (!e.e1rm || !keys.has(e.key)) continue;
        first[e.key] ??= e.e1rm;
        best[e.key] = Math.max(best[e.key] || 0, e.e1rm);
      }
      i++;
    }
    const r = [...keys].filter((k) => first[k]).map((k) => best[k] / first[k]);
    pts.push({ date: addDays(end, -7 * w), value: r.length >= 3 ? Math.round(median(r) * 1000) / 10 : null, label: `wk ${isoWeek(addDays(end, -7 * w))}` });
  }
  const f = pts.findIndex((p) => p.value != null);
  return { pts: f > 0 ? pts.slice(f) : pts, n: keys.size };
}

function strengthIndexCard() {
  const si = strengthIndex();
  if (!si) return '';
  const vals = si.pts.filter((p) => p.value != null);
  if (vals.length < 2) return '';
  const cur = vals[vals.length - 1].value;
  const ago = vals.length > 8 ? vals[vals.length - 9].value : vals[0].value;
  const d = cur - ago;
  return `<div class="card trend">
    <div class="trend-head"><div><div class="trend-t">Krachtindex</div><div class="trend-v">${num(cur, 1)}<small>%</small></div><div class="trend-s">${d >= 0 ? '<span class="up">▲' : '<span class="down">▼'} ${num(Math.abs(d), 1)}%</span> in ${Math.min(8, vals.length - 1)} weken · ${si.n} oefeningen</div></div></div>
    ${line(si.pts.map((p) => ({ ...p, go: '#/records' })), { color: 'var(--muscle)', fmt: (v) => `${num(v, 1)}%`, unit: '', dots: true })}
    <p class="tiny muted" style="margin:6px 0 0">100% = je eerste gelogde topset per oefening. Telt je beste geschatte 1RM tot dan; de mediaan over al je oefeningen, zodat één uitschieter niet alles bepaalt.</p>
  </div>`;
}

function volumeCard() {
  const end = today();
  const cur = setsPerGroup(addDays(end, -6), end);
  const prev4 = setsPerGroup(addDays(end, -34), addDays(end, -7));
  const order = ['borst', 'rug', 'schouders', 'biceps', 'triceps', 'quads', 'hamstrings', 'billen', 'kuiten', 'core'];
  const rows = order.filter((g) => (cur[g] || 0) + (prev4[g] || 0) > 0);
  if (!rows.length) return '';
  const hit = (S.settings.style || 'hit') === 'hit';
  // Laag volume tot falen: elke set is een maximale prikkel, dus de doelen liggen veel lager.
  const band = hit ? [3, 8] : [10, 20];
  const MAX = hit ? 12 : 24;
  const x = (v) => `${Math.min(100, (v / MAX) * 100)}%`;
  const status = hit
    ? (v) => (v > 10 ? ['veel', 'var(--muscle)'] : v >= 3 ? ['goed', 'var(--green)'] : v >= 1.5 ? ['minimaal', 'var(--yellow)'] : ['weinig', 'var(--text3)'])
    : (v) => (v >= 20 ? ['veel', 'var(--muscle)'] : v >= 10 ? ['optimaal', 'var(--green)'] : v >= 5 ? ['onderhoud', 'var(--yellow)'] : ['weinig', 'var(--text3)']);
  const lowT = hit ? 1.5 : 5;
  const low = rows.filter((g) => (cur[g] || 0) < lowT).map((g) => GROUPS[g].toLowerCase());
  // Hoe vaak raakte je elke spier deze week (trainingen met ≥ 1 set voor die spier)?
  const freq = {};
  for (const s of S.strength.sessions) {
    if (s.deleted || !s.date || s.date < addDays(end, -6) || s.date > end) continue;
    for (const [g, v] of Object.entries(S.loads[s.id]?.fracSets || {})) if (v >= 1) freq[g] = (freq[g] || 0) + 1;
  }
  return `<div class="card vol">
    <div class="card-head"><span class="t">Volume per spiergroep</span><button class="link-btn small" data-sheet="volume:about">Hoe?</button></div>
    <div class="vol-sub">${hit ? 'Sets tot falen' : 'Zware sets'} in de laatste 7 dagen · ×&nbsp;= trainingen · streepje = gemiddelde van de 4 weken ervoor</div>
    <div class="vol-scale"><span style="left:${x(band[0])}">${band[0]}</span><span style="left:${x(band[1])}">${band[1]}</span></div>
    ${rows.map((g) => {
      const v = cur[g] || 0, p = (prev4[g] || 0) / 4;
      const [lbl, col] = status(v);
      return `<button class="vol-row" data-sheet="muscle:${g}"><span class="vol-g">${GROUPS[g]}${freq[g] ? ` <small>${freq[g]}×</small>` : ''}</span><span class="vol-bar"><i class="vol-band" style="left:${x(band[0])};width:calc(${x(band[1])} - ${x(band[0])})"></i><i class="vol-fill" style="width:${x(v)};background:${col}"></i>${p > 0 ? `<i class="vol-prev" style="left:${x(p)}"></i>` : ''}</span><span class="vol-n">${num(v, v % 1 && v < 10 ? 1 : 0)}</span><span class="vol-s" style="color:${col}">${lbl}</span></button>`;
    }).join('')}
    ${low.length && low.length < rows.length ? `<p class="small muted" style="margin:10px 0 0">Weinig deze week: ${esc(low.join(', '))}. ${hit ? 'Bij training tot falen zijn ±3 sets per spier per week, verdeeld over 1–2 trainingen, al een volwaardige prikkel.' : 'Voor groei is ±10 sets per week een goed doel; minder houdt vooral vast wat je hebt.'}</p>` : ''}
  </div>`;
}

function volumeAboutSheet() {
  return `<div class="sh-head"><div class="eyebrow">Uitleg</div><h2>Volume per spiergroep</h2></div>
  <div class="card flat mt small"><p style="margin-top:0">Telt je <b>zware sets</b> per spiergroep over de laatste 7 dagen. Een oefening telt volledig voor de spier die het meeste werk doet en half voor meewerkende spieren (bijv. chest press: borst 1, triceps ½; een kleine bijrol telt niet).</p>
  <p>Omdat je alleen je topset noteert, gebruiken we het aantal sets uit je notitie (bijv. "2 sets"), anders ${S.settings.defaultSets} per oefening — aan te passen in Profiel.</p>
  ${(S.settings.style || 'hit') === 'hit' ? `<p><b>Jouw stijl: laag volume, elke set tot falen.</b> Meer sets geven gemiddeld iets meer groei, maar met sterk afnemende meerwaarde: de eerste paar sets per spier per week leveren verreweg het meeste op, vooral als ze echt tot (bijna) falen gaan. Daarom geldt hier <b>±3–8 sets tot falen per spier per week</b> als goed, verdeeld over 1–2 trainingen (bij 2× upper + 1× lower krijgt je bovenlichaam 2× en je benen 1× per week een prikkel).</p>
  <p>Belangrijker dan het aantal sets is bij deze stijl dat elke set echt zwaar is én dat je topsets omhoog blijven gaan — kijk daarvoor naar je krachtindex en de ▲'s bij je oefeningen.</p>` : `<p><b>Richtlijn</b>: onderzoek (o.a. meta-analyses van Schoenfeld en Pelland) laat zien dat spiergroei toeneemt tot ongeveer <b>10–20 zware sets per spier per week</b>, met afnemende meerwaarde daarboven. Rond 5 sets per week behoud je vooral wat je hebt.</p>`}
  <p>Trainingsstijl wijzigen: Profiel → Kracht.</p>
  <p style="margin-bottom:0">Het blijft een schatting: tempo, rust tussen sets en hoe dicht je bij falen zit tellen ook mee.</p></div>`;
}

/** Acties met een voelbaar tikje (zoals iOS: schakelen, kiezen, bevestigen). */

const HAPTIC_ACTS = new Set(['toggle-done', 'save-log', 'act-save', 'w-save', 'save-template', 'start-template', 'range', 'calm', 'cal', 'act-int', 'act-dur', 'use-template', 'flag', 'plus', 'rest-tap', 'rest-stop', 'imp-mode', 'msheet', 'do-import']);

/** Contextmenu bij lang drukken op een training, activiteit, schema of oefening. */

const SS = () => ({ ...S.settings, exerciseMap: S.strength.exerciseMap, baselines: templateBaselines(S.strength, S.settings.bodyweight) });

function templateLastDate(t) {
  let last = null;
  for (const s of S.strength.sessions) if (!s.deleted && s.date && (s.name || '').trim().toLowerCase() === t.name.trim().toLowerCase() && (!last || s.date > last)) last = s.date;
  return last;
}

function viewTemplate(id) {
  const t = activeTemplates(S.strength).find((x) => x.id === id);
  if (!t) return `${navbar('Schema', '#/training')}<div class="content card muted">Niet gevonden.</div>`;
  const last = templateLastDate(t);
  const rows = t.exercises.map((e) => {
    const cur = currentSet(S.strength, e.name, S.settings);
    const lib = matchExercise(e.name, S.strength.exerciseMap);
    const h = exerciseHistory(S.strength.sessions, exKey(e.name), SS());
    const improved = cur && !cur.fromTemplate && e.reps && cur.reps && (e1rmOf(cur) > e1rmOf(e) + 0.01);
    return `<button class="row tap wrap" data-go="#/exercise/${encodeURIComponent(exKey(e.name))}"><div class="grow"><div class="title">${esc(e.name)} ${improved ? '<span class="pill pr">↑</span>' : ''}</div><div class="sub">${esc(lib.name)} · ${cur?.date ? fmtDateShort(cur.date) : 'uit notitie'}${h.length > 1 ? ` · ${h.length}× gelogd` : ''}</div></div><div class="val"><b style="color:var(--text)">${esc(setText(cur || e))}</b></div></button>`;
  }).join('');
  return `${navbar(t.name, '#/training', `<button class="nav-pill glass" data-go="#/template-edit/${t.id}">Wijzig</button>`)}
  <div class="content fade-in">
  ${largeTitle(t.name, last ? `Laatst ${fmtDateLong(last)}` : 'Schema')}
  <button class="btn" data-act="start-template" data-id="${t.id}">${I.dumbbell} Start training</button>
  <div class="list-header">Huidige topsets</div>
  <div class="list">${rows}</div>
  <div class="list-footer">Dit is je “levende notitie”: na elke training staan hier automatisch je nieuwste topsets. ↑ = beter dan toen je de notitie importeerde.</div>
  <button class="btn secondary" data-act="copy-template" data-id="${t.id}">${I.doc} Kopieer als notitie</button>
  </div>`;
}

function e1rmOf(e) {
  const w = e.bw ? (S.settings.bodyweight || 80) + (e.weight || 0) : e.weight;
  return e.reps ? (w || 0) * (1 + Math.min(e.reps, 30) / 30) : 0;
}

function viewTemplateEdit(id) {
  let d = S.tplDraft;
  if (!d || d._for !== id) {
    const src = id !== 'new' ? activeTemplates(S.strength).find((x) => x.id === id) : null;
    d = src ? JSON.parse(JSON.stringify(src)) : { id: uid(), name: '', exercises: [{ name: '', weight: null, reps: null, sets: null }], order: activeTemplates(S.strength).length };
    d._for = id;
    S.tplDraft = d;
  }
  const exNames = allExercises(S.strength.sessions, {}).map((e) => e.name);
  return `${navbar(id === 'new' ? 'Nieuw schema' : 'Schema wijzigen', id === 'new' ? '#/training' : `#/template/${id}`, `<button class="nav-pill glass prominent" data-act="save-template" style="font-weight:600">Bewaar</button>`)}
  <div class="content fade-in">
  <div class="list"><div class="row"><div class="grow">Naam</div><input type="text" id="tpl-name" value="${esc(d.name)}" placeholder="bijv. Upper 6"></div></div>
  <div class="list">
    <div class="ex-head tpl"><span>Oefening</span><span>kg</span><span>reps</span><span>sets</span><span></span></div>
    ${d.exercises.map((e, i) => `<div class="ex-edit tpl" data-i="${i}">
      <input type="text" list="ex-names" data-f="name" value="${esc(e.name || '')}" placeholder="Oefening" autocomplete="off">
      <input class="num" type="number" inputmode="decimal" step="0.5" data-f="weight" value="${e.weight ?? ''}" placeholder="kg">
      <input class="num" type="number" inputmode="numeric" data-f="reps" value="${e.reps ?? ''}" placeholder="–">
      <input class="num" type="number" inputmode="numeric" data-f="sets" value="${e.sets ?? ''}" placeholder="${S.settings.defaultSets}">
      <button class="x" data-act="tpl-del-ex" data-i="${i}" aria-label="Verwijder">${I.minus}</button>
    </div>`).join('')}
  </div>
  <datalist id="ex-names">${exNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
  <button class="btn secondary" data-act="tpl-add-ex">${I.plus} Oefening</button>
  <p class="small muted mt">Gewicht en reps zijn startwaarden; na je eerste training gebruikt de app automatisch je nieuwste topsets. Bij bodyweight-oefeningen: zet “BW” in de naam of laat kg leeg.</p>
  ${id !== 'new' ? `<div style="height:20px"></div><button class="btn danger" data-act="delete-template">${I.trash} Verwijder schema</button>` : ''}
  </div>`;
}

function viewExercises() {
  const exs = allExercises(S.strength.sessions, { exerciseMap: S.strength.exerciseMap });
  return `${navbar('Oefeningen', '#/training')}<div class="content fade-in"><div class="list">${exs.map((e) => `<button class="row tap" data-go="#/exercise/${encodeURIComponent(e.key)}"><div class="grow"><div class="title">${esc(e.name)}</div><div class="sub">${esc(e.lib.name)} · ${e.count}×</div></div><span class="chev">${I.chev}</span></button>`).join('')}</div></div>`;
}

/** Alle trainingen vóór deze sessie, nieuwste eerst (zelfde dag: eerder aangemaakt telt als vorige). Per render gecachet. */

let PREV_CACHE = null;

function sessionsBefore(sess) {
  const k = `${sess.id}|${S.strength.updatedAt}`;
  if (PREV_CACHE?.k === k) return PREV_CACHE.v;
  const v = S.strength.sessions.filter((x) => !x.deleted && !x.deload && x.date && x.id !== sess.id && (x.date < sess.date || (x.date === sess.date && (x.createdAt || 0) < (sess.createdAt || 0))))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt || 0) - (a.createdAt || 0)));
  PREV_CACHE = { k, v };
  return v;
}

/** Dezelfde oefening in de vorige training (vóór deze sessie). */

function prevExercise(key, sess) {
  const loads = S.loads;
  for (const x of sessionsBefore(sess)) { const e = loads[x.id]?.exercises.find((y) => y.key === key); if (e) return { ...e, date: x.date }; }
  return null;
}

/** De vorige training met dezelfde naam (bijv. vorige Upper 6). */

function prevSameSession(sess) {
  const n = (sess.name || '').trim().toLowerCase();
  return sessionsBefore(sess).find((x) => (x.name || '').trim().toLowerCase() === n) || null;
}

/** Samenvatting direct na het opslaan van een training. */

function viewExercise(key) {
  const h = exerciseHistory(S.strength.sessions, key, SS());
  const cur = currentSet(S.strength, key, S.settings);
  const name = h[h.length - 1]?.name || cur?.name || key;
  const lib = matchExercise(name, S.strength.exerciseMap);
  const best = h.reduce((a, e) => (e.e1rm > (a?.e1rm || 0) ? e : a), null);
  const lastE = h[h.length - 1] || cur;
  return `${navbar(name, '#/training')}
  <div class="content fade-in">
  ${largeTitle(name, lib.name)}
  <div class="stats">
    ${stat('Beste e1RM', num(best?.e1rm, 1), 'kg', best ? `${esc(setText(best))} · ${fmtDateShort(best.date)}` : '')}
    ${stat('Huidige topset', lastE ? esc(setText({ ...lastE, sets: null })) : '–', '', lastE?.date ? fmtDateShort(lastE.date) : lastE ? 'uit notitie' : '')}
  </div>
  ${(() => {
    const pts = h.filter((e) => e.e1rm && e.date);
    if (pts.length < 2) return '';
    const first = pts[0], last = pts[pts.length - 1];
    const gain = last.e1rm - first.e1rm;
    // Trend: lineaire regressie over de laatste 90 dagen (kg per maand).
    const rec = pts.filter((e) => e.date >= addDays(today(), -90));
    let slope = null;
    if (rec.length >= 3) {
      const xs = rec.map((e) => daysBetween(rec[0].date, e.date)), ys = rec.map((e) => e.e1rm);
      const mx = mean(xs), my = mean(ys);
      const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
      if (den > 0) slope = (xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / den) * 30;
    }
    const tplEx = activeTemplates(S.strength).flatMap((t) => t.exercises).find((x) => exKey(x.name) === key);
    const tip = progressionTip(h, tplEx?.reps);
    return `<div class="stats three">
      ${stat('Sinds start', `${gain >= 0 ? '+' : ''}${num(gain, 1)}`, 'kg', `${gain >= 0 ? '+' : ''}${num((gain / first.e1rm) * 100, 0)}% · ${fmtDateShort(first.date)}`)}
      ${stat('Tempo', slope == null ? '–' : `${slope >= 0 ? '+' : ''}${num(slope, 1)}`, slope == null ? '' : 'kg', slope == null ? 'na 3 sessies' : `per maand · ${slope > 0.3 ? 'stijgend' : slope < -0.3 ? 'dalend' : 'stabiel'}`)}
      ${stat('Volgende keer', tip ? esc(tip.text.replace(/^Probeer /, '')) : 'zelfde', '', tip?.kind === 'up' ? 'zwaarder' : tip?.kind === 'reps' ? 'meer reps' : tip?.kind === 'hold' ? 'vasthouden' : 'herhaal topset')}
    </div>`;
  })()}
  <div class="section-title">Geschatte 1RM</div>
  <div class="card">${line(h.map((e) => ({ date: e.date, go: e.sessionId ? `#/session/${e.sessionId}` : '', value: e.e1rm ? Math.round(e.e1rm * 10) / 10 : null, color: e.isPR ? 'var(--yellow)' : null })), { color: 'var(--muscle)', fmt: (v) => `${num(v, 1)} kg`, unit: '' })}<div class="legend"><span><i style="background:var(--yellow)"></i>PR</span><span>tik op een punt voor die training</span></div></div>
  <div class="list-header">Spiergroep-indeling</div>
  <div class="list"><div class="row"><div class="grow">Type oefening</div><select data-act="map-ex" data-key="${esc(key)}">${[...LIBRARY.filter((l) => l.id !== 'press'), { id: 'other', name: 'Overig' }].map((l) => `<option value="${l.id}" ${l.id === lib.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div></div>
  <div class="list-footer">Bepaalt welke spieren meetellen: ${Object.entries(lib.g).map(([g, w]) => `${GROUPS[g]} ${Math.round(w * 100)}%`).join(', ')}.</div>
  ${h.length ? `<div class="list-header">Geschiedenis</div>
  <div class="list">${[...h].reverse().map((e) => `<button class="row tap" data-go="#/session/${e.sessionId}"><div class="grow"><div class="title">${esc(setText(e))} ${e.isPR ? '<span class="pill pr">PR</span>' : ''}</div><div class="sub">${fmtDateShort(e.date)} · ${esc(e.session || '')}</div></div><div class="val">${num(e.e1rm, 1)}</div></button>`).join('')}</div>` : ''}
  </div>`;
}

function draftFromTemplate(t, date) {
  const d = newSession(date || today());
  d.name = t.name;
  d.templateId = t.id;
  d.exercises = t.exercises.map((e) => {
    const cur = currentSet(S.strength, e.name, S.settings) || e;
    const bw = cur.bw ?? e.bw ?? false;
    const w = cur.weight ?? e.weight ?? null;
    return { name: e.name, weight: bw && !w ? null : w, reps: cur.reps ?? e.reps ?? null, sets: cur.sets ?? e.sets ?? null, bw, done: false, fixed: true };
  });
  return d;
}

function saveDraftLS() { try { if (S.editDraft) localStorage.setItem('pulse.draft', JSON.stringify(S.editDraft)); } catch { /* */ } }

function loadDraftLS() { try { return JSON.parse(localStorage.getItem('pulse.draft') || 'null'); } catch { return null; } }

function clearDraftLS() { try { localStorage.removeItem('pulse.draft'); } catch { /* */ } }

function viewLog(id, presetDate) {
  if (!S.editDraft) {
    const saved = loadDraftLS();
    if (saved && saved._for === (id || 'new') && !(saved.start && Date.now() - saved.start > 12 * 3600000)) { S.editDraft = saved; S.draftRestored = true; }
    else if (saved) clearDraftLS();
  }
  let d = S.editDraft;
  if (!d || d._for !== (id || 'new')) {
    const src = id && id !== 'new' ? S.strength.sessions.find((s) => s.id === id) : null;
    d = src ? JSON.parse(JSON.stringify(src)) : newSession(presetDate || today());
    if (!d.exercises.length) d.exercises.push({ name: '', weight: null, reps: null });
    d._for = id || 'new';
    S.editDraft = d;
  }
  const tpls = activeTemplates(S.strength);
  const tplNames = new Set(tpls.map((t) => t.name.toLowerCase()));
  const recentNames = [...new Set(S.strength.sessions.filter((s) => !s.deleted).sort((a, b) => (a.date < b.date ? 1 : -1)).map((s) => s.name).filter((n) => n && !tplNames.has(n.toLowerCase())))].slice(0, 4);
  const exNames = [...new Set([...allExercises(S.strength.sessions, {}).map((e) => e.name), ...tpls.flatMap((t) => t.exercises.map((e) => e.name))])];
  const isNew = d._for === 'new';
  const fromTpl = d.exercises.some((e) => e.done === false || e.done === true);
  const doneCount = d.exercises.filter((e) => e.done !== false && e.name).length;
  return `${navbar(isNew ? 'Training' : 'Bewerken', isNew ? (presetDate ? `#/today/${presetDate}` : '#/training') : `#/session/${id}`, `<button class="nav-pill glass prominent" data-act="save-log" style="font-weight:600">Bewaar</button>`)}
  <div class="content fade-in">
  <div class="list">
    <div class="row"><div class="grow">Datum</div><input type="date" id="log-date" value="${esc(d.date || '')}" max="${today()}"></div>
    <div class="row"><div class="grow">Naam</div><input type="text" id="log-name" value="${esc(d.name || '')}" placeholder="bijv. Upper 6"></div>
    <div class="row"><div class="grow"><div class="title">Deload</div><div class="sub">lichtere week: telt mee als belasting, maar je PR's en topsets blijven staan</div></div><label class="switch"><input type="checkbox" id="log-deload" ${d.deload ? 'checked' : ''}><span></span></label></div>
  </div>
  ${isNew && tpls.length ? `<div class="segmented mt">${tpls.slice(0, 4).map((t) => `<button class="${d.templateId === t.id ? 'on' : ''}" data-act="use-template" data-id="${t.id}">${esc(t.name)}</button>`).join('')}</div>` : ''}
  ${isNew && (recentNames.length || tpls.length > 4) ? `<div class="chips">${tpls.slice(4).map((t) => `<button class="chip${d.templateId === t.id ? ' on' : ''}" data-act="use-template" data-id="${t.id}">${esc(t.name)}</button>`).join('')}${recentNames.map((c) => `<button class="chip" data-act="chip-name" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
  ${S.draftRestored ? `<div class="card flat small" style="display:flex;align-items:center;gap:10px">Je onafgemaakte training is teruggezet.<button class="link-btn" data-act="discard-draft" style="margin-left:auto">Weggooien</button></div>` : ''}
  ${fromTpl ? `<p class="small muted" style="margin:0 2px 8px">Vink af wat je gedaan hebt en pas gewicht/reps aan als je verbeterd bent. <span data-done-count>${doneCount} afgevinkt.</span></p>` : ''}
  <div class="list" id="ex-list">
    <div class="ex-head chk"><span></span><span>Oefening</span><span>kg</span><span>reps</span><span></span></div>
    ${d.exercises.map((e, i) => exRow(e, i)).join('')}
  </div>
  <datalist id="ex-names">${exNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
  <button class="btn secondary" data-act="add-ex">${I.plus} Oefening</button>
  <div class="list-header">Tijd</div>
  <div class="list">
    ${d.live && d.start ? `<div class="row"><div class="badge" style="background:var(--green)">${I.dumbbell}</div><div class="grow"><div class="title">Training loopt</div><div class="sub">gestart om ${fmtTime(d.start)} · eindtijd wordt bij Bewaar ingevuld</div></div><div class="val"><b data-elapsed style="color:var(--green)">${elapsedText(d.start)}</b></div></div>` : ''}
    <div class="row"><div class="grow">Begon om</div><input type="time" id="log-start" value="${d.start ? `${pad(new Date(d.start).getHours())}:${pad(new Date(d.start).getMinutes())}` : ''}"></div>
    <div class="row"><div class="grow">Duur</div><input type="number" inputmode="numeric" id="log-dur" value="${d.duration ?? ''}" placeholder="${d.live ? 'automatisch' : 'min'}" style="width:110px"><span class="muted">&nbsp;min</span></div>
  </div>
  <div class="list-header">Hoe zwaar voelde de training?</div>
  <div class="card flat rpe">
    <div class="rpe-top"><span class="rpe-v" data-lrpe-v>${d.rpe ?? '–'}</span><span class="rpe-l" data-lrpe-l>${d.rpe != null ? RPE_LABELS[d.rpe] : (S.settings.style || 'hit') === 'hit' ? 'Niet ingevuld = 9 (tot falen). Alleen aanpassen als het lichter was.' : 'Sleep om in te vullen (5 = normaal)'}</span></div>
    <input type="range" min="0" max="10" step="1" value="${d.rpe ?? ((S.settings.style || 'hit') === 'hit' ? 9 : 5)}" id="log-rpe" class="slider${d.rpe == null ? ' unset' : ''}">
    <div class="rpe-scale"><span>0 rust</span><span>5 normaal zwaar</span><span>10 max</span></div>
  </div>
  <p class="small muted mt">Noteer alleen je topset. Leeg = je vorige topset (grijs). Bodyweight: zet “BW” in de naam; extra gewicht (bijv. dips +20) vul je in als kg.</p>
  <div class="list-header">Snel plakken</div>
  <textarea class="notes" id="quick" style="min-height:90px" placeholder="Chest press 80kg 8 reps&#10;Lat pulldown 87kg 2 sets 8 reps"></textarea>
  <button class="btn secondary mt" data-act="quick-add">Regels toevoegen</button>
  ${!isNew ? `<div style="height:24px"></div><button class="btn danger" data-act="delete-log">${I.trash} Verwijder training</button>` : ''}
  </div>`;
}

function lastSet(name) {
  return currentSet(S.strength, name, S.settings);
}

function exRow(e, i) {
  const last = e.name ? lastSet(e.name) : null;
  const done = e.done !== false;
  let tip = null;
  if (e.fixed && e.name) {
    const h = exerciseHistory(S.strength.sessions, exKey(e.name), SS());
    const tplEx = activeTemplates(S.strength).flatMap((t) => t.exercises).find((x) => exKey(x.name) === exKey(e.name));
    tip = S.editDraft?.deload ? { kind: 'hold', text: last?.weight && !last.bw ? `Deload ±${String(Math.round(last.weight * 0.65 / 2.5) * 2.5).replace('.', ',')} kg` : 'Deload: lichter, niet tot falen' } : progressionTip(h.length ? h : (last ? [last] : []), tplEx?.reps);
  }
  return `<div class="ex-edit chk${done ? '' : ' off'}" data-i="${i}" data-done="${done ? 1 : 0}">
    <button class="ck${done ? ' on' : ''}" data-act="toggle-done" data-i="${i}" aria-label="Gedaan">${done ? I.check : ''}</button>
    ${e.fixed ? `<div class="nm" data-act="toggle-done" data-i="${i}">${esc(e.name)}${last?.date ? `<small>${fmtDateShort(last.date)}: ${esc(setText({ ...last, sets: null }))}</small>` : ''}${tip ? `<span class="tip tip-${tip.kind}">${tip.kind === 'up' ? '↑ ' : ''}${esc(tip.text)}</span>` : ''}</div>` : `<input type="text" list="ex-names" data-f="name" value="${esc(e.name || '')}" placeholder="Oefening" autocomplete="off">`}
    <input class="num" type="number" inputmode="decimal" step="0.5" data-f="weight" value="${e.weight ?? ''}" placeholder="${e.bw || last?.bw ? 'BW' : last ? num(last.weight, 1) : 'kg'}">
    <input class="num" type="number" inputmode="numeric" data-f="reps" value="${e.reps ?? ''}" placeholder="${last?.reps ?? 'reps'}">
    <button class="x" data-act="del-ex" data-i="${i}" aria-label="Verwijder">${I.minus}</button>
  </div>`;
}

/** Wat is er veranderd in een geplakt schema t.o.v. het opgeslagen schema? */

function templateDiff(block) {
  const t = findTemplate(S.strength, block.name);
  if (!t) return null;
  const old = new Map(t.exercises.map((e) => [exKey(e.name), e]));
  const bw = S.settings.bodyweight || 80;
  const est = (e) => e1rm(e.bw ? bw + (e.weight || 0) : e.weight, e.reps);
  const changes = [];
  for (const e of block.exercises) {
    const o = old.get(exKey(e.name));
    old.delete(exKey(e.name));
    if (!o) { changes.push({ kind: 'new', e }); continue; }
    if ((o.weight || 0) === (e.weight || 0) && o.reps === e.reps && !!o.bw === !!e.bw) continue;
    const a = est(o), b = est(e);
    changes.push({ kind: a != null && b != null ? (b > a + 0.01 ? 'up' : b < a - 0.01 ? 'down' : 'same') : 'same', e, o });
  }
  for (const o of old.values()) changes.push({ kind: 'removed', o });
  return changes;
}

function diffHtml(changes) {
  if (!changes) return '<div class="imp-diff"><span class="pill">nieuw schema</span></div>';
  if (!changes.length) return '<div class="imp-diff muted small">Geen wijzigingen t.o.v. je opgeslagen schema.</div>';
  const up = changes.filter((c) => c.kind === 'up').length;
  const sv = (e) => setText({ ...e, sets: null });
  const cnt = (k) => changes.filter((c) => c.kind === k).length;
  const sum = [[up, 'verbeterd'], [cnt('new'), 'nieuw'], [cnt('down'), 'lichter'], [cnt('same'), 'aangepast'], [cnt('removed'), 'weg']].filter(([n]) => n).map(([n, l]) => `${n} ${l}`);
  return `<div class="imp-diff"><div class="small"><b>${sum[0]}</b>${sum.length > 1 ? ` · ${sum.slice(1).join(' · ')}` : ''}</div>
    ${changes.map((c) => c.kind === 'new' ? `<div class="dl new">＋ ${esc(c.e.name)} <b>${esc(sv(c.e))}</b></div>`
      : c.kind === 'removed' ? `<div class="dl rem">− ${esc(c.o.name)}</div>`
      : `<div class="dl ${c.kind}">${c.kind === 'up' ? '▲' : c.kind === 'down' ? '▼' : '•'} ${esc(c.e.name)} <span class="muted">${esc(sv(c.o))} →</span> <b>${esc(sv(c.e))}</b></div>`).join('')}</div>`;
}

function viewImport() {
  const draft = S.importDraft;
  const existing = new Set(S.strength.sessions.filter((s) => !s.deleted).map((s) => `${s.date}|${(s.name || '').toLowerCase()}`));
  const mode = draft?.mode || 'templates';
  const tplMode = mode === 'templates';
  return `${navbar('Notitie plakken', '#/training')}
  <div class="content fade-in">
  <p class="small muted" style="margin-top:0">Kopieer je notitie in Apple Notities (selecteer alles → Kopieer) en plak hem hieronder. Koppen als <code>Upper 6</code>, <code>Upper 7</code> en <code>Lower</code> worden schema's; regels als <code>Lat pulldown 87kg 8 reps</code> of <code>Hack squat 75kg 2 sets 6 reps</code> worden je topsets.</p>
  <textarea class="notes" id="notes" placeholder="Upper 6&#10;Lat pulldown 87kg 8 reps&#10;flat press machine 45kg 2 sets 8 reps&#10;&#10;Lower&#10;Hack squat 75kg 2 sets 6 reps&#10;...">${esc(draft?.text || '')}</textarea>
  <button class="btn mt" data-act="parse">Voorbeeld</button>
  ${draft?.result ? `
    <div class="section-title">${draft.result.sessions.length} ${draft.result.sessions.length === 1 ? 'blok' : 'blokken'} gevonden</div>
    <div class="segmented"><button class="${tplMode ? 'on' : ''}" data-act="imp-mode" data-v="templates">Als schema's</button><button class="${!tplMode ? 'on' : ''}" data-act="imp-mode" data-v="sessions">Als trainingen</button></div>
    <p class="small muted" style="margin:-4px 2px 12px">${tplMode ? 'Je huidige topsets worden de startwaarden van je schema\'s. Daarna start je een training vanuit het schema en vink je af wat je deed — je dag-strain krijgt dan je spierbelasting.' : 'Elk blok wordt een gelogde training op de gekozen datum en telt mee in de strain van die dag.'}</p>
    ${draft.result.sessions.map((s, i) => {
      const dup = tplMode ? !!findTemplate(S.strength, s.name) : existing.has(`${s.date}|${(s.name || '').toLowerCase()}`);
      return `<div class="card" style="padding:12px 14px">
        <div style="display:flex;gap:10px;align-items:center">
          <input type="checkbox" data-imp="${i}" checked style="width:20px;height:20px;flex-shrink:0">
          <input class="field" style="padding:8px 10px;font-size:15px;flex:1;min-width:0" data-imp-name="${i}" value="${esc(s.name)}">
          ${tplMode ? '' : `<input type="date" class="field" style="padding:8px 6px;font-size:14px;width:150px" data-imp-date="${i}" value="${esc(s.date || '')}" max="${today()}">`}
        </div>
        ${!tplMode && !s.date ? '<div class="small" style="color:var(--yellow);margin-top:6px">Geen datum gevonden — vul hem in.</div>' : ''}
        ${tplMode ? diffHtml(templateDiff(s)) : dup ? `<div class="small" style="color:var(--yellow);margin-top:6px">Lijkt al te bestaan (zelfde datum en naam).</div>` : ''}
        <div class="small muted" style="margin-top:8px;line-height:1.7">${s.exercises.map((e) => `${esc(e.name)} <b style="color:var(--text)">${esc(setText(e))}</b> <span class="tiny">(${esc(matchExercise(e.name, S.strength.exerciseMap).name)})</span>`).join('<br>')}</div>
      </div>`;
    }).join('')}
    ${draft.result.skipped.length ? `<details class="card small"><summary class="muted">${draft.result.skipped.length} regels niet herkend</summary><pre class="raw">${esc(draft.result.skipped.join('\n'))}</pre></details>` : ''}
    ${tplMode && draft.result.sessions.some((s) => (templateDiff(s) || []).some((c) => c.kind === 'up' || c.kind === 'down' || c.kind === 'same')) ? `<div class="card imp-log"><label class="imp-log-row"><input type="checkbox" id="imp-log" checked><div><b>Ook loggen als training</b><div class="small muted">Elk gewijzigd schema wordt een training op deze datum, zodat je spierbelasting en PR's kloppen.</div></div></label><input type="date" class="field" id="imp-log-date" value="${today()}" max="${today()}"></div>` : ''}
    ${draft.result.sessions.length ? `<button class="btn" data-act="do-import">${tplMode ? 'Schema\'s opslaan' : 'Trainingen importeren'}</button>` : ''}
  ` : ''}
  </div>`;
}

function muscleSheet(g) {
  const sessions = S.strength.sessions.filter((s) => !s.deleted);
  const { fatigue, last } = muscleFatigue(sessions, S.loads);
  const f = fatigue[g] || 0;
  const recent = sessions.filter((s) => (S.loads[s.id]?.groups?.[g] || 0) > 0.2).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 5);
  return `<div class="sh-head"><div class="eyebrow">Spiergroep</div><h2>${esc(GROUPS[g] || g)}</h2></div>
    <div class="sh-big" style="color:${fatigueColor(f)}">${Math.round(f * 100)}<small>% vermoeid</small></div>
    <div class="sh-delta">${fatigueLabel(f)}</div>
    <div class="list-header">Recent getraind</div>
    <div class="list">${recent.length ? recent.map((s) => { const r = S.loads[s.id]; const ex = r.exercises.filter((e) => (matchExercise(e.name, S.strength.exerciseMap).g[g] || 0) > 0); return `<button class="row tap wrap" data-go="#/session/${s.id}"><div class="grow"><div class="title">${esc(s.name)} · ${fmtDateShort(s.date)}</div><div class="sub">${esc(ex.map((e) => `${e.name} ${setText({ ...e, sets: null })}`).join(' · '))}</div></div><span class="chev">${I.chev}</span></button>`; }).join('') : '<div class="row"><div class="grow muted small">Nog niet gelogd.</div></div>'}</div>
    <p class="small muted">Model: elke set belast de betrokken spieren; herstel halveert grofweg elke 1,5–2 dagen (grote spieren langzamer). Het is een schatting, geen meting.</p>`;
}

// ---------------------------------------------------------------- activiteit loggen (sheet)

function weekStartOf(date) { const d = parseYmd(date); return addDays(date, -((d.getDay() + 6) % 7)); }

function isoWeek(date) {
  const d = parseYmd(date); const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 86400000 + 1) / 7);
}

function readDraftFromDom() {
  const d = S.editDraft;
  if (!d) return;
  const date = document.getElementById('log-date');
  const name = document.getElementById('log-name');
  if (date) d.date = date.value;
  if (name) d.name = name.value.trim();
  const dl = document.getElementById('log-deload');
  if (dl) d.deload = dl.checked || undefined;
  const st = document.getElementById('log-start');
  if (st?.value && d.date) {
    const ns = new Date(`${d.date}T${st.value}:00`).getTime();
    if (!d.start || Math.abs(ns - d.start) >= 60000) { d.start = ns; }
  }
  const du = document.getElementById('log-dur');
  if (du) d.duration = du.value === '' ? null : clamp(Math.round(Number(du.value)), 1, 600);
  const rp = document.getElementById('log-rpe');
  if (rp && !rp.classList.contains('unset')) d.rpe = Number(rp.value);
  document.querySelectorAll('.ex-edit').forEach((row) => {
    const i = +row.dataset.i;
    const e = d.exercises[i];
    if (!e) return;
    if (row.dataset.done != null) e.done = row.dataset.done === '1';
    for (const inp of row.querySelectorAll('input')) {
      const f = inp.dataset.f;
      if (f === 'name') e.name = inp.value;
      else e[f] = inp.value === '' ? null : Number(inp.value);
    }
  });
  saveDraftLS();
}

// ---------------------------------------------------------------- rusttimer

const REST = { t0: null, target: 150, beeped: false, timer: null };

let audioCtx = null;

function beep() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    for (const [i, f] of [[0, 880], [0.18, 1175]]) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, now + i); g.gain.exponentialRampToValueAtTime(0.25, now + i + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, now + i + 0.16);
      o.connect(g).connect(audioCtx.destination); o.start(now + i); o.stop(now + i + 0.18);
    }
    navigator.vibrate?.(200);
  } catch { /* geen geluid */ }
}

function restTick() {
  const el = document.querySelector('.rest-pill');
  if (!REST.t0 || !el || parseRoute().name !== 'log') { el?.remove(); clearInterval(REST.timer); REST.timer = null; REST.t0 = null; return; }
  const sec = Math.floor((Date.now() - REST.t0) / 1000);
  const left = REST.target - sec;
  const done = left <= 0;
  if (done && !REST.beeped) { REST.beeped = true; beep(); }
  el.classList.toggle('done', done);
  el.querySelector('b').textContent = done ? `+${Math.floor(-left / 60)}:${pad(-left % 60)}` : `${Math.floor(left / 60)}:${pad(left % 60)}`;
  el.querySelector('span').textContent = done ? 'Volgende set!' : 'Rust';
  el.querySelector('i').style.width = `${Math.min(100, (sec / REST.target) * 100)}%`;
}

function startRest() {
  // AudioContext moet door een tik worden aangemaakt (iOS).
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume?.(); } catch { /* */ }
  REST.t0 = Date.now(); REST.beeped = false;
  REST.target = Number(S.settings.restSec) || 150;
  if (!document.querySelector('.rest-pill')) {
    const el = document.createElement('button');
    el.className = 'rest-pill glass';
    el.dataset.act = 'rest-tap';
    el.innerHTML = '<i></i><span>Rust</span><b></b><small>tik +30 s</small><em data-act="rest-stop" aria-label="Stop">✕</em>';
    document.body.appendChild(el);
  }
  clearInterval(REST.timer);
  REST.timer = setInterval(restTick, 500);
  restTick();
}

function elapsedText(start) {
  const m = Math.max(0, Math.floor((Date.now() - start) / 60000));
  return `${Math.floor(m / 60)}:${pad(m % 60)}`;
}

function readTplFromDom() {
  const d = S.tplDraft;
  if (!d) return;
  const name = document.getElementById('tpl-name');
  if (name) d.name = name.value;
  document.querySelectorAll('.ex-edit.tpl').forEach((row) => {
    const e = d.exercises[+row.dataset.i];
    if (!e) return;
    for (const inp of row.querySelectorAll('input')) {
      const f = inp.dataset.f;
      if (f === 'name') e.name = inp.value;
      else e[f] = inp.value === '' ? null : Number(inp.value);
    }
  });
}

function softRender(force = false) {
  if (force) { render(); return; }
  // Niet tijdens invullen (formulieren), een open sheet of het scrubben van een grafiek.
  if (['log', 'import', 'template-edit', 'setup', 'welcome'].includes(parseRoute().name)) return;
  if (isSheetOpen() || document.querySelector('.chartwrap.scrub')) return;
  const ae = document.activeElement;
  if (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return;
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
}

// ---------------------------------------------------------------- elke minuut verversen

let showAllSessions = false;

let toastTimer;
/** Melding bovenin, zoals iOS (AirPods/stil-modus-banner), met een passend icoontje. */

let lastRoute = '';

let lastDepth = 0;

let lastName = '';

let titleUpdate = () => {};

let tabEl = null;
/** Blijvende glazen tabbalk (buiten de pagina), zodat de 'druppel' kan meeschuiven. */

const RPE_LABELS = ['Rust', 'Heel erg licht', 'Licht', 'Matig', 'Een beetje zwaar', 'Zwaar', 'Zwaar', 'Erg zwaar', 'Erg zwaar', 'Bijna maximaal', 'Maximaal'];

// ---------------------------------------------------------------- overzetten en back-up

/** Neemt een krachtlog over uit Pulse (kopie of back-up) of uit een Topset-back-up en voegt hem samen. */
async function importData(data) {
  if (!data || typeof data !== 'object') throw new Error('Geen geldige data');
  const doc = data.strength;
  if (!doc || !Array.isArray(doc.sessions)) throw new Error('Geen krachtlog gevonden');
  const before = S.strength.sessions.filter((s) => !s.deleted).length;
  const wasEmpty = !hasData();
  await saveStrength((cur) => { Object.assign(cur, mergeDocs(cur, doc)); });
  // Instellingen uit Pulse alleen overnemen bij een lege app (je eigen keuzes in Topset blijven staan).
  if (wasEmpty && data.settings) {
    const p = data.settings;
    const pick = {};
    for (const k of ['bodyweight', 'defaultSets', 'style', 'restSec', 'restTimer']) if (p[k] != null) pick[k] = p[k];
    if (p.goals?.upper != null || p.goals?.lower != null) pick.goals = { ...S.settings.goals, ...(p.goals.upper != null ? { upper: p.goals.upper } : {}), ...(p.goals.lower != null ? { lower: p.goals.lower } : {}) };
    await saveSettings(pick);
  }
  const after = S.strength.sessions.filter((s) => !s.deleted).length;
  return { added: after - before, total: after, templates: activeTemplates(S.strength).length };
}

function pasteSheet() {
  openSheet(`<div class="sh-head"><div class="eyebrow">Overzetten</div><h2>Plak uit Pulse</h2></div>
    <p class="small muted">Kopieer in Pulse via <b>Profiel → Kopieer krachtlog voor Topset</b>, houd dan je vinger in het vak hieronder en kies <b>Plak</b>.</p>
    <textarea class="notes" id="paste-box" placeholder="Plak hier…" style="min-height:160px"></textarea>
    <button class="btn mt" data-act="paste-box">Overzetten</button>`);
}

async function afterImport(r) {
  closeSheet();
  location.hash = '#/training';
  render();
  toast(`${r.total} trainingen en ${r.templates} schema's in Topset${r.added < r.total ? ` (${r.added} nieuw)` : ''}`);
}

// ---------------------------------------------------------------- acties

const actions = {
  plus() { openPlusMenu(); },
  'close-sheet'() { closeSheet(); },
  goals() { openSheet(goalsSheet()); },
  async 'paste-pulse'() {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { /* geen toegang tot klembord: plakvak tonen */ }
    if (!text || !text.trim().startsWith('{')) { pasteSheet(); return; }
    try { await afterImport(await importData(JSON.parse(text))); } catch (e) { pasteSheet(); toast(`Dat lijkt geen krachtlog: ${e.message}`); }
  },
  async 'paste-box'() {
    const t = document.getElementById('paste-box')?.value || '';
    try { await afterImport(await importData(JSON.parse(t.slice(t.indexOf('{'))))); } catch (e) { toast(`Overzetten mislukt: ${e.message}`); }
  },
  async export() {
    const data = { app: 'topset', version: 1, exportedAt: new Date().toISOString(), settings: S.settings, strength: S.strength };
    const name = `topset-backup-${today()}.json`;
    const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
    let shared = false;
    try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Topset-back-up' }); shared = true; } } catch (e) { if (e?.name === 'AbortError') return; }
    if (!shared) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    S.lastBackup = Date.now();
    await store.kv.set('lastBackup', S.lastBackup);
    toast('Back-up gemaakt');
    softRender(true);
  },
  async 'copy-notes'() {
    const lines = activeTemplates(S.strength).flatMap((t) => [t.name, ...t.exercises.map((e) => {
      const c = currentSet(S.strength, e.name, S.settings) || e;
      const w = Number(c.weight || 0).toLocaleString('nl-NL', { maximumFractionDigits: 2 });
      return `${e.name} ${c.bw ? (c.weight ? `+${w}kg` : '') : `${w}kg`}${c.sets ? ` ${c.sets} sets` : ''}${c.reps ? ` ${c.reps} reps` : ''}`.replace(/\s+/g, ' ').trim();
    }), '']);
    try { await navigator.clipboard.writeText(lines.join('\n').trim()); toast('Gekopieerd — plak in Notities'); } catch { prompt('Kopieer deze tekst:', lines.join('\n')); }
  },
  'all-sessions'() { showAllSessions = true; render(); },
  'chip-name'(el) { readDraftFromDom(); S.editDraft.name = el.dataset.v; render(); },
  'use-template'(el) {
    readDraftFromDom();
    const t = activeTemplates(S.strength).find((x) => x.id === el.dataset.id);
    if (!t) return;
    const date = S.editDraft?.date;
    const live = date === today();
    S.editDraft = { ...draftFromTemplate(t, date), _for: 'new', ...(live ? { start: S.editDraft?.start || Date.now(), live: true } : {}) };
    saveDraftLS();
    render();
  },
  'start-template'(el) {
    const t = activeTemplates(S.strength).find((x) => x.id === el.dataset.id);
    if (!t) return;
    S.editDraft = { ...draftFromTemplate(t, today()), _for: 'new', start: Date.now(), live: true };
    saveDraftLS();
    location.hash = '#/log/new';
  },
  'toggle-done'(el) {
    const row = el.closest('.ex-edit');
    const on = row.dataset.done !== '1';
    row.dataset.done = on ? '1' : '0';
    row.classList.toggle('off', !on);
    const ck = row.querySelector('.ck');
    ck.classList.toggle('on', on);
    ck.innerHTML = on ? I.check : '';
    readDraftFromDom();
    const n = document.querySelectorAll('.ex-edit.chk[data-done="1"]').length;
    const c = document.querySelector('[data-done-count]');
    if (c) c.textContent = `${n} afgevinkt.`;
    if (on && S.editDraft?.live && S.settings.restTimer !== false) startRest();
  },
  'rest-tap'() { if (!REST.t0) return; REST.target = Math.max(REST.target, Math.floor((Date.now() - REST.t0) / 1000)) + 30; REST.beeped = false; restTick(); },
  'rest-stop'() { REST.t0 = null; restTick(); },
  'add-ex'() { readDraftFromDom(); S.editDraft.exercises.push({ name: '', weight: null, reps: null, done: true }); render(); const rows = document.querySelectorAll('.ex-edit input[data-f="name"]'); rows[rows.length - 1]?.focus(); },
  'del-ex'(el) { readDraftFromDom(); S.editDraft.exercises.splice(+el.dataset.i, 1); render(); },
  'quick-add'() {
    readDraftFromDom();
    const txt = document.getElementById('quick').value;
    const r = parseNotes(txt);
    const exs = r.sessions.flatMap((s) => s.exercises).map((e) => ({ ...e, done: true }));
    if (!exs.length) { toast('Geen oefeningen herkend'); return; }
    S.editDraft.exercises = S.editDraft.exercises.filter((e) => e.name || e.weight || e.reps).concat(exs);
    render();
    toast(`${exs.length} oefeningen toegevoegd`);
  },
  async 'save-log'() {
    readDraftFromDom();
    const d = S.editDraft;
    // Alleen afgevinkte regels; leeg gewicht/reps = vorige topset overnemen.
    const exercises = d.exercises.filter((e) => e.name && e.name.trim() && e.done !== false).map((e) => {
      const last = (e.weight == null || e.reps == null) ? lastSet(e.name) : null;
      const bw = !!(e.bw || last?.bw || /\bbw\b|bodyweight|pull.?ups?|chin.?ups?|\bdips\b/i.test(e.name) && (e.weight == null || e.weight === 0));
      return { name: e.name.trim(), weight: e.weight ?? last?.weight ?? 0, reps: e.reps ?? last?.reps ?? null, bw, sets: e.sets ?? last?.sets ?? null, note: e.note || '' };
    }).filter((e) => e.reps || e.sets);
    if (!exercises.length) { toast('Vink minstens één oefening af'); return; }
    if (!d.date) { toast('Kies een datum'); return; }
    const { _for, live, ...clean } = d;
    if (live && clean.start && clean.duration == null && clean.date === today()) clean.duration = clamp(Math.round((Date.now() - clean.start) / 60000), 1, 300);
    if (clean.start && clean.date && ymd(new Date(clean.start)) !== clean.date) {
      const t = new Date(clean.start); clean.start = new Date(`${clean.date}T${pad(t.getHours())}:${pad(t.getMinutes())}:00`).getTime();
    }
    clean.exercises = exercises;
    const wasNew = !S.strength.sessions.some((x) => x.id === clean.id);
    clean.name = clean.name || 'Training';
    clean.updatedAt = Date.now();
    clean.createdAt = clean.createdAt || Date.now();
    await saveStrength((doc) => {
      const i = doc.sessions.findIndex((s) => s.id === clean.id);
      if (i >= 0) doc.sessions[i] = clean; else doc.sessions.push(clean);
      // Nieuwe oefeningen ook aan het schema toevoegen.
      const t = (doc.templates || []).find((x) => !x.deleted && x.name.trim().toLowerCase() === clean.name.trim().toLowerCase());
      if (t) {
        const keys = new Set(t.exercises.map((e) => exKey(e.name)));
        const extra = exercises.filter((e) => !keys.has(exKey(e.name)));
        if (extra.length) { t.exercises.push(...extra.map(({ note, ...e }) => e)); t.updatedAt = Date.now(); }
      }
    });
    S.editDraft = null; S.draftRestored = false;
    clearDraftLS();
    location.hash = `#/session/${clean.id}`;
    if (wasNew) setTimeout(() => openSheet(workoutSummarySheet(clean.id)), 450); else toast('Training bewaard');
  },
  'discard-draft'() { clearDraftLS(); S.editDraft = null; S.draftRestored = false; location.hash = '#/training'; },
  async 'delete-log'() {
    if (!confirm('Deze training verwijderen?')) return;
    clearDraftLS();
    const id = S.editDraft.id;
    await saveStrength((doc) => {
      const s = doc.sessions.find((x) => x.id === id);
      if (s) { s.deleted = true; s.updatedAt = Date.now(); s.exercises = []; }
    });
    S.editDraft = null;
    location.hash = '#/training';
  },
  'tpl-add-ex'() { readTplFromDom(); S.tplDraft.exercises.push({ name: '', weight: null, reps: null, sets: null }); render(); const rows = document.querySelectorAll('.ex-edit input[data-f="name"]'); rows[rows.length - 1]?.focus(); },
  'tpl-del-ex'(el) { readTplFromDom(); S.tplDraft.exercises.splice(+el.dataset.i, 1); render(); },
  async 'save-template'() {
    readTplFromDom();
    const { _for, ...t } = S.tplDraft;
    t.name = (t.name || '').trim();
    if (!t.name) { toast('Geef het schema een naam'); return; }
    t.exercises = t.exercises.filter((e) => e.name && e.name.trim()).map((e) => ({ name: e.name.trim(), weight: e.weight ?? 0, reps: e.reps ?? null, sets: e.sets ?? null, bw: !!(e.bw || /\bbw\b|bodyweight/i.test(e.name) || (e.weight == null && /pull.?ups?|chin.?ups?|\bdips\b|push.?ups?/i.test(e.name))) }));
    t.updatedAt = Date.now();
    await saveStrength((doc) => {
      doc.templates ||= [];
      const i = doc.templates.findIndex((x) => x.id === t.id);
      if (i >= 0) doc.templates[i] = t; else doc.templates.push(t);
    });
    S.tplDraft = null;
    toast('Schema bewaard');
    location.hash = `#/template/${t.id}`;
  },
  async 'delete-template'() {
    if (!confirm('Dit schema verwijderen? Je gelogde trainingen blijven bewaard.')) return;
    const id = S.tplDraft.id;
    await saveStrength((doc) => { const t = (doc.templates || []).find((x) => x.id === id); if (t) { t.deleted = true; t.updatedAt = Date.now(); } });
    S.tplDraft = null;
    location.hash = '#/training';
  },
  async 'copy-template'(el) {
    const t = activeTemplates(S.strength).find((x) => x.id === el.dataset.id);
    if (!t) return;
    const lines = [t.name, ...t.exercises.map((e) => {
      const c = currentSet(S.strength, e.name, S.settings) || e;
      const w = Number(c.weight || 0).toLocaleString('nl-NL', { maximumFractionDigits: 2 });
      return `${e.name} ${c.bw ? (c.weight ? `+${w}kg` : '') : `${w}kg`}${c.sets ? ` ${c.sets} sets` : ''}${c.reps ? ` ${c.reps} reps` : ''}`.replace(/\s+/g, ' ').trim();
    })];
    try { await navigator.clipboard.writeText(lines.join('\n')); toast('Gekopieerd — plak in Notities'); } catch { prompt('Kopieer deze tekst:', lines.join('\n')); }
  },
  parse() {
    const text = document.getElementById('notes').value;
    const result = parseNotes(text);
    const mode = result.sessions.some((s) => s.date) ? 'sessions' : 'templates';
    S.importDraft = { text, result, mode };
    render();
    setTimeout(() => document.querySelector('.section-title')?.scrollIntoView({ behavior: 'smooth' }), 50);
  },
  'imp-mode'(el) {
    const d = S.importDraft;
    d.result.sessions.forEach((s, i) => {
      const n = document.querySelector(`[data-imp-name="${i}"]`)?.value.trim();
      const dt = document.querySelector(`[data-imp-date="${i}"]`)?.value;
      if (n) s.name = n;
      if (dt) s.date = dt;
    });
    d.mode = el.dataset.v;
    render();
  },
  async 'do-import'() {
    const draft = S.importDraft;
    const tplMode = draft.mode === 'templates';
    const chosen = [];
    draft.result.sessions.forEach((s, i) => {
      const cb = document.querySelector(`[data-imp="${i}"]`);
      const name = document.querySelector(`[data-imp-name="${i}"]`)?.value.trim();
      const date = document.querySelector(`[data-imp-date="${i}"]`)?.value;
      if (cb?.checked) chosen.push({ ...s, name: name || s.name, date: date || s.date });
    });
    if (!chosen.length) { toast('Niets geselecteerd'); return; }
    const now = Date.now();
    const strip = (e) => ({ name: e.name, weight: e.weight ?? 0, reps: e.reps ?? null, sets: e.sets ?? null, bw: !!e.bw, note: e.note || '' });
    if (tplMode) {
      const logIt = document.getElementById('imp-log')?.checked;
      const logDate = document.getElementById('imp-log-date')?.value || today();
      const toLog = logIt ? chosen.filter((s) => (templateDiff(s) || []).some((c) => ['up', 'down', 'same'].includes(c.kind))) : [];
      const exists = new Set(S.strength.sessions.filter((x) => !x.deleted).map((x) => `${x.date}|${(x.name || '').toLowerCase()}`));
      await saveStrength((doc) => {
        toLog.forEach((s, k) => { if (!exists.has(`${logDate}|${s.name.toLowerCase()}`)) doc.sessions.push({ id: uid(), date: logDate, name: s.name, exercises: s.exercises.map(strip), createdAt: now + 100 + k, updatedAt: now + 100 + k, fromNotes: true }); });
        doc.templates ||= [];
        chosen.forEach((s, k) => {
          const ex = doc.templates.find((t) => !t.deleted && t.name.trim().toLowerCase() === s.name.trim().toLowerCase());
          const exercises = s.exercises.map(({ note, ...e }) => strip(e));
          if (ex) { ex.exercises = exercises; ex.updatedAt = now + k; } else doc.templates.push({ id: uid(), name: s.name, exercises, order: doc.templates.length + k, updatedAt: now + k });
        });
      });
      S.importDraft = null;
      toast(`${chosen.length} schema's opgeslagen${toLog.length ? ` · ${toLog.length} training${toLog.length === 1 ? '' : 'en'} gelogd` : ''}`);
      location.hash = '#/training';
      return;
    }
    const missing = chosen.filter((s) => !s.date);
    if (missing.length) { toast(`${missing.length} training(en) zonder datum`); return; }
    await saveStrength((doc) => {
      chosen.forEach((s, k) => doc.sessions.push({ id: uid(), date: s.date, name: s.name, exercises: s.exercises.map(strip), createdAt: now + k, updatedAt: now + k }));
    });
    S.importDraft = null;
    toast(`${chosen.length} trainingen geïmporteerd`);
    location.hash = '#/training';
  },
};

// ---------------------------------------------------------------- gebeurtenissen

document.addEventListener('click', (ev) => {
  const sheetBtn = ev.target.closest('[data-sheet]');
  if (sheetBtn) { ev.preventDefault(); openSheetFor(sheetBtn.dataset.sheet); return; }
  const go = ev.target.closest('[data-go]');
  const back = ev.target.closest('[data-back]');
  const act = ev.target.closest('[data-act]');
  if (act && HAPTIC_ACTS.has(act.dataset.act)) haptic();
  if (ev.target.closest('.tabbar a[data-tab]')) haptic();
  if (act && act.tagName !== 'SELECT' && act.tagName !== 'INPUT') {
    const fn = actions[act.dataset.act];
    if (fn) { ev.preventDefault(); fn(act); return; }
  }
  if (back) { ev.preventDefault(); location.hash = back.dataset.back; return; }
  if (go) { ev.preventDefault(); closeSheet(true); if (location.hash === go.dataset.go) render(); else location.hash = go.dataset.go; }
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.id === 'log-deload') { readDraftFromDom(); saveDraftLS(); render(); toast(el.checked ? 'Deload aan: je topsets en PR\'s blijven staan' : 'Deload uit'); return; }
  if (el.dataset.set) {
    const k = el.dataset.set;
    let v = el.value;
    if (k.startsWith('goal.')) {
      const n = Number(String(v).replace(',', '.'));
      if (!isFinite(n) || n < 0) return;
      await saveSettings({ goals: { ...S.settings.goals, [k.slice(5)]: clamp(Math.round(n), 0, 7) } });
      render();
      return;
    }
    if (k === 'restSec') { const n = Number(v); await saveSettings(n ? { restSec: n, restTimer: true } : { restTimer: false }); return; }
    if (['bodyweight', 'defaultSets'].includes(k)) v = v === '' ? null : Number(v);
    if (k === 'defaultSets' && v != null) v = clamp(Math.round(v), 1, 10);
    await saveSettings({ [k]: v });
    if (k === 'theme' || k === 'style') render();
    return;
  }
  if (el.dataset.act === 'map-ex') {
    const key = el.dataset.key;
    await saveStrength((doc) => { doc.exerciseMap = { ...(doc.exerciseMap || {}), [key]: el.value }; doc.mapUpdatedAt = Date.now(); });
    render();
    toast('Indeling bijgewerkt');
    return;
  }
  if (el.dataset.act === 'import-backup' && el.files?.[0]) {
    try {
      const data = JSON.parse(await el.files[0].text());
      if (!['pulse', 'pulse-strength', 'topset'].includes(data.app)) throw new Error('geen Topset- of Pulse-back-up');
      if (hasData() && !confirm(`Back-up van ${data.exportedAt?.slice(0, 10) || '?'} samenvoegen met je huidige log?`)) return;
      await afterImport(await importData(data));
    } catch (e) { toast('Terugzetten mislukt: ' + e.message); }
  }
});

document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.id === 'log-rpe') {
    el.classList.remove('unset');
    const v = document.querySelector('[data-lrpe-v]'); const l = document.querySelector('[data-lrpe-l]');
    if (v) v.textContent = el.value; if (l) l.textContent = RPE_LABELS[Number(el.value)];
  }
  if (S.editDraft && el.closest('.content') && parseRoute().name === 'log') setTimeout(readDraftFromDom, 0);
  if ((el.dataset?.f === 'weight' || el.dataset?.f === 'reps') && el.closest('.ex-edit.chk')) {
    const row = el.closest('.ex-edit.chk');
    if (row.dataset.done !== '1') {
      row.dataset.done = '1'; row.classList.remove('off');
      const ck = row.querySelector('.ck'); ck.classList.add('on'); ck.innerHTML = I.check;
    }
  }
  if (el.dataset?.f === 'name' && !el.closest('.tpl')) {
    const row = el.closest('.ex-edit');
    const last = lastSet(el.value);
    if (row) {
      row.querySelector('[data-f="weight"]').placeholder = last ? num(last.weight, 1) : 'kg';
      row.querySelector('[data-f="reps"]').placeholder = last ? last.reps : 'reps';
    }
  }
});

window.addEventListener('hashchange', () => {
  const r = parseRoute();
  if (r.name !== 'log') S.editDraft = null;
  if (r.name !== 'template-edit') S.tplDraft = null;
  render();
});

// ---------------------------------------------------------------- start

async function boot() {
  titleUpdate = enableCollapsingTitle();
  enableEdgeBack();
  enableLongPress('[data-go^="#/session/"], [data-go^="#/template/"], [data-go^="#/exercise/"]', contextItems);
  await loadAll();
  store.persist();
  render();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // Nieuwe versie: herladen, maar nooit midden in het invullen van een training.
      if (reloaded || ['log', 'template-edit', 'import'].includes(parseRoute().name)) return;
      reloaded = true; location.reload();
    });
  }
}

boot().catch((e) => {
  console.error(e);
  app.innerHTML = `<div class="card" style="margin-top:40px"><h2>Er ging iets mis</h2><pre class="raw">${esc(e.stack || e.message)}</pre></div>`;
});
