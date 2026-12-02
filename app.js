'use strict';

/* ============================================================
   The Long Game — personal workout plan, timers and tracking.
   The plan itself lives in plan.json; this file never hard-codes
   exercises, so the plan can be swapped without touching code.
   Everything logged is saved on this phone only (localStorage).
   ============================================================ */

const APP_VERSION = '1.1.0';
const STORE_KEY = 'longgame.v1';
const DEFAULT_SETTINGS = { keepAwake: true, sound: true, vibrate: true, walkTarget: 15, dumbbells: [10, 20] };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WALK_MAX = 30;

const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

/* ---------------- Dates (all local time) ---------------- */

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => ymd(new Date());
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const dayIdx = (s) => (parseYmd(s).getDay() + 6) % 7; // Mon = 0
const mondayOf = (s) => addDays(s, -dayIdx(s));
const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
const niceDate = (s) => parseYmd(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const shortDate = (s) => parseYmd(s).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' });
const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseYmd(s));

/* ---------------- Storage ---------------- */

// [key, label, unit, group]
const ENTRY_FIELDS = [
  ['bodyWeight', 'Body weight', 'lb', 'main'], ['waist', 'Waist', 'in', 'main'],
  ['chest', 'Chest', 'in', 'biweekly'], ['shoulders', 'Shoulders', 'in', 'biweekly'], ['upperArm', 'Upper arm', 'in', 'biweekly'],
  ['steps', 'Avg daily steps', '', 'week'], ['sleep', 'Avg sleep', 'hrs', 'week'], ['energy', 'Energy (1–5)', '', 'week'],
];

let state = load();
let plan = null;
let tab = 'today';

function blank() {
  return { startDate: null, settings: { ...DEFAULT_SETTINGS, dumbbells: [...DEFAULT_SETTINGS.dumbbells] }, sessions: [], entries: [], assignments: [], active: null };
}

function load() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORE_KEY);
    if (raw) return sanitize(JSON.parse(raw));
  } catch (e) {
    // Never silently throw the log away: park an unreadable copy where it can be recovered.
    try { if (raw) localStorage.setItem(STORE_KEY + '.unreadable', raw); } catch (e2) { /* ignore */ }
  }
  return blank();
}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { toast('Could not save — phone storage may be full'); }
}

if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

function sanitize(d) {
  const out = blank();
  if (!d || typeof d !== 'object') return out;
  if (isYmd(d.startDate)) out.startDate = d.startDate;
  const s = d.settings && typeof d.settings === 'object' ? d.settings : {};
  for (const k of ['keepAwake', 'sound', 'vibrate']) if (typeof s[k] === 'boolean') out.settings[k] = s[k];
  if (Number.isFinite(s.walkTarget)) out.settings.walkTarget = clamp(Math.round(s.walkTarget), 5, 120);
  if (Array.isArray(s.dumbbells)) {
    const w = [...new Set(s.dumbbells.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 500))].sort((a, b) => a - b);
    if (w.length) out.settings.dumbbells = w;
  }
  for (const x of Array.isArray(d.sessions) ? d.sessions : []) {
    if (!x || !isYmd(x.date) || typeof x.workoutId !== 'string') continue;
    out.sessions.push({
      id: typeof x.id === 'string' ? x.id : uid(),
      date: x.date, workoutId: x.workoutId,
      name: typeof x.name === 'string' ? x.name.slice(0, 80) : '',
      status: x.status === 'skipped' ? 'skipped' : 'done',
      short: !!x.short,
      start: Number(x.start) || null, end: Number(x.end) || null,
      difficulty: ['easy', 'right', 'hard'].includes(x.difficulty) ? x.difficulty : null,
      notes: typeof x.notes === 'string' ? x.notes.slice(0, 1000) : '',
      sets: (Array.isArray(x.sets) ? x.sets : []).filter((t) => t && typeof t.ex === 'string').map((t) => ({
        ex: t.ex, set: parseInt(t.set, 10) || 1,
        weight: num(t.weight) || 0, reps: num(t.reps), secs: num(t.secs),
      })),
      walk: x.walk && typeof x.walk === 'object' ? { minutes: num(x.walk.minutes), miles: num(x.walk.miles) } : null,
    });
  }
  for (const e of Array.isArray(d.entries) ? d.entries : []) {
    if (!e || !isYmd(e.date)) continue;
    const o = { id: typeof e.id === 'string' ? e.id : uid(), date: e.date, notes: typeof e.notes === 'string' ? e.notes.slice(0, 1000) : '' };
    for (const k of ENTRY_FIELDS.map((f) => f[0])) o[k] = num(e[k]);
    out.entries.push(o);
  }
  for (const r of Array.isArray(d.assignments) ? d.assignments : []) {
    const c = cleanAssignment(r, true);
    if (c.a) out.assignments.push(c.a);
  }
  if (d.active && typeof d.active === 'object' && typeof d.active.workoutId === 'string' && isYmd(d.active.date)) {
    out.active = {
      id: d.active.id || uid(), workoutId: d.active.workoutId, date: d.active.date, short: !!d.active.short,
      start: Number(d.active.start) || Date.now(), idx: Math.max(0, parseInt(d.active.idx, 10) || 0),
      log: d.active.log && typeof d.active.log === 'object' ? d.active.log : {},
      walk: d.active.walk && typeof d.active.walk === 'object' ? d.active.walk : {},
      difficulty: d.active.difficulty || null, notes: typeof d.active.notes === 'string' ? d.active.notes : '',
    };
  }
  return out;
}

/* ---------------- Plan helpers ---------------- */

const WALK_EX = 'neighborhood-walk';
const isAsg = (id) => String(id).startsWith('asg:');
function ex(id) {
  let e = plan.exercises.find((x) => x.id === id);
  for (let i = state.assignments.length - 1; i >= 0 && !e; i--) e = state.assignments[i].exercises.find((x) => x.id === id);
  return e || { id, name: String(id).replace(/^c-/, '').replace(/-/g, ' '), steps: [], formCues: [], commonMistakes: [] };
}
function workout(id) {
  if (!isAsg(id)) return plan.workouts.find((w) => w.id === id);
  const a = state.assignments.find((x) => 'asg:' + x.id === id);
  return a ? { id, name: a.name, estMinutes: a.estMinutes, note: a.note, date: a.date, warmup: a.warmup, main: a.main, cooldown: a.cooldown } : undefined;
}
const isWalkItem = (it) => it.exerciseId === WALK_EX;
const isWalk = (id) => { const w = workout(id); return !!w && w.main.some(isWalkItem); };
const sName = (s) => s.name || wName(s.workoutId);
// The newest workout added for a given date takes the place of the scheduled one.
const assignmentFor = (date) => [...state.assignments].reverse().find((a) => a.date === date);
const schedFor = (date) => plan.schedule.find((s) => s.day === DAYS[dayIdx(date)]) || { workoutId: 'rest' };
const shortName = (id) => (id === 'rest' ? 'Rest' : isWalk(id) ? 'Walk' : id);
const wName = (id) => (workout(id) ? workout(id).name : id === 'rest' ? 'Rest day' : isAsg(id) ? 'Added workout' : id);

function programWeek(date = today()) {
  if (!state.startDate) return 1;
  return Math.floor(daysBetween(mondayOf(state.startDate), mondayOf(date)) / 7) + 1;
}
function phaseFor(week) {
  return plan.program.phases.find((p) => week >= p.weeks[0] && week <= p.weeks[1]) || null;
}

// "8-12", "10-15 each arm", "8 each leg", "15-30 seconds"
function parseReps(str) {
  const s = String(str || '');
  const n = (s.match(/\d+/g) || []).map(Number);
  const lo = n[0] || 0, hi = n[1] || lo;
  const unit = /second/i.test(s) ? 'sec' : /minute/i.test(s) ? 'min' : 'reps';
  const per = (s.match(/each \w+/i) || [''])[0];
  return { lo, hi, unit, per };
}
// "2 minutes", "30 seconds each direction", "10 repetitions"
function parseDur(str) {
  const s = String(str || '');
  const m = s.match(/(\d+)\s*(second|minute)/i);
  if (!m) return null;
  const secs = Number(m[1]) * (/minute/i.test(m[2]) ? 60 : 1);
  const side = (s.match(/each (\w+)/i) || [])[1] || '';
  return { secs, sides: side ? 2 : 1, side };
}
const loadLb = (str) => { const m = String(str || '').match(/(\d+)\s*lb/i); return m ? Number(m[1]) : 0; };
const fmtClock = (secs) => { secs = Math.max(0, Math.round(secs)); return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`; };

function buildSteps(workoutId, short) {
  const w = workout(workoutId);
  const steps = [];
  if (!w) return steps;
  const warm = short ? w.warmup.slice(0, 1) : w.warmup;
  warm.forEach((it) => steps.push({ kind: 'timed', part: 'Warm-up', exId: it.exerciseId, text: it.duration, dur: parseDur(it.duration) }));
  w.main.forEach((it, i) => {
    if (isWalkItem(it)) {
      const r = parseReps(it.reps);
      steps.push({ kind: 'walk', part: 'Walk', exId: it.exerciseId, item: it, minutes: isAsg(workoutId) && r.unit === 'min' && r.lo ? r.lo : null });
      return;
    }
    const sets = short ? 1 : it.sets;
    for (let n = 1; n <= sets; n++) {
      const r = parseReps(it.reps);
      if (r.unit === 'min') { r.lo *= 60; r.hi *= 60; r.unit = 'sec'; } // timed sets are logged in seconds
      steps.push({ kind: 'set', part: `Exercise ${i + 1} of ${w.main.length}`, exId: it.exerciseId, item: it, set: n, of: sets, r });
    }
  });
  if (!short) w.cooldown.forEach((it) => steps.push({ kind: 'timed', part: 'Cool-down', exId: it.exerciseId, text: it.duration, dur: parseDur(it.duration) }));
  return steps;
}

/* ---------------- Queries over the log ---------------- */

const doneSessions = () => state.sessions.filter((s) => s.status === 'done');
const sessionsOn = (date) => state.sessions.filter((s) => s.date === date);

function weekStats(monday) {
  const end = addDays(monday, 6);
  const list = doneSessions().filter((s) => s.date >= monday && s.date <= end);
  const walks = list.filter((s) => s.walk);
  return {
    strength: list.length - walks.length, walks: walks.length,
    minutes: Math.round(walks.reduce((t, s) => t + ((s.walk && s.walk.minutes) || 0), 0)),
  };
}
function weekTargets() {
  const ids = plan.schedule.map((s) => s.workoutId).filter((id) => id !== 'rest');
  const walks = ids.filter(isWalk).length;
  return { strength: ids.length - walks, walks };
}
function dayStatus(date) {
  const sch = schedFor(date);
  const list = sessionsOn(date);
  if (list.some((s) => s.status === 'done')) return 'done';
  if (sch.workoutId === 'rest') return 'rest';
  if (list.some((s) => s.status === 'skipped')) return 'skipped';
  if (date < today() && state.startDate && date >= state.startDate) return 'missed';
  return 'upcoming';
}
function lastSetFor(exId, setNo) {
  for (let i = state.sessions.length - 1; i >= 0; i--) {
    const hit = state.sessions[i].sets.find((t) => t.ex === exId && t.set === setNo) || state.sessions[i].sets.find((t) => t.ex === exId);
    if (hit) return hit;
  }
  return null;
}
// Did every planned set hit the top of its range last time this workout was done in full?
function readyToProgress(workoutId, item) {
  const prev = [...doneSessions()].reverse().find((s) => s.workoutId === workoutId && !s.short);
  if (!prev) return false;
  const r = parseReps(item.reps);
  const sets = prev.sets.filter((t) => t.ex === item.exerciseId);
  if (sets.length < item.sets || !r.hi) return false;
  return sets.every((t) => (r.unit === 'sec' ? t.secs : t.reps) >= r.hi);
}
function bests(sessions = doneSessions()) {
  const out = {};
  for (const s of sessions) {
    for (const t of s.sets) {
      const b = out[t.ex] || (out[t.ex] = { weight: 0, reps: 0, secs: 0 });
      if (t.secs) { if (t.secs > b.secs) b.secs = t.secs; }
      else if (t.reps && (t.weight > b.weight || (t.weight === b.weight && t.reps > b.reps))) { b.weight = t.weight; b.reps = t.reps; }
    }
    if (s.walk && s.walk.minutes) {
      const b = out._walk || (out._walk = { minutes: 0 });
      if (s.walk.minutes > b.minutes) b.minutes = s.walk.minutes;
    }
  }
  return out;
}
function bestText(id, b) {
  if (id === '_walk') return `${b.minutes} min`;
  if (b.secs) return `${b.secs} sec`;
  return `${b.reps} reps${b.weight ? ` @ ${b.weight} lb` : ''}`;
}

/* ---------------- Sound, vibration, wake lock ---------------- */

let audioCtx = null;
function primeAudio() {
  if (audioCtx || !state.settings.sound) return;
  try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* no audio */ }
}
function beep(times = 1) {
  if (state.settings.vibrate && navigator.vibrate) navigator.vibrate(times > 1 ? [200, 120, 200, 120, 400] : 250);
  if (!state.settings.sound || !audioCtx) return;
  try {
    if (audioCtx.state === 'suspended') audioCtx.resume();
    for (let i = 0; i < times; i++) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      const t = audioCtx.currentTime + i * 0.28;
      o.frequency.value = i === times - 1 && times > 1 ? 1175 : 880;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g).connect(audioCtx.destination);
      o.start(t); o.stop(t + 0.25);
    }
  } catch (e) { /* ignore */ }
}

let wakeLock = null;
async function setAwake(on) {
  try {
    if (on && state.settings.keepAwake && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && playerOpen) setAwake(true);
});

/* ---------------- Layers: modal + player, with Android back ---------------- */

let modalOpen = false, playerOpen = false;
// One browser-history entry per open layer, so Android's back button closes the top one.
// History changes are batched to the end of the current tap, so "close this, open that"
// never races a pending back-navigation.
let depth = 0, ignorePop = 0, syncQueued = false;

function queueSync() {
  if (syncQueued) return;
  syncQueued = true;
  setTimeout(syncHistory, 0);
}
function syncHistory() {
  syncQueued = false;
  if (ignorePop > 0) return; // a back-navigation is still landing; popstate will re-run this
  const want = (playerOpen ? 1 : 0) + (modalOpen ? 1 : 0);
  while (depth < want) { depth++; history.pushState({ lg: depth }, ''); }
  if (depth > want) { const n = depth - want; depth = want; ignorePop++; history.go(-n); }
}

function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="modal-card">${html}</div>`;
  m.classList.remove('hidden');
  modalOpen = true; queueSync();
}
function closeModal() {
  if (!modalOpen) return;
  modalOpen = false; $('#modal').classList.add('hidden'); $('#modal').innerHTML = '';
  queueSync();
}

function showPlayer() {
  $('#player').classList.remove('hidden');
  playerOpen = true; queueSync();
  setAwake(true);
  renderPlayer();
}
function closePlayer() {
  if (!playerOpen) return;
  playerOpen = false; timer = null;
  $('#player').classList.add('hidden'); $('#player').innerHTML = '';
  setAwake(false); render(); queueSync();
}

// Each entry we push records how many layers deep it is, so after any back-navigation the
// entry we landed on tells us the truth, however taps and navigations were interleaved.
const landedDepth = () => (history.state && history.state.lg) || 0;
window.addEventListener('popstate', () => {
  depth = landedDepth();
  if (ignorePop > 0) { ignorePop--; queueSync(); return; }
  if (modalOpen) closeModal();
  else if (playerOpen) { readWalkInputs(); save(); closePlayer(); }
  queueSync();
});

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2800);
}

/* ---------------- Main views ---------------- */

function setTab(t) {
  tab = t;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  render();
  $('#view').scrollTop = 0;
}

function render() {
  if (!plan) return;
  const v = $('#view');
  if (tab === 'today') { $('#title').textContent = 'Today'; v.innerHTML = viewToday(); }
  else if (tab === 'plan') { $('#title').textContent = 'Plan'; v.innerHTML = viewPlan(); }
  else { $('#title').textContent = 'Progress'; v.innerHTML = viewProgress(); }
  $('#top-extra').textContent = tab === 'today' ? niceDate(today()) : '';
}

function viewToday() {
  const t = today();
  const week = programWeek(t);
  const ph = phaseFor(week);
  const sch = schedFor(t);
  const asg = assignmentFor(t);
  const w = asg ? workout('asg:' + asg.id) : workout(sch.workoutId);
  const todays = sessionsOn(t);
  const done = todays.filter((s) => s.status === 'done');
  const skipped = todays.some((s) => s.status === 'skipped');
  const a = state.active;
  let h = '';

  const len = plan.program.lengthWeeks;
  h += `<div class="phase"><span><b>${week > len ? `Week ${week}` : `Week ${week} of ${len}`}</b>${ph ? ` · ${esc(ph.name)}` : ''}</span><span>${esc(plan.program.name)}</span></div>`;
  if (week > len) {
    h += `<div class="banner tip"><span>You've finished the ${len}-week block. The schedule keeps running — a good time to review your results and plan the next phase.</span></div>`;
  }

  // 1. What am I supposed to do today?
  if (a) {
    const steps = buildSteps(a.workoutId, a.short);
    h += `<div class="card hero"><div class="kicker">In progress</div><h2>${esc(wName(a.workoutId))}</h2>
      <div class="meta">Step ${Math.min(a.idx + 1, steps.length)} of ${steps.length}${a.short ? ' · short version' : ''}</div>
      <div class="stack"><button class="btn primary big block" data-act="resume">Resume workout</button>
      <button class="btn danger block" data-act="discard">Discard this session</button></div></div>`;
  } else if (done.length) {
    const s = done[done.length - 1];
    h += `<div class="card hero done"><span class="done-pill">✓ Done today</span><h2>${esc(sName(s))}</h2>
      <div class="meta">${esc(sessionLine(s))}</div>
      <button class="btn block" data-act="pick">Do another session</button></div>`;
  } else if (!w) {
    h += `<div class="card hero done"><div class="kicker">Today</div><h2>Rest day</h2>
      <p>${esc(plan.nonWorkout.restDayGuidance)}</p>
      <button class="btn block" data-act="pick">Do an optional session</button></div>`;
  } else {
    const mins = workoutMinutes(w);
    const meta = [mins ? `About ${mins} min` : '', !asg && sch.timeOfDay ? sch.timeOfDay : ''].filter(Boolean).join(' · ');
    h += `<div class="card hero">${skipped ? '<span class="skip-pill">Skipped</span>' : `<div class="kicker">${asg ? 'Added for today' : 'Today'}</div>`}
      <h2>${esc(w.name)}</h2>
      <div class="meta">${esc(meta)}</div>${asg && asg.note ? `<p>${esc(asg.note)}</p>` : ''}
      <div class="stack">
        <button class="btn primary big block" data-act="start" data-id="${esc(w.id)}">Start today's workout</button>
        <div class="btn-row">
          <button class="btn" data-act="start-short" data-id="${esc(w.id)}">Short on time</button>
          ${skipped ? '' : '<button class="btn" data-act="skip" data-id="' + esc(w.id) + '">Skip today</button>'}
        </div>
      </div></div>`;
  }

  if (!a) h += '<button class="btn block" data-act="assign" style="margin-bottom:12px">Add a workout</button>';

  // This week
  const mon = mondayOf(t);
  h += '<div class="section-label">This week</div><div class="card"><div class="week">';
  let missed = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    const st = dayStatus(d);
    if (st === 'missed') missed++;
    const mark = { done: '✓', missed: '✕', skipped: '–', rest: '·', upcoming: '' }[st];
    h += `<div class="day ${st}${d === t ? ' today' : ''}"><div class="dn">${DAYS[i]}</div><div class="dw">${esc(shortName(schedFor(d).workoutId))}</div><div class="ds">${mark}</div></div>`;
  }
  h += '</div></div>';
  if (missed) h += `<div class="banner"><span>Missed a session this week? That's fine — pick up with today's plan. Don't double up to make up for it.</span></div>`;

  // 2. How am I progressing?
  const ws = weekStats(mon), wt = weekTargets();
  h += `<div class="section-label">How it's going</div><div class="card"><div class="stat-row">
    <div class="stat"><b>${ws.strength}/${wt.strength}</b><span>Strength</span></div>
    <div class="stat"><b>${ws.walks}/${wt.walks}</b><span>Walks</span></div>
    <div class="stat"><b>${ws.minutes}</b><span>Walk min</span></div></div>`;
  const wk = weeklyAvg('bodyWeight');
  if (wk.length) {
    const first = wk[0].v, last = wk[wk.length - 1].v, diff = Math.round((last - first) * 10) / 10;
    h += `<p style="margin-top:12px">Weight (weekly average): <b style="color:var(--text)">${last} lb</b>${wk.length > 1 ? ` · ${diff > 0 ? '+' : ''}${diff} lb since you started logging` : ''}</p>`;
  } else {
    h += `<p style="margin-top:12px">No weigh-ins yet. <a href="#" data-act="checkin">Add a check-in</a> to start your trend.</p>`;
  }
  h += '</div>';

  // 3. What's coming up next?
  let next = null;
  for (let i = 1; i <= 7 && !next; i++) {
    const d = addDays(t, i);
    const s = schedFor(d);
    if (s.workoutId !== 'rest') next = { d, s };
  }
  if (next) {
    h += `<div class="section-label">Coming up</div><div class="row"><div class="main"><div class="name">${esc(wName(next.s.workoutId))}</div>
      <div class="sub">${esc(niceDate(next.d))}${next.s.timeOfDay ? ` · ${esc(next.s.timeOfDay)}` : ''}</div></div></div>`;
  }
  h += `<p class="tiny">${esc(plan.nonWorkout.programPhilosophy || '')}</p>`;
  return h;
}

function sessionLine(s) {
  if (s.status === 'skipped') return 'Skipped';
  const bits = [];
  if (s.walk && s.walk.minutes) bits.push(`${s.walk.minutes} min${s.walk.miles ? `, ${s.walk.miles} mi` : ''}`);
  if (s.sets.length) bits.push(`${s.sets.length} sets`);
  if (s.short) bits.push('short version');
  if (s.difficulty) bits.push({ easy: 'felt easy', right: 'felt about right', hard: 'felt hard' }[s.difficulty]);
  return bits.join(' · ') || 'Completed';
}

function viewPlan() {
  const p = plan.program;
  let h = '<div class="section-label">Weekly schedule</div><div class="list">';
  for (const s of plan.schedule) {
    h += `<div class="row"><div class="tag">${esc(s.day)}</div><div class="main"><div class="name">${esc(wName(s.workoutId))}</div>
      ${s.timeOfDay ? `<div class="sub">${esc(s.timeOfDay)}</div>` : ''}</div></div>`;
  }
  h += '</div>';
  const asgs = [...state.assignments].sort((x, y) => y.date.localeCompare(x.date) || y.addedAt - x.addedAt).slice(0, 12);
  h += '<div class="section-label">Added workouts</div><div class="list">';
  h += asgs.map((x) => `<button class="row" data-act="preview" data-id="asg:${esc(x.id)}"><div class="main"><div class="name">${esc(x.name)}</div>
      <div class="sub">${esc(niceDate(x.date))} · ${x.main.length} exercise${x.main.length > 1 ? 's' : ''}</div></div><span class="chev">›</span></button>`).join('');
  h += '<button class="btn block" data-act="assign">Add a workout</button>';
  h += '</div><div class="section-label">Workouts</div><div class="list">';
  for (const w of plan.workouts) {
    h += `<button class="row" data-act="preview" data-id="${esc(w.id)}"><div class="main"><div class="name">${esc(w.name)}</div>
      <div class="sub">${w.main.length} exercise${w.main.length > 1 ? 's' : ''} · about ${workoutMinutes(w)} min</div></div><span class="chev">›</span></button>`;
  }
  h += '</div><div class="section-label">The program</div>';
  h += `<details class="card"><summary>Goal and phases</summary><div class="inner"><p>${esc(p.goal)}</p>
    ${p.phases.map((f) => `<p><b style="color:var(--text)">Weeks ${f.weeks[0]}–${f.weeks[1]}: ${esc(f.name)}.</b> ${esc(f.focus)}</p>`).join('')}</div></details>`;
  h += `<details class="card"><summary>How to progress</summary><div class="inner"><ul>${p.progressionRules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
    <p><b style="color:var(--text)">If you're worn down:</b> ${esc(p.deloadRule)}</p></div></details>`;
  if (p.safetyNotes) h += `<details class="card"><summary>Safety</summary><div class="inner"><ul>${p.safetyNotes.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div></details>`;
  const nw = plan.nonWorkout, nn = nw.nutritionNotes;
  h += `<details class="card"><summary>Daily habits</summary><div class="inner"><ul>${nw.dailyHabits.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div></details>`;
  if (nn && typeof nn === 'object') {
    const pr = nn.proteinTargetGramsPerDay;
    h += `<details class="card"><summary>Nutrition notes</summary><div class="inner"><p>${esc(nn.approach)}</p>
      ${pr ? `<p>Protein: ${pr.minimum}–${pr.maximum} g a day.</p>` : ''}<p>Pace: ${esc(nn.weightLossPace)}</p>
      <ul>${(nn.guidelines || []).map((r) => `<li>${esc(r)}</li>`).join('')}</ul><p>${esc(nn.medicalNote || '')}</p></div></details>`;
  } else if (nn) h += `<details class="card"><summary>Nutrition notes</summary><div class="inner"><p>${esc(nn)}</p></div></details>`;
  h += `<details class="card"><summary>Rest days</summary><div class="inner"><p>${esc(nw.restDayGuidance)}</p></div></details>`;
  h += '<div class="section-label">Exercise library</div><div class="list">';
  for (const e of [...plan.exercises].sort((a, b) => a.name.localeCompare(b.name))) {
    h += `<button class="row" data-act="howto" data-id="${esc(e.id)}"><div class="main"><div class="name">${esc(e.name)}</div>
      <div class="sub">${esc((e.muscles || []).join(', '))}</div></div><span class="chev">›</span></button>`;
  }
  return h + '</div>';
}

function weeklyAvg(key) {
  const groups = {};
  for (const e of state.entries) if (e[key] != null) (groups[mondayOf(e.date)] = groups[mondayOf(e.date)] || []).push(e[key]);
  return Object.keys(groups).sort().map((m) => ({ label: shortDate(m), v: Math.round((groups[m].reduce((a, b) => a + b, 0) / groups[m].length) * 10) / 10 }));
}

function lineChart(pts, goal) {
  const W = 340, H = 150, L = 36, R = 12, T = 14, B = 24;
  const vals = pts.map((p) => p.v).concat(goal != null ? [goal] : []);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(1, (hi - lo) * 0.15); lo -= pad; hi += pad;
  const x = (i) => (pts.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (pts.length - 1));
  const y = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  for (const v of [lo + pad, hi - pad]) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v * 10) / 10}</text>`;
  if (goal != null) s += `<line class="goal" x1="${L}" x2="${W - R}" y1="${y(goal)}" y2="${y(goal)}"/>`;
  if (pts.length > 1) s += `<polyline class="ln" points="${pts.map((p, i) => `${x(i)},${y(p.v)}`).join(' ')}"/>`;
  const every = Math.ceil(pts.length / 6);
  pts.forEach((p, i) => {
    s += `<circle class="dot" cx="${x(i)}" cy="${y(p.v)}" r="4"/>`;
    if (i % every === 0 || i === pts.length - 1) s += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(p.label)}</text>`;
  });
  return s + '</svg>';
}
function barChart(pts) {
  const W = 340, H = 140, L = 8, R = 8, T = 18, B = 24;
  const hi = Math.max(1, ...pts.map((p) => p.v));
  const bw = (W - L - R) / pts.length;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  pts.forEach((p, i) => {
    const h = ((H - T - B) * p.v) / hi, x = L + i * bw + bw * 0.15;
    s += `<rect class="barf" x="${x}" y="${H - B - h}" width="${bw * 0.7}" height="${Math.max(h, 1)}" rx="4"/>`;
    s += `<text class="val" x="${x + bw * 0.35}" y="${H - B - h - 5}" text-anchor="middle">${p.v || ''}</text>`;
    s += `<text x="${x + bw * 0.35}" y="${H - 6}" text-anchor="middle">${esc(p.label)}</text>`;
  });
  return s + '</svg>';
}

function viewProgress() {
  let h = '<button class="btn primary block" data-act="checkin" style="margin-bottom:12px">Add a check-in</button>';
  const milestone = plan.program.startingStats && plan.program.startingStats.initialMilestoneWeightLb;
  const wt = weeklyAvg('bodyWeight');
  h += '<div class="card"><h3>Body weight</h3>';
  h += wt.length ? `<p>Weekly averages, so day-to-day swings don't mislead.${milestone ? ` Dashed line: first reassessment point (${milestone} lb), not a finish line.` : ''}</p>${lineChart(wt, milestone)}`
    : '<p>Add a check-in with your weight to start the chart. Weekly averages are shown, not single days.</p>';
  h += '</div>';
  const waist = weeklyAvg('waist');
  h += `<div class="card"><h3>Waist</h3>${waist.length ? lineChart(waist) : '<p>No waist measurements yet.</p>'}</div>`;

  const mon = mondayOf(today());
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const m = addDays(mon, -7 * i);
    if (state.startDate && m < mondayOf(state.startDate) && !weekStats(m).minutes) continue;
    weeks.push({ m, ...weekStats(m) });
  }
  h += `<div class="card"><h3>Walking minutes per week</h3>${weeks.some((w) => w.minutes) ? barChart(weeks.map((w) => ({ label: shortDate(w.m), v: w.minutes }))) : '<p>No walks logged yet.</p>'}</div>`;
  const tg = weekTargets();
  if (weeks.length) {
    h += '<div class="card"><h3>Sessions per week</h3>';
    h += [...weeks].reverse().map((w) => `<p style="margin:0 0 4px">Week of ${shortDate(w.m)}: <b style="color:var(--text)">${w.strength}/${tg.strength}</b> strength · <b style="color:var(--text)">${w.walks}/${tg.walks}</b> walks</p>`).join('');
    h += '</div>';
  }

  const b = bests();
  const ids = Object.keys(b);
  h += '<div class="section-label">Personal bests</div>';
  if (!ids.length) h += '<div class="card"><p>Your best sets, holds and walks will show up here.</p></div>';
  else {
    h += '<div class="list">' + ids.map((id) => `<div class="row"><div class="main"><div class="name">${esc(id === '_walk' ? 'Longest walk' : ex(id).name)}</div></div><b class="pb">${esc(bestText(id, b[id]))}</b></div>`).join('') + '</div>';
  }

  h += '<div class="section-label">History</div>';
  const hist = [...state.sessions].sort((a, b2) => (b2.date + (b2.end || 0)).localeCompare(a.date + (a.end || 0)));
  if (!hist.length) h += '<div class="card"><p>Finished and skipped sessions will be listed here.</p></div>';
  else {
    h += '<div class="list">' + hist.slice(0, 60).map((s) => `<button class="row" data-act="session" data-id="${esc(s.id)}"><div class="main">
      <div class="name">${esc(sName(s))}</div><div class="sub">${esc(niceDate(s.date))} · ${esc(sessionLine(s))}</div></div><span class="chev">›</span></button>`).join('') + '</div>';
  }

  const ents = [...state.entries].sort((a, b2) => b2.date.localeCompare(a.date));
  if (ents.length) {
    h += '<div class="section-label">Check-ins</div><div class="list">' + ents.slice(0, 40).map((e) => {
      const bits = ENTRY_FIELDS.filter((f) => e[f[0]] != null).map((f) => `${f[1].replace(' (1–5)', '')} ${e[f[0]]}${f[2] ? ' ' + f[2] : ''}`);
      return `<button class="row" data-act="checkin" data-id="${esc(e.id)}"><div class="main"><div class="name">${esc(niceDate(e.date))}</div>
        <div class="sub">${esc(bits.join(' · ') || e.notes)}</div></div><span class="chev">›</span></button>`;
    }).join('') + '</div>';
  }
  return h;
}

/* ---------------- Modals ---------------- */

function howtoHtml(e) {
  const list = (arr, tag = 'ul') => (arr && arr.length ? `<${tag}>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</${tag}>` : '');
  return `<h2>${esc(e.name)}</h2><p>${esc(e.equipment || '')}${e.muscles ? ` · ${esc(e.muscles.join(', '))}` : ''}</p>
    <h4>How to do it</h4>${list(e.steps, 'ol')}
    <h4>Form cues</h4>${list(e.formCues)}
    <h4>Common mistakes</h4>${list(e.commonMistakes)}
    ${e.easier ? `<h4>Make it easier</h4><p>${esc(e.easier)}</p>` : ''}
    ${e.harder ? `<h4>Make it harder</h4><p>${esc(e.harder)}</p>` : ''}
    ${e.substitute ? `<h4>Swap it for</h4><p>${esc(e.substitute)}</p>` : ''}
    <div class="stack">
      ${e.videoSearch ? `<a class="btn block" target="_blank" rel="noopener" href="https://www.youtube.com/results?search_query=${encodeURIComponent(e.videoSearch)}">Find a demo video</a>` : ''}
      <button class="btn primary block" data-act="close-modal">Got it</button></div>`;
}

function workoutMinutes(w) {
  const walk = w.main.find(isWalkItem);
  if (!walk) return w.estMinutes || null;
  const r = parseReps(walk.reps);
  return isAsg(w.id) && r.unit === 'min' && r.lo ? r.lo : state.settings.walkTarget;
}

function openPreview(id) {
  const w = workout(id);
  if (!w) return;
  const line = (it) => `<li>${esc(ex(it.exerciseId).name)} — ${it.sets ? (isWalkItem(it) ? workoutMinutes(w) + ' minutes' : `${it.sets} × ${esc(it.reps)}${isAsg(id) && it.startingLoad ? ` · ${esc(it.startingLoad)}` : ''}`) : esc(it.duration)}</li>`;
  const part = (title, arr) => (arr.length ? `<h4>${title}</h4><ul>${arr.map(line).join('')}</ul>` : '');
  openModal(`<h2>${esc(w.name)}</h2>${isAsg(id) ? `<p>Added for ${esc(niceDate(w.date))}${w.note ? ` · ${esc(w.note)}` : ''}</p>` : ''}
    ${part('Warm-up', w.warmup)}${part('Main', w.main)}${part('Cool-down', w.cooldown)}
    <div class="stack"><button class="btn primary block" data-act="start" data-id="${esc(id)}">Start this workout</button>
    <button class="btn block" data-act="start-short" data-id="${esc(id)}">Short version</button>
    ${isAsg(id) ? `<button class="btn danger block" data-act="assign-delete" data-id="${esc(id)}">Remove this workout</button>` : ''}
    <button class="btn block" data-act="close-modal">Close</button></div>`);
}

function openPick() {
  openModal(`<h2>Pick a session</h2><p>Extra sessions are optional. Don't double up to make up for a missed day.</p>
    <div class="stack">${plan.workouts.map((w) => `<button class="btn block" data-act="start" data-id="${esc(w.id)}">${esc(w.name)}</button>`).join('')}
    <button class="btn block" data-act="close-modal">Cancel</button></div>`);
}

function openSession(id) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return;
  const byEx = {};
  s.sets.forEach((t) => (byEx[t.ex] = byEx[t.ex] || []).push(t));
  const rows = Object.keys(byEx).map((k) => `<li><b>${esc(ex(k).name)}:</b> ${byEx[k].map((t) => (t.secs ? `${t.secs}s` : `${t.reps}${t.weight ? `@${t.weight}` : ''}`)).join(', ')}</li>`).join('');
  openModal(`<h2>${esc(sName(s))}</h2><p>${esc(niceDate(s.date))} · ${esc(sessionLine(s))}${s.start && s.end ? ` · ${Math.max(1, Math.round((s.end - s.start) / 60000))} min total` : ''}</p>
    ${rows ? `<ul>${rows}</ul>` : ''}${s.notes ? `<h4>Notes</h4><p>${esc(s.notes)}</p>` : ''}
    <div class="stack">${s.status === 'done' ? `<button class="btn block" data-act="copy-report" data-id="${esc(s.id)}">Copy report</button>` : ''}
    <button class="btn block" data-act="close-modal">Close</button>
    <button class="btn danger block" data-act="delete-session" data-id="${esc(s.id)}">Delete this entry</button></div>`);
}

function openCheckin(id) {
  const e = state.entries.find((x) => x.id === id) || { id: '', date: today(), notes: '' };
  const fld = (f) => `<label class="field"><span>${f[1]}${f[2] ? ` (${f[2]})` : ''}</span><input type="number" inputmode="decimal" step="any" min="0" name="${f[0]}" value="${e[f[0]] ?? ''}"></label>`;
  const grp = (g) => ENTRY_FIELDS.filter((f) => f[3] === g).map(fld).join('');
  openModal(`<h2>${e.id ? 'Edit check-in' : 'Check-in'}</h2><p>Fill in only what you measured. Blank fields are left blank.</p>
    <form id="checkin-form" data-id="${esc(e.id)}">
    <label class="field"><span>Date</span><input type="date" name="date" value="${esc(e.date)}" max="${today()}"></label>
    <div class="grid2">${grp('main')}</div>
    <h4>Every two weeks</h4><div class="grid2">${grp('biweekly')}</div>
    <h4>This week</h4><div class="grid2">${grp('week')}</div>
    <label class="field"><span>Notes</span><textarea name="notes" maxlength="1000">${esc(e.notes)}</textarea></label>
    </form>
    <div class="stack"><button class="btn primary block" data-act="save-checkin">Save</button>
    ${e.id ? `<button class="btn danger block" data-act="delete-checkin" data-id="${esc(e.id)}">Delete</button>` : ''}
    <button class="btn block" data-act="close-modal">Cancel</button></div>`);
}

function saveCheckin() {
  const f = $('#checkin-form');
  const o = { id: f.dataset.id || uid(), date: isYmd(f.date.value) ? f.date.value : today(), notes: f.notes.value.trim() };
  let any = !!o.notes;
  for (const [k] of ENTRY_FIELDS) { o[k] = num(f[k].value); if (o[k] != null && o[k] >= 0) any = true; else o[k] = null; }
  if (o.energy != null) o.energy = clamp(Math.round(o.energy), 1, 5);
  if (!any) { toast('Enter at least one measurement'); return; }
  const i = state.entries.findIndex((x) => x.id === o.id);
  if (i >= 0) state.entries[i] = o; else state.entries.push(o);
  save(); closeModal(); render(); toast('Check-in saved');
}

function openSettings() {
  const s = state.settings;
  const sw = (k, label) => `<label class="switch-row"><input type="checkbox" data-set="${k}" ${s[k] ? 'checked' : ''}><span>${label}</span></label>`;
  openModal(`<h2>Settings</h2>
    <label class="field"><span>Program start date (week 1)</span><input type="date" id="set-start" value="${esc(state.startDate || today())}"></label>
    <label class="field"><span>Walk length (minutes)</span><input type="number" inputmode="numeric" id="set-walk" min="5" max="120" step="1" value="${s.walkTarget}"></label>
    <label class="field"><span>My dumbbells (lb, separated by commas)</span><input type="text" inputmode="text" id="set-db" value="${esc(s.dumbbells.join(', '))}"></label>
    ${sw('sound', 'Timer sounds')}${sw('vibrate', 'Timer vibration')}${sw('keepAwake', 'Keep screen on during workouts')}
    <h4>Backup</h4><p>Your log lives only on this phone. Save a backup file now and then and put it in Google Drive.</p>
    <div class="stack"><button class="btn block" data-act="export">Save backup file</button>
    <button class="btn block" data-act="import">Restore from backup file</button>
    <button class="btn primary block" data-act="save-settings">Done</button></div>
    <p class="tiny">The Long Game v${APP_VERSION} · ${state.sessions.length} sessions · ${state.entries.length} check-ins</p>`);
}

function saveSettings() {
  const sd = $('#set-start').value;
  if (isYmd(sd)) state.startDate = sd;
  const wt = num($('#set-walk').value);
  if (wt) state.settings.walkTarget = clamp(Math.round(wt), 5, 120);
  const db = [...new Set($('#set-db').value.split(/[,\s]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 500))].sort((a, b) => a - b);
  if (db.length) state.settings.dumbbells = db;
  document.querySelectorAll('[data-set]').forEach((c) => { state.settings[c.dataset.set] = c.checked; });
  save(); closeModal(); render();
}

function exportBackup() {
  const data = JSON.stringify({ app: 'longgame', version: APP_VERSION, exportedAt: new Date().toISOString(), data: state }, null, 2);
  const name = `longgame-backup-${today()}.json`;
  const file = new File([data], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'The Long Game backup' }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Backup file saved');
}

$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || parsed.app !== 'longgame' || !parsed.data) throw new Error('not a backup');
    const next = sanitize(parsed.data);
    openModal(`<h2>Restore this backup?</h2><p>It holds ${next.sessions.length} sessions and ${next.entries.length} check-ins. It will replace the ${state.sessions.length} sessions and ${state.entries.length} check-ins on this phone.</p>
      <div class="stack"><button class="btn primary block" data-act="confirm-import">Replace with backup</button><button class="btn block" data-act="close-modal">Cancel</button></div>`);
    pendingImport = next;
  } catch (err) { toast("That file isn't a Long Game backup"); }
});
let pendingImport = null;

/* ---------------- Added workouts (paste in) and reports (copy out) ---------------- */

// (function declarations, not consts: these run while saved data loads at startup)
function txt(v, max) { return typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : ''; }
function strList(v) { return Array.isArray(v) ? v.map((x) => txt(x, 300)).filter(Boolean).slice(0, 20) : []; }

// Turns pasted or stored data into a safe workout. trusted = already saved by this app.
function cleanAssignment(raw, trusted) {
  const src = raw && typeof raw === 'object' && raw.assignment && typeof raw.assignment === 'object' ? raw.assignment : raw;
  if (!src || typeof src !== 'object' || !Array.isArray(src.main) || !src.main.length) {
    return { errors: ['There is no "main" list of exercises in it.'] };
  }
  const errors = [];
  const a = {
    id: trusted && /^[a-z0-9]+$/i.test(src.id || '') ? src.id : uid(),
    date: isYmd(src.date) ? src.date : today(),
    name: txt(src.name, 80) || 'Added workout',
    note: txt(src.note, 600),
    estMinutes: clamp(parseInt(src.estMinutes, 10) || 0, 0, 600) || null,
    warmup: [], main: [], cooldown: [], exercises: [],
    addedAt: trusted && Number(src.addedAt) ? Number(src.addedAt) : Date.now(),
  };
  if (trusted) a.exercises = (Array.isArray(src.exercises) ? src.exercises : []).filter((e) => e && typeof e.id === 'string').map((e) => ({
    id: e.id, name: txt(e.name, 80) || e.id, equipment: txt(e.equipment, 120), muscles: strList(e.muscles), steps: strList(e.steps),
    formCues: strList(e.formCues), commonMistakes: strList(e.commonMistakes), easier: txt(e.easier, 300), harder: txt(e.harder, 300),
    substitute: txt(e.substitute, 300), videoSearch: txt(e.videoSearch, 120),
  }));
  const resolve = (it) => {
    const id = txt(it.exerciseId, 60), name = txt(it.name, 80);
    if (trusted) return id || null;
    if (id && plan.exercises.some((e) => e.id === id)) return id;
    const byName = name && plan.exercises.find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (byName) return byName.id;
    if (!name) { errors.push(id ? `It uses an exercise the app doesn't know ("${id}") without giving its name.` : 'One exercise has no name.'); return null; }
    const cid = 'c-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!a.exercises.some((e) => e.id === cid)) a.exercises.push({
      id: cid, name, equipment: txt(it.equipment, 120), muscles: strList(it.muscles), steps: strList(it.steps),
      formCues: strList(it.formCues), commonMistakes: strList(it.commonMistakes), easier: txt(it.easier, 300), harder: txt(it.harder, 300),
      substitute: txt(it.substitute, 300), videoSearch: txt(it.videoSearch, 120) || `${name} proper form`,
    });
    return cid;
  };
  for (const part of ['warmup', 'cooldown']) {
    for (const it of Array.isArray(src[part]) ? src[part].slice(0, 12) : []) {
      if (!it || typeof it !== 'object') continue;
      const id = resolve(it);
      if (id) a[part].push({ exerciseId: id, duration: txt(it.duration, 60) || '1 minute' });
    }
  }
  for (const it of src.main.slice(0, 20)) {
    if (!it || typeof it !== 'object') continue;
    const id = resolve(it);
    if (!id) continue;
    const reps = txt(it.reps, 40);
    if (!reps || !/\d/.test(reps)) { errors.push(`"${txt(it.name, 80) || id}" has no reps or time.`); continue; }
    a.main.push({
      exerciseId: id, sets: clamp(parseInt(it.sets, 10) || 1, 1, 10), reps,
      restSeconds: clamp(Number.isFinite(Number(it.restSeconds)) && it.restSeconds !== '' && it.restSeconds != null ? Math.round(Number(it.restSeconds)) : 60, 0, 600),
      startingLoad: txt(it.load, 120) || txt(it.startingLoad, 120) || 'Bodyweight', notes: txt(it.notes, 600),
    });
  }
  if (!a.main.length && !errors.length) errors.push('None of the exercises could be read.');
  return errors.length ? { errors } : { a };
}

function readPastedWorkout(text) {
  const t = String(text || '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0 || j <= i) return { errors: ["That doesn't look like a workout. Copy the whole code block, from the first { to the last }."] };
  let raw;
  try { raw = JSON.parse(t.slice(i, j + 1)); }
  catch (e) { return { errors: ["The text is cut off or damaged. Copy the whole code block again, from the first { to the last }."] }; }
  return cleanAssignment(raw, false);
}

function formatGuide() {
  const ids = plan.exercises.map((e) => `${e.id} (${e.name})`).join(', ');
  return `When you give me a workout to do, also write it as one JSON code block in exactly this format, so I can paste it into my workout app:

{
  "assignment": {
    "date": "${today()}",
    "name": "Workout A",
    "note": "one short line about today's focus (optional)",
    "estMinutes": 25,
    "warmup": [ { "exerciseId": "march", "duration": "2 minutes" } ],
    "main": [
      { "exerciseId": "floor-press", "sets": 3, "reps": "8", "restSeconds": 90, "load": "20 lb per hand", "notes": "optional cue" }
    ],
    "cooldown": [ { "exerciseId": "chest-stretch", "duration": "20 seconds" } ]
  }
}

Rules:
- "date" is the day I should do it, as YYYY-MM-DD.
- Use these exerciseId values whenever the exercise is on this list: ${ids}.
- For an exercise that is not on the list, leave out "exerciseId" and give "name", "equipment", "steps" (a list of short instructions) and "formCues" instead.
- "reps" is text: "8", "8-12", "10 each arm", or a hold like "20 seconds".
- "load" must say the weight in lb or "Bodyweight". I only own ${state.settings.dumbbells.join(' lb and ')} lb dumbbells.
- For a walk, use one main item: { "exerciseId": "${WALK_EX}", "sets": 1, "reps": "20 minutes", "restSeconds": 0, "load": "Bodyweight" }.
- "warmup" and "cooldown" durations are text like "2 minutes", "30 seconds each direction" or "10 repetitions".
- Output valid JSON only inside the code block: no comments, no trailing commas.`;
}

function sessionReport(s) {
  const lines = [`Workout report: ${niceDate(s.date)}`, sName(s) + (s.short ? ' (short version)' : '')];
  const byEx = {};
  s.sets.forEach((t) => (byEx[t.ex] = byEx[t.ex] || []).push(t));
  for (const k of Object.keys(byEx)) {
    const sets = byEx[k];
    if (sets[0].secs) { lines.push(`- ${ex(k).name}: ${sets.map((t) => t.secs + ' sec').join(', ')}`); continue; }
    const same = sets.every((t) => t.weight === sets[0].weight);
    lines.push(`- ${ex(k).name}: ` + (same ? `${sets.map((t) => t.reps).join(', ')} reps${sets[0].weight ? ` at ${sets[0].weight} lb` : ' (no weight)'}` : sets.map((t) => `${t.reps} at ${t.weight || 0} lb`).join(', ')));
  }
  if (s.walk) lines.push(`- Walk: ${s.walk.minutes} min${s.walk.miles ? `, ${s.walk.miles} miles` : ''}`);
  if (s.start && s.end) lines.push(`Total time: ${Math.max(1, Math.round((s.end - s.start) / 60000))} min`);
  if (s.difficulty) lines.push(`Felt: ${{ easy: 'easy', right: 'about right', hard: 'hard' }[s.difficulty]}`);
  if (s.notes) lines.push(`Notes: ${s.notes}`);
  return lines.join('\n');
}

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
    ta.remove();
    if (!ok) { toast('Could not copy on this phone'); return; }
  }
  toast(okMsg);
}

let pendingAssign = null;
function openAssign(prefill = '', errors = []) {
  pendingAssign = null;
  openModal(`<h2>Add a workout</h2>
    <p>Paste a workout written in the app's format. It replaces the scheduled session on its date. Your regular plan isn't changed.</p>
    ${errors.length ? `<div class="banner" style="border-color:var(--danger);color:var(--text)"><span>${errors.map(esc).join('<br>')}</span></div>` : ''}
    <label class="field"><span>Workout text</span><textarea id="assign-text" style="min-height:130px;font-size:13px" spellcheck="false">${esc(prefill)}</textarea></label>
    <div class="stack"><button class="btn block" data-act="assign-paste">Paste from clipboard</button>
    <button class="btn primary block" data-act="assign-check">Check it</button>
    <button class="btn block" data-act="copy-guide">Copy the format instructions</button>
    <button class="btn block" data-act="close-modal">Cancel</button></div>
    <p class="tiny">Give the format instructions to whoever writes your workouts, once. After that, every workout they send can be pasted straight in.</p>`);
}

function checkAssign() {
  const text = $('#assign-text').value;
  const res = readPastedWorkout(text);
  if (res.errors) { openAssign(text, ["That workout can't be added yet:", ...res.errors]); return; }
  pendingAssign = res.a;
  const a = res.a;
  const nm = (id) => (a.exercises.find((e) => e.id === id) || ex(id)).name;
  const line = (it) => `<li>${esc(nm(it.exerciseId))} — ${it.sets ? `${it.sets} × ${esc(it.reps)} · ${esc(it.startingLoad)}` : esc(it.duration)}</li>`;
  const part = (title, arr) => (arr.length ? `<h4>${title}</h4><ul>${arr.map(line).join('')}</ul>` : '');
  const clash = assignmentFor(a.date);
  openModal(`<h2>${esc(a.name)}</h2><p>For ${esc(niceDate(a.date))}${a.date === today() ? ' (today)' : ''}${a.note ? ` · ${esc(a.note)}` : ''}</p>
    ${a.date < today() ? '<div class="banner"><span>This date is in the past, so it won\'t show on Today. You can still start it from the Plan tab.</span></div>' : ''}
    ${clash ? `<div class="banner"><span>You already added "${esc(clash.name)}" for that day. This one will take its place on Today.</span></div>` : ''}
    ${a.exercises.length ? `<div class="banner"><span>New to the app: ${a.exercises.map((e) => esc(e.name)).join(', ')}</span></div>` : ''}
    ${part('Warm-up', a.warmup)}${part('Main', a.main)}${part('Cool-down', a.cooldown)}
    <div class="stack"><button class="btn primary block" data-act="assign-save">Add this workout</button>
    <button class="btn block" data-act="close-modal">Cancel</button></div>`);
}

/* ---------------- Workout player ---------------- */

let steps = [];
let timer = null;   // { type: 'rest' | 'count' | 'hold', start, dur, ... }
let resting = null; // { until, total }

function startSession(workoutId, short) {
  if (!workout(workoutId)) return;
  primeAudio();
  if (modalOpen) closeModal();
  state.active = { id: uid(), workoutId, date: today(), short: !!short, start: Date.now(), idx: 0, log: {}, walk: {}, difficulty: null, notes: '' };
  save();
  resting = null; timer = null;
  showPlayer();
}

function walkTarget() {
  const a = state.active, s = a && steps[a.idx];
  const t = (s && s.minutes) || state.settings.walkTarget;
  return a && a.short ? Math.min(10, t) : t;
}

function setLog(i) {
  const a = state.active, s = steps[i];
  if (!a.log[i]) {
    const prev = lastSetFor(s.exId, s.set);
    a.log[i] = s.r.unit === 'sec'
      ? { secs: prev && prev.secs ? prev.secs : s.r.lo, done: false }
      : { weight: prev ? prev.weight : loadLb(s.item.startingLoad), reps: prev && prev.reps ? prev.reps : s.r.lo, done: false };
  }
  return a.log[i];
}

function renderPlayer() {
  const a = state.active;
  const p = $('#player');
  if (!a) { closePlayer(); return; }
  steps = buildSteps(a.workoutId, a.short);
  a.idx = clamp(a.idx, 0, steps.length);
  const pct = Math.round((a.idx / steps.length) * 100);
  const head = `<header class="top"><button class="icon-btn" data-act="pause" aria-label="Pause and close">✕</button>
    <h1>${esc(wName(a.workoutId))}${a.short ? ' (short)' : ''}</h1><span class="count">${Math.min(a.idx + 1, steps.length)} / ${steps.length}</span></header>
    <div class="bar"><i style="width:${pct}%"></i></div>`;

  if (resting) {
    const nx = steps[a.idx];
    p.innerHTML = head + `<div class="rest-wrap"><div class="part">Rest</div><div class="clock" id="clock">${fmtClock((resting.until - Date.now()) / 1000)}</div>
      <div class="next-up"><span>Next</span>${esc(ex(nx.exId).name)}${nx.kind === 'set' ? ` — set ${nx.set} of ${nx.of}` : ''}</div></div>
      <div class="p-foot"><button class="btn nav" data-act="rest-add" aria-label="Add 15 seconds">+15</button>
      <button class="btn primary big" data-act="rest-skip">Skip rest</button><span></span></div>`;
    p.querySelector('[data-act=rest-add]').style.fontSize = '18px';
    return;
  }

  if (a.idx >= steps.length) { p.innerHTML = head + finishHtml(); return; }

  const s = steps[a.idx], e = ex(s.exId);
  let body = `<div class="part">${esc(s.part)}${s.kind === 'set' ? ` · set ${s.set} of ${s.of}` : ''}</div><div class="ex-name">${esc(e.name)}</div>`;
  let primary = 'Done — next';

  if (s.kind === 'timed') {
    body += `<div class="target">${esc(s.text)}</div>`;
    if (s.dur) {
      const total = s.dur.secs * s.dur.sides;
      const running = timer && timer.type === 'count';
      body += `<div class="clock" id="clock">${fmtClock(running ? total - (Date.now() - timer.start) / 1000 : total)}</div>
        <div class="clock-sub" id="clock-sub">${s.dur.sides > 1 ? `Switch ${esc(s.dur.side)} at the halfway beep` : ''}</div>
        <button class="btn block" data-act="count-toggle">${running ? 'Stop timer' : 'Start timer'}</button>`;
    }
    body += `<div class="note">${esc((e.steps || []).join(' '))}</div>`;
  } else if (s.kind === 'set') {
    const L = setLog(a.idx), r = s.r;
    body += `<div class="target">${esc(s.item.reps)}${r.unit === 'reps' && !/rep/i.test(s.item.reps) ? ' reps' : ''}</div><div class="load">${esc(s.item.startingLoad)}</div>`;
    if (s.set === 1) {
      if (readyToProgress(a.workoutId, s.item)) {
        body += `<div class="banner tip" style="margin-top:12px"><span>Last time you hit the top of the range on every set. If that felt controlled with 2–3 reps to spare, progress one thing: fuller range, a 3-second lowering, a short pause${e.harder ? `, or: ${esc(e.harder)}` : ''}</span></div>`;
      }
      body += `<div class="note">${esc(s.item.notes)}</div>`;
    }
    body += `<button class="btn small howto" data-act="howto" data-id="${esc(e.id)}">How to do it</button>`;
    if (r.unit === 'sec') {
      const running = timer && timer.type === 'hold';
      body += `<div class="log"><div class="log-label">Hold time</div>
        <div class="stepper"><button data-act="secs" data-d="-5" aria-label="Less">−</button><output id="secs-out">${L.secs}<small>seconds</small></output><button data-act="secs" data-d="5" aria-label="More">+</button></div>
        <button class="btn block" data-act="hold-toggle" style="margin-top:10px">${running ? 'Stop — log this hold' : 'Start hold timer'}</button></div>`;
    } else {
      const opts = [0, ...state.settings.dumbbells];
      if (!opts.includes(L.weight)) opts.push(L.weight);
      body += `<div class="log"><div class="log-label">Weight${/one in each hand|dumbbells/i.test(s.item.startingLoad) ? ' (each hand)' : ''}</div>
        <div class="chips">${opts.sort((x, y) => x - y).map((w) => `<button class="chip${w === L.weight ? ' on' : ''}" data-act="weight" data-w="${w}">${w ? w + ' lb' : 'None'}</button>`).join('')}</div>
        <div class="log-label">Reps you did${r.per ? ` (${esc(r.per)})` : ''}</div>
        <div class="stepper"><button data-act="reps" data-d="-1" aria-label="Fewer">−</button><output id="reps-out">${L.reps}<small>target ${r.lo}${r.hi > r.lo ? '–' + r.hi : ''}</small></output><button data-act="reps" data-d="1" aria-label="More">+</button></div></div>`;
    }
    primary = a.idx === steps.length - 1 ? 'Done' : 'Set done';
  } else if (s.kind === 'walk') {
    const tgt = walkTarget(), wk = a.walk;
    const running = wk.startTs && !wk.endTs;
    body += `<div class="target">${tgt} minutes</div><div class="load">${esc(walkPlanText(tgt))}</div>`;
    if (running) {
      body += `<div class="clock" id="clock">${fmtClock((Date.now() - wk.startTs) / 1000)}</div><div class="clock-sub" id="clock-sub"></div>
        <button class="btn primary big block" data-act="walk-stop">Finish walk</button>`;
    } else {
      body += `<button class="btn block big" data-act="walk-start" style="margin:14px 0">${wk.endTs ? 'Restart stopwatch' : 'Start walk stopwatch'}</button>
        <div class="log"><div class="grid2">
        <label class="field"><span>Minutes walked</span><input type="number" inputmode="decimal" min="0" step="1" id="walk-min" value="${wk.minutes ?? ''}"></label>
        <label class="field"><span>Miles (optional)</span><input type="number" inputmode="decimal" min="0" step="0.01" id="walk-mi" value="${wk.miles ?? ''}"></label></div>
        <div class="muted" style="font-size:13px">Used another tracker? Just type the numbers in.</div></div>`;
    }
    body += `<div class="note">${esc(s.item.notes)}</div><button class="btn small howto" data-act="howto" data-id="${esc(e.id)}">Walking tips</button>`;
  }

  p.innerHTML = head + `<div class="p-body">${body}</div><div class="p-foot">
    <button class="btn nav" data-act="prev" ${a.idx === 0 ? 'disabled' : ''} aria-label="Previous">‹</button>
    <button class="btn primary big" data-act="next">${primary}</button>
    <button class="btn nav" data-act="skip-step" aria-label="Skip this step" style="font-size:14px">Skip</button></div>`;
  tick();
}

function walkPlanText(tgt) {
  const easy = Math.max(1, Math.round(tgt * 0.2));
  return `${easy} min easy · ${Math.max(1, tgt - 2 * easy)} min brisk · ${easy} min easy`;
}

function finishHtml() {
  const a = state.active;
  const chip = (k, label) => `<button class="chip${a.difficulty === k ? ' on' : ''}" data-act="diff" data-k="${k}">${label}</button>`;
  return `<div class="p-body"><div class="part">Last step</div><div class="ex-name">How did that feel?</div>
    <div class="chips">${chip('easy', 'Easy')}${chip('right', 'About right')}${chip('hard', 'Hard')}</div>
    <label class="field"><span>Notes (optional) — energy, anything sore, equipment issues</span><textarea id="fin-notes" maxlength="1000">${esc(a.notes)}</textarea></label></div>
    <div class="p-foot"><button class="btn nav" data-act="prev" aria-label="Previous">‹</button>
    <button class="btn primary big" data-act="finish">Save workout</button><span></span></div>`;
}

function readWalkInputs() {
  const a = state.active;
  if (!a || !$('#walk-min')) return;
  a.walk.minutes = num($('#walk-min').value);
  a.walk.miles = num($('#walk-mi').value);
}

function advance(markDone) {
  const a = state.active, s = steps[a.idx];
  timer = null;
  if (s && s.kind === 'walk') {
    readWalkInputs();
    if (markDone && a.walk.startTs && !a.walk.endTs) { toast('Tap Finish walk first'); return; }
    if (markDone && !(a.walk.minutes > 0)) { toast('Enter how many minutes you walked'); return; }
    if (!markDone) { a.walk = {}; }
  }
  if (s && s.kind === 'set') {
    setLog(a.idx).done = markDone;
    const nx = steps[a.idx + 1];
    if (markDone && nx && nx.kind === 'set' && s.item.restSeconds > 0) {
      resting = { until: Date.now() + s.item.restSeconds * 1000, total: s.item.restSeconds };
    }
  }
  a.idx++;
  save(); renderPlayer();
}

function finishSession() {
  const a = state.active;
  if ($('#fin-notes')) a.notes = $('#fin-notes').value.trim();
  const before = bests();
  const sess = {
    id: a.id, date: a.date, workoutId: a.workoutId, name: wName(a.workoutId), status: 'done', short: a.short, start: a.start, end: Date.now(),
    difficulty: a.difficulty, notes: a.notes, sets: [], walk: null,
  };
  steps.forEach((s, i) => {
    const L = a.log[i];
    if (s.kind === 'set' && L && L.done) sess.sets.push({ ex: s.exId, set: s.set, weight: L.weight || 0, reps: L.reps ?? null, secs: L.secs ?? null });
  });
  if (a.walk.minutes > 0) sess.walk = { minutes: Math.round(a.walk.minutes * 10) / 10, miles: a.walk.miles || null };
  if (!sess.sets.length && !sess.walk) { toast('Nothing was logged — finish at least one step, or discard'); return; }
  state.sessions.push(sess);
  state.active = null;
  if (!state.startDate) state.startDate = sess.date;
  save();

  const after = bests();
  const pbs = Object.keys(after).filter((k) => before[k] && bestText(k, after[k]) !== bestText(k, before[k]))
    .map((k) => `${k === '_walk' ? 'Longest walk' : ex(k).name}: ${bestText(k, after[k])}`);
  const ws = weekStats(mondayOf(sess.date)), wt = weekTargets();
  let extra = '';
  const tgt = state.settings.walkTarget;
  if (sess.walk && !isAsg(sess.workoutId) && !sess.short && sess.difficulty !== 'hard' && sess.difficulty && programWeek(sess.date) >= 3 && tgt < WALK_MAX && sess.walk.minutes >= tgt) {
    extra = `<div class="card" style="text-align:left"><h3>Ready for a longer walk?</h3><p>That one felt ${sess.difficulty === 'easy' ? 'easy' : 'about right'}. The plan builds gradually toward ${WALK_MAX} minutes — only move up if ${tgt} minutes feels comfortable.</p>
      <button class="btn block" data-act="walk-up">Make my walks ${Math.min(WALK_MAX, tgt + 5)} minutes</button></div>`;
  }
  closePlayer();
  openModal(`<div class="celebrate"><div class="tick">✓</div><h2>${sess.short ? 'Short session done' : 'Workout complete'}</h2>
    <p>${esc(sName(sess))} · ${esc(sessionLine(sess))}</p>
    ${pbs.length ? `<p class="pb">New personal best${pbs.length > 1 ? 's' : ''}:<br>${pbs.map(esc).join('<br>')}</p>` : ''}
    <div class="stat-row" style="margin-bottom:14px"><div class="stat"><b>${ws.strength}/${wt.strength}</b><span>Strength this week</span></div>
    <div class="stat"><b>${ws.walks}/${wt.walks}</b><span>Walks this week</span></div></div>
    ${extra}<div class="stack"><button class="btn block" data-act="copy-report" data-id="${esc(sess.id)}">Copy report</button>
    <button class="btn primary block" data-act="close-modal">Nice</button></div></div>`);
  beep(3);
}

// One ticker drives every clock on screen. Times come from timestamps, so they stay right if the screen sleeps.
function tick() {
  if (!playerOpen || !state.active) return;
  const c = $('#clock'), sub = $('#clock-sub'), now = Date.now();
  if (resting) {
    const left = (resting.until - now) / 1000;
    if (left <= 0) { resting = null; beep(2); renderPlayer(); return; }
    if (c) c.textContent = fmtClock(left);
    return;
  }
  const s = steps[state.active.idx];
  if (!s) return;
  if (timer && timer.type === 'count' && s.kind === 'timed' && s.dur) {
    const total = s.dur.secs * s.dur.sides, el = (now - timer.start) / 1000;
    if (s.dur.sides > 1 && !timer.half && el >= s.dur.secs) { timer.half = true; beep(1); }
    if (el >= total) { timer = null; beep(2); advance(true); return; }
    if (c) c.textContent = fmtClock(total - el);
    if (sub && s.dur.sides > 1) sub.innerHTML = timer.half ? `<b>Second ${esc(s.dur.side)}</b>` : `First ${esc(s.dur.side)}`;
  } else if (timer && timer.type === 'hold' && s.kind === 'set') {
    const el = Math.floor((now - timer.start) / 1000), out = $('#secs-out');
    if (!timer.lo && el >= s.r.lo) { timer.lo = true; beep(1); }
    if (!timer.hi && s.r.hi > s.r.lo && el >= s.r.hi) { timer.hi = true; beep(2); }
    if (out) out.firstChild.textContent = el;
  } else if (s.kind === 'walk' && state.active.walk.startTs && !state.active.walk.endTs) {
    const el = (now - state.active.walk.startTs) / 1000, tgt = walkTarget() * 60;
    const easy = Math.max(60, Math.round(walkTarget() * 0.2) * 60);
    const stage = el < easy ? 0 : el < tgt - easy ? 1 : el < tgt ? 2 : 3;
    if (timer && timer.stage !== stage) { beep(stage === 3 ? 3 : 1); }
    timer = { type: 'walk', stage };
    if (c) c.textContent = fmtClock(el);
    if (sub) sub.innerHTML = ['Easy pace', '<b>Brisk but comfortable</b>', 'Easy pace to finish', '<b>Target reached</b> — finish when you like'][stage];
  }
}
setInterval(tick, 250);

/* ---------------- Click routing ---------------- */

document.addEventListener('click', (e) => {
  if (e.target.id === 'modal') { closeModal(); return; }
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { setTab(tabBtn.dataset.tab); return; }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
  const id = el.dataset.id, a = state.active;

  switch (el.dataset.act) {
    case 'settings': openSettings(); break;
    case 'save-settings': saveSettings(); break;
    case 'close-modal': closeModal(); break;
    case 'export': exportBackup(); break;
    case 'import': $('#import-file').click(); break;
    case 'confirm-import':
      if (pendingImport) { state = pendingImport; pendingImport = null; save(); closeModal(); render(); toast('Backup restored'); }
      break;

    case 'start': startSession(id, false); break;
    case 'start-short': startSession(id, true); break;
    case 'resume': primeAudio(); resting = null; showPlayer(); break;
    case 'discard':
      openModal(`<h2>Discard this session?</h2><p>Anything logged in it will be lost.</p><div class="stack">
        <button class="btn danger block" data-act="discard-yes">Discard</button><button class="btn block" data-act="close-modal">Keep it</button></div>`);
      break;
    case 'discard-yes': state.active = null; save(); closeModal(); render(); break;
    case 'skip':
      state.sessions.push({ id: uid(), date: today(), workoutId: id, name: wName(id), status: 'skipped', short: false, start: null, end: Date.now(), difficulty: null, notes: '', sets: [], walk: null });
      if (!state.startDate) state.startDate = today();
      save(); render(); toast('Marked as skipped. Back at it next session.');
      break;
    case 'pick': openPick(); break;
    case 'preview': openPreview(id); break;
    case 'howto': openModal(howtoHtml(ex(id))); break;
    case 'session': openSession(id); break;
    case 'delete-session': state.sessions = state.sessions.filter((s) => s.id !== id); save(); closeModal(); render(); toast('Entry deleted'); break;
    case 'checkin': openCheckin(id); break;
    case 'save-checkin': saveCheckin(); break;
    case 'delete-checkin': state.entries = state.entries.filter((s) => s.id !== id); save(); closeModal(); render(); break;
    case 'assign': openAssign(); break;
    case 'assign-paste':
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then((t) => { if (t && $('#assign-text')) $('#assign-text').value = t; else toast('Clipboard is empty'); })
          .catch(() => toast('Long-press the box and choose Paste'));
      } else toast('Long-press the box and choose Paste');
      break;
    case 'assign-check': checkAssign(); break;
    case 'assign-save':
      if (pendingAssign) {
        state.assignments.push(pendingAssign);
        if (state.assignments.length > 60) state.assignments = state.assignments.slice(-60);
        const d = pendingAssign.date; pendingAssign = null;
        save(); closeModal(); render(); toast(d === today() ? 'Added. It is on Today now.' : `Added for ${niceDate(d)}`);
      }
      break;
    case 'assign-delete':
      if (a && a.workoutId === id) { toast('Finish or discard the session in progress first'); break; }
      state.assignments = state.assignments.filter((x) => 'asg:' + x.id !== id);
      save(); closeModal(); render(); toast('Workout removed');
      break;
    case 'copy-guide': copyText(formatGuide(), 'Format instructions copied'); break;
    case 'copy-report': { const s = state.sessions.find((x) => x.id === id); if (s) copyText(sessionReport(s), 'Report copied'); break; }
    case 'walk-up': state.settings.walkTarget = Math.min(WALK_MAX, state.settings.walkTarget + 5); save(); closeModal(); render(); toast(`Walks are now ${state.settings.walkTarget} minutes`); break;

    // player
    case 'pause': readWalkInputs(); save(); closePlayer(); break;
    case 'next': advance(true); break;
    case 'skip-step': advance(false); break;
    case 'prev': if (a && a.idx > 0) { readWalkInputs(); timer = null; a.idx--; save(); renderPlayer(); } break;
    case 'rest-skip': resting = null; renderPlayer(); break;
    case 'rest-add': if (resting) { resting.until += 15000; tick(); } break;
    case 'count-toggle': timer = timer && timer.type === 'count' ? null : { type: 'count', start: Date.now() }; renderPlayer(); break;
    case 'hold-toggle': {
      const L = setLog(a.idx);
      if (timer && timer.type === 'hold') { L.secs = Math.max(1, Math.floor((Date.now() - timer.start) / 1000)); timer = null; save(); }
      else timer = { type: 'hold', start: Date.now() };
      renderPlayer();
      break;
    }
    case 'weight': setLog(a.idx).weight = Number(el.dataset.w); save(); renderPlayer(); break;
    case 'reps': { const L = setLog(a.idx); L.reps = clamp(L.reps + Number(el.dataset.d), 0, 200); $('#reps-out').firstChild.textContent = L.reps; save(); break; }
    case 'secs': { const L = setLog(a.idx); timer = null; L.secs = clamp(L.secs + Number(el.dataset.d), 0, 3600); $('#secs-out').firstChild.textContent = L.secs; save(); break; }
    case 'walk-start': a.walk = { startTs: Date.now() }; timer = null; save(); renderPlayer(); break;
    case 'walk-stop':
      a.walk.endTs = Date.now();
      a.walk.minutes = Math.max(1, Math.round((a.walk.endTs - a.walk.startTs) / 60000));
      timer = null; save(); renderPlayer();
      break;
    case 'diff': a.notes = $('#fin-notes').value; a.difficulty = el.dataset.k; save(); renderPlayer(); break;
    case 'finish': finishSession(); break;
  }
});

/* ---------------- Start ---------------- */

async function boot() {
  try {
    const res = await fetch('plan.json');
    if (!res.ok) throw new Error(res.status);
    plan = await res.json();
    if (!plan.program || !Array.isArray(plan.workouts) || !Array.isArray(plan.exercises) || !Array.isArray(plan.schedule)) throw new Error('bad plan');
  } catch (e) {
    $('#view').innerHTML = '<div class="empty">Could not load the workout plan. Open the app once with signal, then it works offline.</div>';
    return;
  }
  if (state.active && !workout(state.active.workoutId)) { state.active = null; save(); }
  depth = landedDepth(); queueSync(); // tidy up if the page was reloaded with a layer open
  render();
}
boot();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
