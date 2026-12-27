(() => {
  'use strict';

  const STORAGE_KEY = 'workoutPRV1';
  const GIST_CONFIG_KEY = 'workoutPRGistConfigV1';
  const GIST_FILENAME = 'workout-tracker-pr-data.json';
  const GIST_DESCRIPTION = '筋トレPR — 自動バックアップデータ（非公開）';
  const MUSCLE_GROUPS = ['胸', '背中', '肩', '腕', '脚', '腹'];
  const STARTER_PRESETS = [
    { name: 'ベンチプレス', type: 'weighted', muscleGroup: '胸' },
    { name: 'ダンベルプレス', type: 'weighted', muscleGroup: '胸' },
    { name: 'ラットプルダウン', type: 'weighted', muscleGroup: '背中' },
    { name: '懸垂（チンニング）', type: 'bodyweight', muscleGroup: '背中' },
    { name: 'サイドレイズ', type: 'weighted', muscleGroup: '肩' },
    { name: 'アームカール', type: 'weighted', muscleGroup: '腕' },
    { name: 'スクワット', type: 'weighted', muscleGroup: '脚' },
    { name: 'アブローラー', type: 'bodyweight', muscleGroup: '腹' }
  ];

  const MILESTONES = [
    { weight: 100, name: '大型冷蔵庫', unit: '台', emoji: '🧊' },
    { weight: 500, name: 'グランドピアノ', unit: '台', emoji: '🎹' },
    { weight: 1500, name: '乗用車', unit: '台', emoji: '🚗' },
    { weight: 5000, name: 'アフリカゾウ', unit: '頭', emoji: '🐘' },
    { weight: 15000, name: '大型バス', unit: '台', emoji: '🚌' },
    { weight: 45000, name: '新幹線1両', unit: '両', emoji: '🚅' },
    { weight: 150000, name: 'シロナガスクジラ', unit: '頭', emoji: '🐋' }
  ];

  const $ = sel => document.querySelector(sel);

  let today = isoDate(new Date());
  let selectedDate = today;
  let activeScreen = 'homeScreen';
  let muscleFilter = 'すべて';
  let milestoneScope = 'month';
  let chartPeriod = 'day';
  let currentExerciseId = null;
  let editingSets = [];
  let manualStageView = null; // null = auto (1 before set 1 done, 2 after), 1 or 2 = user peek
  let editingModalExerciseId = null;
  let selectedChartPoints = { single: null, total: null };
  let sessionCelebrations = { key: '', singleDone: false, totalDone: false };

  let data = loadData();
  let gistConfig = loadGistConfig();
  let gistSyncTimer = null;
  let gistSyncPending = false;
  let gistSyncInFlight = false;

  // ---------------------------------------------------------------------------
  // Date & Formatting Utilities
  // ---------------------------------------------------------------------------
  function isoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function shiftDate(dateStr, delta) {
    const d = new Date(dateStr + 'T12:00:00');
    d.setDate(d.getDate() + delta);
    return isoDate(d);
  }

  function daysBetween(olderDate, newerDate) {
    const a = new Date(olderDate + 'T12:00:00').getTime();
    const b = new Date(newerDate + 'T12:00:00').getTime();
    return Math.round((b - a) / 86400000);
  }

  function lastNDates(endDate, n) {
    const out = [];
    for (let i = n - 1; i >= 0; i--) out.push(shiftDate(endDate, -i));
    return out;
  }

  function weekStart(dateStr) {
    const d = new Date(dateStr + 'T12:00:00');
    const offset = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - offset);
    return isoDate(d);
  }

  function monthShift(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function fmtShortDate(dateStr) {
    const [, m, d] = dateStr.split('-');
    return `${Number(m)}/${Number(d)}`;
  }

  function fmtFullDate(dateStr) {
    const d = new Date(dateStr + 'T12:00:00');
    const wd = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}（${wd}）`;
  }

  function fmtNum(n) {
    const rounded = Math.round((Number(n) || 0) * 10) / 10;
    return Number.isInteger(rounded)
      ? rounded.toLocaleString('ja-JP')
      : rounded.toLocaleString('ja-JP', { maximumFractionDigits: 1 });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>'"]/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[c]));
  }

  function syncToday() {
    const now = isoDate(new Date());
    if (now === today) return;
    const prev = today;
    today = now;
    $('#selectedDate').max = today;
    if (selectedDate === prev) selectedDate = today;
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function vibrate(pattern) {
    try {
      if (navigator.vibrate) navigator.vibrate(pattern);
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Data Persistence
  // ---------------------------------------------------------------------------
  function defaultData() {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      exercises: [],
      workouts: {},
      restDays: {}
    };
  }

  function normalizeData(raw) {
    const exercises = Array.isArray(raw?.exercises)
      ? raw.exercises.filter(e => e && e.id && e.name).map(e => ({
          id: String(e.id),
          name: String(e.name).trim(),
          type: e.type === 'bodyweight' ? 'bodyweight' : 'weighted',
          muscleGroup: MUSCLE_GROUPS.includes(e.muscleGroup) ? e.muscleGroup : '胸'
        }))
      : [];

    const workouts = {};
    if (raw?.workouts && typeof raw.workouts === 'object') {
      Object.entries(raw.workouts).forEach(([date, byEx]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !byEx || typeof byEx !== 'object') return;
        workouts[date] = {};
        Object.entries(byEx).forEach(([exId, sets]) => {
          if (!Array.isArray(sets)) return;
          const clean = sets
            .map(s => ({
              weight: s.weight === undefined || s.weight === '' ? '' : Number(s.weight),
              reps: s.reps === undefined || s.reps === '' ? '' : Number(s.reps),
              done: s.done !== false
            }))
            .filter(isValidSet);
          if (clean.length) workouts[date][exId] = clean;
        });
        if (!Object.keys(workouts[date]).length) delete workouts[date];
      });
    }

    const restDays = {};
    if (raw?.restDays && typeof raw.restDays === 'object') {
      Object.entries(raw.restDays).forEach(([date, val]) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(date) && val) restDays[date] = true;
      });
    }

    return {
      version: 1,
      updatedAt: raw?.updatedAt || new Date().toISOString(),
      exercises,
      workouts,
      restDays
    };
  }

  function loadData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? normalizeData(JSON.parse(raw)) : defaultData();
    } catch (_) {
      return defaultData();
    }
  }

  function persist(options = {}) {
    data.updatedAt = new Date().toISOString();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    if (!options.skipSync) scheduleGistSync();
  }

  function loadGistConfig() {
    try {
      const raw = localStorage.getItem(GIST_CONFIG_KEY);
      return raw ? JSON.parse(raw) : { token: '', gistId: '', lastSyncAt: '' };
    } catch (_) {
      return { token: '', gistId: '', lastSyncAt: '' };
    }
  }

  function saveGistConfig(patch) {
    gistConfig = { ...gistConfig, ...patch };
    localStorage.setItem(GIST_CONFIG_KEY, JSON.stringify(gistConfig));
    renderSyncBadges();
  }

  // ---------------------------------------------------------------------------
  // Core Workout & PR Calculations
  // ---------------------------------------------------------------------------
  function isValidSet(s) {
    const reps = Number(s?.reps);
    if (!Number.isFinite(reps) || reps <= 0) return false;
    if (s.weight === undefined || s.weight === null || s.weight === '') return true;
    const w = Number(s.weight);
    return Number.isFinite(w) && w >= 0;
  }

  function setVolume(ex, s) {
    if (!isValidSet(s)) return 0;
    const reps = Number(s.reps) || 0;
    if (ex.type === 'bodyweight') return reps;
    const w = Number(s.weight) || 0;
    return Math.round(w * reps * 10) / 10;
  }

  function setLabel(ex, s) {
    if (ex.type === 'bodyweight') return `${fmtNum(s.reps)}回`;
    return `${fmtNum(s.weight)}kg × ${fmtNum(s.reps)}回`;
  }

  function exerciseUnit(ex) {
    return ex.type === 'bodyweight' ? '回' : 'kg';
  }

  function computeSetsMetrics(ex, sets) {
    const valid = (sets || []).filter(isValidSet);
    if (!valid.length) return null;
    let total = 0;
    let maxSet = 0;
    let bestSetObj = valid[0];
    valid.forEach(s => {
      const v = setVolume(ex, s);
      total += v;
      if (v > maxSet) {
        maxSet = v;
        bestSetObj = s;
      }
    });
    return {
      total: Math.round(total * 10) / 10,
      maxSet: Math.round(maxSet * 10) / 10,
      bestSet: bestSetObj,
      validCount: valid.length,
      unit: exerciseUnit(ex)
    };
  }

  // Historical PRs strictly before targetDate (used as the benchmark to beat on targetDate)
  function getPriorPRs(ex, beforeDate) {
    let bestSingle = null;
    let bestTotal = null;
    Object.keys(data.workouts)
      .filter(d => d < beforeDate)
      .sort()
      .forEach(date => {
        const sets = data.workouts[date]?.[ex.id];
        const m = computeSetsMetrics(ex, sets);
        if (!m) return;
        if (!bestSingle || m.maxSet > bestSingle.value) {
          bestSingle = {
            value: m.maxSet,
            date,
            detail: setLabel(ex, m.bestSet)
          };
        }
        if (!bestTotal || m.total > bestTotal.value) {
          bestTotal = {
            value: m.total,
            date
          };
        }
      });
    return { bestSingle, bestTotal };
  }

  // All-time PRs up to and including upToDate
  function getAllTimePRs(ex, upToDate = today) {
    let bestSingle = null;
    let bestTotal = null;
    Object.keys(data.workouts)
      .filter(d => d <= upToDate)
      .sort()
      .forEach(date => {
        const sets = data.workouts[date]?.[ex.id];
        const m = computeSetsMetrics(ex, sets);
        if (!m) return;
        if (!bestSingle || m.maxSet > bestSingle.value) {
          bestSingle = { value: m.maxSet, date, detail: setLabel(ex, m.bestSet) };
        }
        if (!bestTotal || m.total > bestTotal.value) {
          bestTotal = { value: m.total, date };
        }
      });
    return { bestSingle, bestTotal };
  }

  function didSetPRonDate(ex, date) {
    const sets = data.workouts[date]?.[ex.id];
    const m = computeSetsMetrics(ex, sets);
    if (!m) return { single: false, total: false };
    const prior = getPriorPRs(ex, date);
    return {
      single: !!(prior.bestSingle && m.maxSet > prior.bestSingle.value),
      total: !!(prior.bestTotal && m.total > prior.bestTotal.value)
    };
  }

  function dayOverview(date) {
    const byEx = data.workouts[date] || {};
    let exCount = 0;
    let weightedVolume = 0;
    let bodyweightReps = 0;
    let prCount = 0;
    Object.entries(byEx).forEach(([exId, sets]) => {
      const ex = data.exercises.find(e => e.id === exId);
      if (!ex) return;
      const m = computeSetsMetrics(ex, sets);
      if (!m) return;
      exCount++;
      if (ex.type === 'bodyweight') bodyweightReps += m.total;
      else weightedVolume += m.total;
      const pr = didSetPRonDate(ex, date);
      if (pr.single) prCount++;
      if (pr.total) prCount++;
    });
    return {
      exCount,
      weightedVolume: Math.round(weightedVolume * 10) / 10,
      bodyweightReps: Math.round(bodyweightReps),
      prCount
    };
  }

  function cumulativeTotals(scope) {
    const ym = selectedDate.slice(0, 7);
    let weightedVolume = 0;
    let bodyweightReps = 0;
    Object.entries(data.workouts).forEach(([date, byEx]) => {
      if (date > selectedDate) return;
      if (scope === 'month' && !date.startsWith(ym)) return;
      Object.entries(byEx).forEach(([exId, sets]) => {
        const ex = data.exercises.find(e => e.id === exId);
        if (!ex) return;
        const m = computeSetsMetrics(ex, sets);
        if (!m) return;
        if (ex.type === 'bodyweight') bodyweightReps += m.total;
        else weightedVolume += m.total;
      });
    });
    return {
      weightedVolume: Math.round(weightedVolume),
      bodyweightReps: Math.round(bodyweightReps)
    };
  }

  function muscleDoneOn(date, group) {
    const byEx = data.workouts[date];
    if (!byEx) return false;
    return data.exercises.some(
      ex => ex.muscleGroup === group && (byEx[ex.id] || []).some(isValidSet)
    );
  }

  function lastTrainedDateForMuscle(group, upToDate) {
    const dates = Object.keys(data.workouts)
      .filter(d => d <= upToDate)
      .sort()
      .reverse();
    for (const d of dates) {
      if (muscleDoneOn(d, group)) return d;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Confetti & PR Celebration Popup
  // ---------------------------------------------------------------------------
  let confettiParticles = [];
  let confettiRaf = null;

  function launchConfetti(goldTheme = false) {
    const canvas = $('#confettiCanvas');
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = goldTheme
      ? ['#f59e0b', '#fbbf24', '#fde047', '#10b981', '#ffffff']
      : ['#f97316', '#fbbf24', '#10b981', '#38bdf8', '#f43f5e'];

    const cx = window.innerWidth / 2;
    const cy = window.innerHeight * 0.34;
    for (let i = 0; i < 85; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 3 + Math.random() * 8;
      confettiParticles.push({
        x: cx + (Math.random() - 0.5) * 80,
        y: cy + (Math.random() - 0.5) * 40,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 4,
        size: 5 + Math.random() * 6,
        color: colors[i % colors.length],
        rot: Math.random() * 360,
        vrot: (Math.random() - 0.5) * 14,
        life: 1
      });
    }

    if (confettiRaf) return;
    function tick() {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      confettiParticles.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.22;
        p.vx *= 0.99;
        p.rot += p.vrot;
        p.life -= 0.013;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rot * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
        ctx.restore();
      });
      confettiParticles = confettiParticles.filter(p => p.life > 0 && p.y < window.innerHeight + 30);
      if (confettiParticles.length) {
        confettiRaf = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        confettiRaf = null;
      }
    }
    confettiRaf = requestAnimationFrame(tick);
  }

  function showPrPopup({ icon, tag, title, detail, nextText, gold }) {
    $('#prPopIcon').textContent = icon;
    $('#prPopTag').textContent = tag;
    $('#prPopTitle').textContent = title;
    $('#prPopDetail').textContent = detail;
    $('#prPopNext').textContent = nextText;
    $('#prPopOverlay').hidden = false;
    launchConfetti(gold);
    vibrate(gold ? [50, 40, 80, 40, 120] : [45, 35, 90]);
  }

  // ---------------------------------------------------------------------------
  // Clean Nice-Scale SVG Chart Engine (No cluttered set labels / crisp integers)
  // ---------------------------------------------------------------------------
  function computeNiceScale(values) {
    const nums = values.filter(v => Number.isFinite(v) && v >= 0);
    if (!nums.length) return { min: 0, max: 100, step: 25, ticks: [0, 25, 50, 75, 100] };

    const rawMin = Math.min(...nums);
    const rawMax = Math.max(...nums);

    function pickNiceStep(roughStep) {
      if (roughStep <= 1) return 1;
      const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
      const norm = roughStep / mag;
      let niceNorm;
      if (norm <= 1) niceNorm = 1;
      else if (norm <= 2) niceNorm = 2;
      else if (norm <= 2.5 && mag >= 10) niceNorm = 2.5;
      else if (norm <= 5) niceNorm = 5;
      else niceNorm = 10;
      return Math.max(1, Math.round(niceNorm * mag));
    }

    if (rawMax === 0) {
      return { min: 0, max: 40, step: 10, ticks: [0, 10, 20, 30, 40] };
    }

    const anchorZero = rawMin === rawMax || rawMin / rawMax < 0.45;
    const baseMin = anchorZero ? 0 : rawMin;
    const span = Math.max(rawMax - baseMin, rawMax * 0.15);
    const paddedMax = rawMax + span * 0.14;
    const paddedMin = anchorZero ? 0 : Math.max(0, baseMin - span * 0.15);

    let step = pickNiceStep((paddedMax - paddedMin) / 4);
    let min = Math.floor(paddedMin / step) * step;
    let max = Math.ceil(paddedMax / step) * step;
    if (max <= rawMax) max += step;
    if (max === min) max = min + step * 4;

    let ticks = [];
    for (let v = min; v <= max + 0.001; v += step) ticks.push(Math.round(v));

    if (ticks.length > 6) {
      step = pickNiceStep(step * 1.6);
      min = Math.floor(paddedMin / step) * step;
      max = Math.ceil(paddedMax / step) * step;
      if (max <= rawMax) max += step;
      ticks = [];
      for (let v = min; v <= max + 0.001; v += step) ticks.push(Math.round(v));
    }

    return { min, max, step, ticks };
  }

  function buildExerciseSeries(ex, mode) {
    const daily = Object.keys(data.workouts)
      .filter(d => d <= selectedDate)
      .sort()
      .flatMap(date => {
        const sets = (data.workouts[date]?.[ex.id] || []).filter(isValidSet);
        const m = computeSetsMetrics(ex, sets);
        if (!m) return [];
        return [{
          key: date,
          label: fmtShortDate(date),
          fullDate: date,
          single: m.maxSet,
          total: m.total,
          bestDetail: setLabel(ex, m.bestSet),
          allSetsText: sets.map(s => setLabel(ex, s)).join(' / ')
        }];
      });

    if (mode === 'day') return daily;

    const buckets = new Map();
    daily.forEach(item => {
      const key = mode === 'week' ? weekStart(item.fullDate) : item.fullDate.slice(0, 7);
      if (!buckets.has(key)) {
        buckets.set(key, {
          key,
          label: mode === 'month' ? `${Number(key.slice(5, 7))}月` : fmtShortDate(key),
          fullDate: key,
          single: 0,
          total: 0,
          bestDetail: '',
          count: 0
        });
      }
      const b = buckets.get(key);
      if (item.single > b.single) {
        b.single = item.single;
        b.bestDetail = item.bestDetail;
      }
      b.total = Math.round((b.total + item.total) * 10) / 10;
      b.count++;
    });

    const slots = [];
    for (let i = 11; i >= 0; i--) {
      const key = mode === 'week'
        ? shiftDate(weekStart(selectedDate), -i * 7)
        : monthShift(selectedDate.slice(0, 7), -i);
      const found = buckets.get(key);
      slots.push(found || {
        key,
        label: mode === 'month' ? `${Number(key.slice(5, 7))}月` : fmtShortDate(key),
        fullDate: key,
        single: null,
        total: null,
        bestDetail: '',
        count: 0
      });
    }
    return slots;
  }

  function renderCleanChart({ mountEl, inspectorEl, prChipEl, series, valueKey, unit, color, areaId, kind }) {
    const valid = series.map((p, i) => ({ ...p, i, val: p[valueKey] })).filter(p => p.val !== null && Number.isFinite(p.val));
    if (!valid.length) {
      mountEl.innerHTML = '<div class="empty">まだ記録がありません</div>';
      inspectorEl.innerHTML = '<span>記録すると推移グラフが表示されます</span>';
      prChipEl.hidden = true;
      return;
    }

    const maxVal = Math.max(...valid.map(p => p.val));
    prChipEl.hidden = false;
    prChipEl.textContent = `最高 ${fmtNum(maxVal)} ${unit}`;

    const scale = computeNiceScale(valid.map(p => p.val));
    const maxTickChars = Math.max(...scale.ticks.map(t => fmtNum(t).length));
    const L = Math.max(44, maxTickChars * 7.5 + 14);
    const R = 18;
    const T = 16;
    const B = 32;
    const H = 200;
    const spacing = series.length <= 7 ? 56 : 44;
    const W = Math.max(300, L + R + Math.max(1, series.length - 1) * spacing);
    const pw = W - L - R;
    const ph = H - T - B;

    const xOf = idx => L + (series.length === 1 ? pw / 2 : (pw * idx) / (series.length - 1));
    const yOf = v => T + ph - ((v - scale.min) / (scale.max - scale.min)) * ph;

    // Pick default selected point (latest valid point unless user tapped another)
    let activeKey = selectedChartPoints[kind];
    if (!valid.some(p => p.key === activeKey)) {
      activeKey = valid[valid.length - 1].key;
      selectedChartPoints[kind] = activeKey;
    }

    const updateInspector = pt => {
      if (chartPeriod === 'day') {
        const extra = kind === 'single'
          ? (pt.bestDetail ? `（${pt.bestDetail}）` : '')
          : (pt.allSetsText ? `（${pt.allSetsText}）` : '');
        inspectorEl.innerHTML = `<span>${escapeHtml(fmtShortDate(pt.fullDate))}</span><b>${fmtNum(pt.val)} ${unit}</b><span>${escapeHtml(extra)}</span>`;
      } else {
        const periodTag = chartPeriod === 'week' ? `${fmtShortDate(pt.fullDate)}週` : `${pt.fullDate}`;
        inspectorEl.innerHTML = `<span>${escapeHtml(periodTag)}</span><b>${fmtNum(pt.val)} ${unit}</b><span>タップで他の期間を確認</span>`;
      }
    };

    const currentPt = valid.find(p => p.key === activeKey) || valid[valid.length - 1];
    updateInspector(currentPt);

    let svg = `<svg class="clean-chart" style="min-width:${W}px" viewBox="0 0 ${W} ${H}" role="img" aria-label="ボリューム推移グラフ">`;
    svg += `<defs><linearGradient id="${areaId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="0.22"/><stop offset="100%" stop-color="${color}" stop-opacity="0.01"/></linearGradient></defs>`;

    // Horizontal gridlines & crisp integer ticks
    scale.ticks.forEach(tick => {
      const yy = yOf(tick);
      svg += `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/>`;
      svg += `<text class="axis-text" x="${L - 8}" y="${yy + 4}" text-anchor="end">${fmtNum(tick)}</text>`;
    });

    // Area + Line
    if (valid.length > 1) {
      const pts = valid.map(p => `${xOf(p.i)},${yOf(p.val)}`).join(' ');
      const firstX = xOf(valid[0].i);
      const lastX = xOf(valid[valid.length - 1].i);
      const baseY = T + ph;
      svg += `<polygon points="${firstX},${baseY} ${pts} ${lastX},${baseY}" fill="url(#${areaId})"/>`;
      svg += `<polyline class="chart-line" points="${pts}" stroke="${color}"/>`;
    }

    // X-axis date labels (skip crowded labels gracefully if needed)
    const labelStride = series.length > 14 ? 2 : 1;
    series.forEach((p, idx) => {
      if (idx % labelStride !== 0 && idx !== series.length - 1) return;
      svg += `<text class="axis-text" x="${xOf(idx)}" y="${H - 10}" text-anchor="middle">${escapeHtml(p.label)}</text>`;
    });

    // Points + large tap targets (NO cluttered text labels above points!)
    valid.forEach(p => {
      const cx = xOf(p.i);
      const cy = yOf(p.val);
      const isSelected = p.key === activeKey;
      const isPr = p.val === maxVal && valid.length > 1;
      const dotColor = isPr ? '#f59e0b' : color;
      if (isSelected) {
        svg += `<circle cx="${cx}" cy="${cy}" r="10" fill="${dotColor}" opacity="0.2"/>`;
      }
      svg += `<circle class="chart-point" cx="${cx}" cy="${cy}" r="${isSelected ? 5.5 : 4}" fill="${dotColor}" stroke="#fff" stroke-width="2"/>`;
      svg += `<circle class="hit-target" data-key="${escapeHtml(p.key)}" cx="${cx}" cy="${cy}" r="20"/>`;
    });

    svg += '</svg>';
    mountEl.innerHTML = svg;

    mountEl.querySelectorAll('.hit-target').forEach(hit => {
      hit.addEventListener('click', () => {
        selectedChartPoints[kind] = hit.dataset.key;
        renderCleanChart({ mountEl, inspectorEl, prChipEl, series, valueKey, unit, color, areaId, kind });
      });
    });

    requestAnimationFrame(() => {
      mountEl.scrollLeft = mountEl.scrollWidth;
    });
  }

  // ---------------------------------------------------------------------------
  // Navigation & Screen Rendering
  // ---------------------------------------------------------------------------
  function showScreen(id) {
    activeScreen = id;
    document.querySelectorAll('.screen').forEach(el => el.classList.toggle('active', el.id === id));
    $('#navHome').classList.toggle('active', id === 'homeScreen');
    $('#navExercises').classList.toggle('active', id === 'exercisesScreen' || id === 'exerciseScreen');
    $('#navSettings').classList.toggle('active', id === 'settingsScreen');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function selectDate(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    selectedDate = dateStr > today ? today : dateStr;
    renderDateBar();
    renderHome();
    renderExercisesList();
    if (activeScreen === 'exerciseScreen' && currentExerciseId) {
      openExercise(currentExerciseId);
    }
  }

  function renderDateBar() {
    $('#selectedDate').max = today;
    $('#selectedDate').value = selectedDate;
    $('#dateDisplayText').textContent = fmtFullDate(selectedDate);
    $('#dateNext').disabled = selectedDate >= today;
    $('#dateToday').disabled = selectedDate === today;
  }

  function renderHome() {
    syncToday();
    renderDateBar();
    renderTodaySummary();
    renderMilestoneCard();
    renderRecoveryGrid();
    renderTodayExerciseList();
    renderSyncBadges();
  }

  function renderTodaySummary() {
    const ov = dayOverview(selectedDate);
    const isRest = !!data.restDays[selectedDate];
    const volumeText = ov.weightedVolume > 0
      ? `${fmtNum(ov.weightedVolume)} kg`
      : ov.bodyweightReps > 0
        ? `${fmtNum(ov.bodyweightReps)} 回`
        : '0';

    const box = $('#todaySummaryCard');
    box.innerHTML = `
      <div class="hero-summary-top">
        <h2>${selectedDate === today ? '今日のコンディション' : fmtShortDate(selectedDate) + ' の記録'}</h2>
        <button id="toggleRestBtn" class="rest-btn ${isRest ? 'active' : ''}" type="button">
          ${isRest ? '休 休憩日を解除' : '休 休憩日にする'}
        </button>
      </div>
      <div class="hero-stats">
        <div class="hero-stat">
          <span>実施種目</span>
          <b>${ov.exCount} 種目</b>
        </div>
        <div class="hero-stat">
          <span>総ボリューム</span>
          <b>${volumeText}</b>
        </div>
        <div class="hero-stat ${ov.prCount ? 'pr-highlight' : ''}">
          <span>PR更新</span>
          <b>${ov.prCount ? `🏆 ${ov.prCount}` : '0'}</b>
        </div>
      </div>
      ${isRest ? '<div class="rest-banner">💤 この日は休憩日です。セットを記録すると自動で実施日に切り替わります。</div>' : ''}
    `;

    $('#toggleRestBtn').addEventListener('click', () => {
      if (data.restDays[selectedDate]) {
        delete data.restDays[selectedDate];
        toast('休憩日を解除しました');
      } else {
        if (ov.exCount > 0) {
          toast('すでに記録があるため休憩日にできません');
          return;
        }
        data.restDays[selectedDate] = true;
        toast('休憩日として記録しました');
      }
      persist();
      renderHome();
    });
  }

  function renderMilestoneCard() {
    const totals = cumulativeTotals(milestoneScope);
    const kg = totals.weightedVolume;

    // Pick best matching milestone achieved or next milestone
    let achieved = null;
    let next = MILESTONES[0];
    for (let i = 0; i < MILESTONES.length; i++) {
      if (kg >= MILESTONES[i].weight) {
        achieved = MILESTONES[i];
        next = MILESTONES[i + 1] || null;
      } else {
        next = MILESTONES[i];
        break;
      }
    }

    let emoji = '🔥';
    let equivText = '最初の重量を記録してマイルストーンを解除しよう！';
    let pct = 0;
    let nextCopy = '';

    if (kg > 0) {
      if (achieved) {
        const count = Math.round((kg / achieved.weight) * 10) / 10;
        emoji = achieved.emoji;
        equivText = `${achieved.name} 約 ${count}${achieved.unit}分 を持ち上げた！`;
      } else {
        const first = MILESTONES[0];
        emoji = first.emoji;
        equivText = `${first.name}（${fmtNum(first.weight)}kg）まであと ${fmtNum(first.weight - kg)} kg！`;
      }

      if (next) {
        const base = achieved ? achieved.weight : 0;
        pct = Math.min(100, Math.max(4, Math.round(((kg - base) / (next.weight - base)) * 100)));
        nextCopy = `次：${next.emoji} ${next.name} まであと ${fmtNum(next.weight - kg)} kg`;
      } else {
        pct = 100;
        nextCopy = '👑 最強マイルストーン到達！さらに記録を伸ばそう';
      }
    } else if (totals.bodyweightReps > 0) {
      emoji = '💪';
      equivText = `自重トレーニング累計 ${fmtNum(totals.bodyweightReps)} 回達成！`;
      pct = 100;
      nextCopy = '素晴らしい継続力です！';
    }

    const repsSub = totals.bodyweightReps > 0 && kg > 0
      ? `＋ 自重 ${fmtNum(totals.bodyweightReps)} 回`
      : '';

    $('#milestoneCard').innerHTML = `
      <div class="milestone-top">
        <strong style="font-size:15px">挙上重量マイルストーン</strong>
        <div class="milestone-tabs">
          <button type="button" data-scope="month" class="${milestoneScope === 'month' ? 'active' : ''}">今月</button>
          <button type="button" data-scope="all" class="${milestoneScope === 'all' ? 'active' : ''}">累計</button>
        </div>
      </div>
      <div class="milestone-main">
        <div class="milestone-emoji">${emoji}</div>
        <div class="milestone-copy">
          <div class="milestone-volume">${fmtNum(kg)} kg</div>
          <div class="milestone-equiv">${escapeHtml(equivText)}</div>
        </div>
      </div>
      <div class="milestone-bar-track"><div class="milestone-bar-fill" style="width:${pct}%"></div></div>
      <div class="milestone-next">
        <span>${escapeHtml(nextCopy)}</span>
        <span>${escapeHtml(repsSub)}</span>
      </div>
    `;

    $('#milestoneCard').querySelectorAll('.milestone-tabs button').forEach(btn => {
      btn.addEventListener('click', () => {
        milestoneScope = btn.dataset.scope;
        renderMilestoneCard();
      });
    });
  }

  function renderRecoveryGrid() {
    const recent7 = lastNDates(selectedDate, 7);
    const grid = $('#recoveryGrid');
    grid.innerHTML = '';

    MUSCLE_GROUPS.forEach(group => {
      const lastDate = lastTrainedDateForMuscle(group, selectedDate);
      let badge = '未実施';
      let status = '🎯 まずは挑戦！';
      let cardClass = '';

      if (lastDate) {
        const diff = daysBetween(lastDate, selectedDate);
        if (diff === 0) {
          badge = '今日済み';
          status = '🔥 ナイスワーク！';
          cardClass = 'today';
        } else if (diff === 1) {
          badge = '昨日';
          status = '💤 超回復中';
        } else if (diff <= 4) {
          badge = `${diff}日ぶり`;
          status = '⚡ 回復完了・狙い目';
          cardClass = 'ready';
        } else {
          badge = `${diff}日ぶり`;
          status = '🎯 そろそろ実施！';
          cardClass = 'ready';
        }
      }

      const dotsHtml = recent7.map(d => {
        if (muscleDoneOn(d, group)) {
          return `<span class="rec-dot ${d === selectedDate ? 'done-today' : 'done'}" title="${fmtShortDate(d)} 実施"></span>`;
        }
        if (data.restDays[d]) {
          return `<span class="rec-dot rest" title="${fmtShortDate(d)} 休憩"></span>`;
        }
        return `<span class="rec-dot" title="${fmtShortDate(d)}"></span>`;
      }).join('');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `recovery-card ${cardClass}`;
      btn.innerHTML = `
        <div class="recovery-head">
          <span class="recovery-name">${group}</span>
          <span class="recovery-days">${badge}</span>
        </div>
        <div class="recovery-status">${status}</div>
        <div class="recovery-dots" aria-hidden="true">${dotsHtml}</div>
      `;
      btn.addEventListener('click', () => {
        muscleFilter = group;
        renderExercisesList();
        showScreen('exercisesScreen');
      });
      grid.appendChild(btn);
    });
  }

  function renderTodayExerciseList() {
    $('#todayLogHeading').textContent = selectedDate === today ? '今日のトレーニング' : `${fmtShortDate(selectedDate)} のトレーニング`;
    const box = $('#todayExerciseList');
    box.innerHTML = '';

    const dayWorkouts = data.workouts[selectedDate] || {};
    const doneIds = Object.keys(dayWorkouts).filter(id =>
      data.exercises.some(e => e.id === id) && (dayWorkouts[id] || []).some(isValidSet)
    );

    if (!doneIds.length) {
      box.innerHTML = '<div class="empty">まだ記録がありません。「＋ 記録する」から1セット目のPRに挑戦しましょう！</div>';
      return;
    }

    doneIds.forEach(id => {
      const ex = data.exercises.find(e => e.id === id);
      const m = computeSetsMetrics(ex, dayWorkouts[id]);
      const pr = didSetPRonDate(ex, selectedDate);
      const prBadge = pr.single && pr.total
        ? '<span class="status-tag pr">👑 W新記録</span>'
        : pr.single || pr.total
          ? '<span class="status-tag pr">🏆 PR更新</span>'
          : '<span class="status-tag done">記録済み</span>';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'exercise-card';
      btn.innerHTML = `
        <div class="exercise-card-main">
          <div class="exercise-card-title">
            <strong>${escapeHtml(ex.name)}</strong>
            <span class="muscle-tag">${escapeHtml(ex.muscleGroup)}</span>
          </div>
          <div class="pr-mini-row">
            <span>最大セット <b>${fmtNum(m.maxSet)} ${m.unit}</b></span>
            <span>合計 <b>${fmtNum(m.total)} ${m.unit}</b></span>
          </div>
        </div>
        <div class="exercise-card-right">${prBadge}</div>
      `;
      btn.addEventListener('click', () => openExercise(ex.id));
      box.appendChild(btn);
    });
  }

  // ---------------------------------------------------------------------------
  // Exercises List Screen
  // ---------------------------------------------------------------------------
  function renderExercisesList() {
    $('#exercisesDateSub').textContent = `${fmtFullDate(selectedDate)} の記録`;

    // Filter pills
    const filterBar = $('#muscleFilterBar');
    filterBar.innerHTML = '';
    ['すべて', ...MUSCLE_GROUPS].forEach(g => {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `filter-pill ${muscleFilter === g ? 'active' : ''}`;
      pill.textContent = g;
      pill.addEventListener('click', () => {
        muscleFilter = g;
        renderExercisesList();
      });
      filterBar.appendChild(pill);
    });

    const list = $('#exerciseList');
    list.innerHTML = '';

    if (!data.exercises.length) {
      const presetBox = document.createElement('div');
      presetBox.className = 'preset-box';
      presetBox.innerHTML = `
        <h3>まずは種目を登録しよう！</h3>
        <p class="help" style="margin-bottom:8px">定番種目をワンタップで追加するか、右上の「＋ 種目」から自由に追加できます。</p>
        <div class="preset-grid"></div>
      `;
      const grid = presetBox.querySelector('.preset-grid');
      STARTER_PRESETS.forEach(p => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'preset-chip';
        chip.textContent = `＋ ${p.name}（${p.muscleGroup}）`;
        chip.addEventListener('click', () => {
          data.exercises.push({
            id: 'ex_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            name: p.name,
            type: p.type,
            muscleGroup: p.muscleGroup
          });
          persist();
          renderExercisesList();
          toast(`「${p.name}」を追加しました`);
        });
        grid.appendChild(chip);
      });
      list.appendChild(presetBox);
      return;
    }

    const filtered = muscleFilter === 'すべて'
      ? data.exercises
      : data.exercises.filter(e => e.muscleGroup === muscleFilter);

    if (!filtered.length) {
      list.innerHTML = `<div class="empty">「${escapeHtml(muscleFilter)}」の種目はまだありません。右上の「＋ 種目」から追加できます。</div>`;
      return;
    }

    filtered.forEach(ex => {
      const allPr = getAllTimePRs(ex, selectedDate);
      const todaySets = (data.workouts[selectedDate]?.[ex.id] || []).filter(isValidSet);
      const todayPr = didSetPRonDate(ex, selectedDate);
      const unit = exerciseUnit(ex);

      let rightBadge = '<span class="status-tag">挑戦する ›</span>';
      if (todaySets.length) {
        if (todayPr.single && todayPr.total) rightBadge = '<span class="status-tag pr">👑 W新記録</span>';
        else if (todayPr.single || todayPr.total) rightBadge = '<span class="status-tag pr">🏆 PR更新</span>';
        else rightBadge = '<span class="status-tag done">実施済み ✓</span>';
      }

      const singlePrText = allPr.bestSingle ? `${fmtNum(allPr.bestSingle.value)} ${unit}` : '未記録';
      const totalPrText = allPr.bestTotal ? `${fmtNum(allPr.bestTotal.value)} ${unit}` : '未記録';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'exercise-card';
      btn.innerHTML = `
        <div class="exercise-card-main">
          <div class="exercise-card-title">
            <strong>${escapeHtml(ex.name)}</strong>
            <span class="muscle-tag">${escapeHtml(ex.muscleGroup)}</span>
          </div>
          <div class="pr-mini-row">
            <span>1セットPR <b>${singlePrText}</b></span>
            <span>トータルPR <b>${totalPrText}</b></span>
          </div>
        </div>
        <div class="exercise-card-right">${rightBadge}</div>
      `;
      btn.addEventListener('click', () => openExercise(ex.id));
      list.appendChild(btn);
    });
  }

  // ---------------------------------------------------------------------------
  // Exercise Recording Screen & 2-Stage PR Challenge
  // ---------------------------------------------------------------------------
  function openExercise(exId) {
    const ex = data.exercises.find(e => e.id === exId);
    if (!ex) return;

    currentExerciseId = exId;
    manualStageView = null;
    selectedChartPoints = { single: null, total: null };

    const existing = data.workouts[selectedDate]?.[exId] || [];
    if (existing.length) {
      editingSets = existing.map(s => ({
        weight: s.weight ?? '',
        reps: s.reps ?? '',
        done: s.done !== false
      }));
    } else {
      editingSets = [ex.type === 'bodyweight' ? { reps: '', done: false } : { weight: '', reps: '', done: false }];
    }

    // Track whether PRs were already achieved when opening this date so we don't re-pop on revisit
    const prior = getPriorPRs(ex, selectedDate);
    const initialMetrics = computeSetsMetrics(ex, existing);
    sessionCelebrations = {
      key: `${selectedDate}:${exId}`,
      singleDone: !!(prior.bestSingle && initialMetrics && initialMetrics.maxSet > prior.bestSingle.value),
      totalDone: !!(prior.bestTotal && initialMetrics && initialMetrics.total > prior.bestTotal.value)
    };

    $('#exerciseTitle').textContent = ex.name;
    $('#exerciseMeta').textContent = `${fmtShortDate(selectedDate)} ・ ${ex.muscleGroup} ・ ${ex.type === 'bodyweight' ? '自重' : '重量'}`;

    renderPrChallenge();
    renderSetsEditor();
    renderExerciseCharts();
    renderRecentHistory();
    showScreen('exerciseScreen');
  }

  function saveCurrentSets(options = {}) {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;

    const cleaned = editingSets
      .map(s => ex.type === 'bodyweight'
        ? { reps: s.reps === '' ? '' : Number(s.reps), done: !!s.done }
        : { weight: s.weight === '' ? '' : Number(s.weight), reps: s.reps === '' ? '' : Number(s.reps), done: !!s.done }
      )
      .filter(isValidSet);

    if (!data.workouts[selectedDate]) data.workouts[selectedDate] = {};
    if (cleaned.length) {
      data.workouts[selectedDate][ex.id] = cleaned;
      delete data.restDays[selectedDate];
    } else {
      delete data.workouts[selectedDate][ex.id];
      if (!Object.keys(data.workouts[selectedDate]).length) delete data.workouts[selectedDate];
    }

    persist();
    const badge = $('#autoSaveBadge');
    badge.textContent = '✓ 保存済み';
    if (!options.skipCharts) {
      renderExerciseCharts();
      renderRecentHistory();
    }
  }

  function activeStageNumber() {
    if (manualStageView === 1 || manualStageView === 2) return manualStageView;
    const set1Done = !!(editingSets[0] && editingSets[0].done && isValidSet(editingSets[0]));
    return set1Done ? 2 : 1;
  }

  function renderPrChallenge() {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;

    const unit = exerciseUnit(ex);
    const prior = getPriorPRs(ex, selectedDate);
    const m = computeSetsMetrics(ex, editingSets) || { total: 0, maxSet: 0, validCount: 0 };
    const set1Vol = editingSets[0] ? setVolume(ex, editingSets[0]) : 0;
    const set1Done = !!(editingSets[0] && editingSets[0].done && isValidSet(editingSets[0]));
    const stage = activeStageNumber();

    const singleBeaten = !!(prior.bestSingle && m.maxSet > prior.bestSingle.value);
    const totalBeaten = !!(prior.bestTotal && m.total > prior.bestTotal.value);

    const card = $('#prChallengeCard');
    const isGold = (stage === 1 && singleBeaten) || (stage === 2 && totalBeaten);
    card.className = `pr-challenge ${isGold ? 'stage-pr' : stage === 1 ? 'stage-1' : 'stage-2'}`;

    const stage1Check = set1Done ? (singleBeaten ? '🏆' : '✓') : '🔥';
    const stage2Check = totalBeaten ? '🏆' : '⚡';

    let bodyHtml = '';

    if (stage === 1) {
      const target = prior.bestSingle;
      const focusVol = Math.max(set1Vol, m.maxSet);
      const pct = target ? Math.min(100, Math.round((focusVol / target.value) * 100)) : (focusVol > 0 ? 100 : 0);

      let coachText = '';
      if (!target) {
        coachText = focusVol > 0
          ? `✨ 今回の1セット目：${fmtNum(focusVol)} ${unit} —「✓」を押してSTAGE 2へ！`
          : '🚀 まずは1セット目で基準となる最高記録を刻もう！';
      } else if (focusVol === 0) {
        coachText = `まずは1セット目で ${fmtNum(target.value)} ${unit} 超えを目指そう！`;
      } else if (focusVol > target.value) {
        const diff = Math.round((focusVol - target.value) * 10) / 10;
        coachText = set1Done
          ? `🏆 1セット最大ボリューム新記録！ +${fmtNum(diff)} ${unit}`
          : `🔥 新記録ペース（+${fmtNum(diff)} ${unit}）！「✓」を押して確定しよう`;
      } else if (focusVol === target.value) {
        coachText = `⚡ 自己ベストタイ！あと1回 or 少し重くすれば単独新記録！`;
      } else {
        const remain = Math.round((target.value - focusVol) * 10) / 10;
        const w = Number(editingSets[0]?.weight);
        let hint = '';
        if (ex.type === 'weighted' && w > 0) {
          const extraReps = Math.floor(remain / w) + 1;
          hint = `（${fmtNum(w)}kgならあと${extraReps}回）`;
        }
        coachText = `現在 ${fmtNum(focusVol)} ${unit} — 新記録まであと ${fmtNum(remain)} ${unit}${hint}`;
      }

      bodyHtml = `
        <div class="stage-eyebrow">STAGE 1 / 2 ・ 単一セット自己ベスト挑戦</div>
        <h3 class="stage-headline">${target ? '1セット目の最大ボリュームを目指そう！' : '初挑戦！1セット目で基準レコードを作ろう'}</h3>
        <div class="stage-target-box">
          <div class="stage-target-label">これまでの最大単一セットボリューム</div>
          <div class="stage-target-value-row">
            <div class="stage-target-big">${target ? `${fmtNum(target.value)} ${unit}` : '記録なし'}</div>
            <div class="stage-target-sub">${target ? `${escapeHtml(target.detail)}（${fmtShortDate(target.date)}）` : '今日が最初のPR！'}</div>
          </div>
          <div class="stage-progress-track">
            <div class="stage-progress-fill ${singleBeaten ? 'beaten' : ''}" style="width:${pct}%"></div>
          </div>
          <div class="stage-coach">${escapeHtml(coachText)}</div>
        </div>
      `;
    } else {
      const target = prior.bestTotal;
      const pct = target ? Math.min(100, Math.round((m.total / target.value) * 100)) : (m.total > 0 ? 100 : 0);

      // Suggest reps based on latest entered weight
      const lastWeighted = [...editingSets].reverse().find(s => Number(s.weight) > 0);
      const refWeight = Number(lastWeighted?.weight) || 0;

      let coachText = '';
      if (!target) {
        coachText = `✨ 現在の全セット合計：${fmtNum(m.total)} ${unit} — 積み上げて初回トータルPRを作ろう！`;
      } else if (m.total > target.value) {
        const diff = Math.round((m.total - target.value) * 10) / 10;
        coachText = singleBeaten
          ? `👑 DOUBLE PR 達成！トータル +${fmtNum(diff)} ${unit} 更新！`
          : `🏆 トータルボリューム新記録達成！ +${fmtNum(diff)} ${unit}`;
      } else if (m.total === target.value) {
        coachText = `⚡ トータル自己ベストタイ！あと1回でも追加すれば新記録！`;
      } else {
        const remain = Math.round((target.value - m.total) * 10) / 10;
        let hint = '';
        if (ex.type === 'weighted' && refWeight > 0) {
          const repsNeeded = Math.floor(remain / refWeight) + 1;
          hint = `（${fmtNum(refWeight)}kg ならあと ${repsNeeded}回）`;
        } else if (ex.type === 'bodyweight') {
          hint = `（あと ${Math.floor(remain) + 1}回）`;
        }
        coachText = `現在 ${fmtNum(m.total)} ${unit}（${pct}%）— 新記録まであと ${fmtNum(remain)} ${unit}${hint}`;
      }

      const stage1SummaryPill = singleBeaten
        ? `<span class="stage-badge gold">🏆 STAGE 1 新記録（${fmtNum(m.maxSet)} ${unit}）</span>`
        : `<span class="stage-badge">STAGE 1 最大セット：${fmtNum(m.maxSet)} ${unit}</span>`;

      bodyHtml = `
        <div class="stage-eyebrow">STAGE 2 / 2 ・ 全セット合計ボリューム挑戦</div>
        <h3 class="stage-headline">${totalBeaten ? 'トータルボリューム新記録達成！' : '次は全体ボリュームの更新を目指そう！'}</h3>
        <div class="stage-target-box">
          <div class="stage-target-label">これまでの最大トータルボリューム（全セット合計）</div>
          <div class="stage-target-value-row">
            <div class="stage-target-big">${target ? `${fmtNum(target.value)} ${unit}` : '記録なし'}</div>
            <div class="stage-target-sub">${target ? `${fmtShortDate(target.date)} の記録` : '今日が最初のトータルPR！'}</div>
          </div>
          <div class="stage-progress-track">
            <div class="stage-progress-fill ${totalBeaten ? 'beaten' : ''}" style="width:${pct}%"></div>
          </div>
          <div class="stage-coach">${escapeHtml(coachText)}</div>
        </div>
        <div class="stage-pill-row">
          ${stage1SummaryPill}
          ${totalBeaten ? '<span class="stage-badge gold">🏆 STAGE 2 トータル新記録</span>' : ''}
        </div>
      `;
    }

    card.innerHTML = `
      <div class="stage-stepper">
        <button type="button" class="stage-tab ${stage === 1 ? 'active' : ''}" data-stage="1">
          <span>1. 単一セット最大</span><span>${stage1Check}</span>
        </button>
        <button type="button" class="stage-tab ${stage === 2 ? 'active' : ''}" data-stage="2">
          <span>2. 全セット合計</span><span>${stage2Check}</span>
        </button>
      </div>
      ${bodyHtml}
    `;

    card.querySelectorAll('.stage-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        manualStageView = Number(btn.dataset.stage);
        renderPrChallenge();
      });
    });
  }

  function renderSetsEditor() {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;

    const unit = exerciseUnit(ex);
    const prior = getPriorPRs(ex, selectedDate);
    const isBody = ex.type === 'bodyweight';

    $('#setsCardTitle').textContent = `${fmtShortDate(selectedDate)} のセット`;
    $('#setHeader').className = `set-header ${isBody ? 'bodyweight' : ''}`;
    $('#setHeader').innerHTML = isBody
      ? '<div>Set</div><div>回数</div><div>完了</div><div></div>'
      : '<div>Set</div><div>重量 (kg)</div><div>回数</div><div>完了</div><div></div>';

    const container = $('#setsContainer');
    container.innerHTML = '';

    editingSets.forEach((s, idx) => {
      const vol = setVolume(ex, s);
      const isSinglePr = !!(prior.bestSingle && vol > prior.bestSingle.value);
      const isFirstFocus = idx === 0 && !s.done;

      const item = document.createElement('div');
      item.className = `set-item ${isSinglePr && s.done ? 'pr-set' : s.done ? 'done' : isFirstFocus ? 'first-focus' : ''}`;

      const row = document.createElement('div');
      row.className = `set-row ${isBody ? 'bodyweight' : ''}`;

      const no = document.createElement('div');
      no.className = 'set-no';
      no.textContent = `#${idx + 1}`;
      row.appendChild(no);

      let weightInput = null;
      if (!isBody) {
        weightInput = document.createElement('input');
        weightInput.type = 'number';
        weightInput.min = '0';
        weightInput.step = '0.5';
        weightInput.inputMode = 'decimal';
        weightInput.placeholder = '重量';
        weightInput.value = s.weight ?? '';
        weightInput.setAttribute('aria-label', `${idx + 1}セット目の重量`);
        weightInput.addEventListener('input', () => {
          s.weight = weightInput.value;
          onSetInputChanged(item, ex, s, prior);
        });
        row.appendChild(weightInput);
      }

      const repsInput = document.createElement('input');
      repsInput.type = 'number';
      repsInput.min = '0';
      repsInput.step = '1';
      repsInput.inputMode = 'numeric';
      repsInput.placeholder = '回数';
      repsInput.value = s.reps ?? '';
      repsInput.setAttribute('aria-label', `${idx + 1}セット目の回数`);
      repsInput.addEventListener('input', () => {
        s.reps = repsInput.value;
        onSetInputChanged(item, ex, s, prior);
      });
      row.appendChild(repsInput);

      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = `set-done-btn ${s.done ? 'checked' : ''}`;
      doneBtn.textContent = '✓';
      doneBtn.setAttribute('aria-label', `${idx + 1}セット目を完了`);
      doneBtn.addEventListener('click', () => handleSetCompleteToggle(idx));
      row.appendChild(doneBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'set-del-btn';
      delBtn.textContent = '×';
      delBtn.setAttribute('aria-label', `${idx + 1}セット目を削除`);
      delBtn.addEventListener('click', () => {
        editingSets.splice(idx, 1);
        if (!editingSets.length) {
          editingSets = [isBody ? { reps: '', done: false } : { weight: '', reps: '', done: false }];
        }
        saveCurrentSets();
        renderSetsEditor();
        renderPrChallenge();
      });
      row.appendChild(delBtn);

      const submeta = document.createElement('div');
      submeta.className = 'set-submeta';
      submeta.innerHTML = buildSetSubmetaHtml(idx, ex, s, prior, unit);

      item.append(row, submeta);
      container.appendChild(item);
    });

    updateLiveMetrics();
  }

  function buildSetSubmetaHtml(idx, ex, s, prior, unit) {
    const vol = setVolume(ex, s);
    const isSinglePr = !!(prior.bestSingle && vol > prior.bestSingle.value);
    const leftTag = idx === 0
      ? (s.done ? 'STAGE 1 完了' : '🔥 STAGE 1：1セット最大ボリューム狙い')
      : (s.done ? '完了' : 'STAGE 2：トータル積み上げ');
    const rightVal = vol > 0
      ? `${fmtNum(vol)} ${unit}${isSinglePr ? ' <span class="set-pr-badge">PR!</span>' : ''}`
      : '未入力';
    return `<span>${leftTag}</span><span>${rightVal}</span>`;
  }

  function onSetInputChanged(itemEl, ex, s, prior) {
    const idx = editingSets.indexOf(s);
    const submeta = itemEl.querySelector('.set-submeta');
    if (submeta) submeta.innerHTML = buildSetSubmetaHtml(idx, ex, s, prior, exerciseUnit(ex));
    updateLiveMetrics();
    renderPrChallenge();
    if (s.done && isValidSet(s)) {
      saveCurrentSets();
    } else {
      $('#autoSaveBadge').textContent = '編集中…';
    }
  }

  function handleSetCompleteToggle(idx) {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;
    const s = editingSets[idx];

    if (!s.done) {
      if (!isValidSet(s)) {
        toast(ex.type === 'bodyweight' ? '回数を入力してから ✓ を押してください' : '重量と回数を入力してから ✓ を押してください');
        return;
      }
      s.done = true;

      // Auto-advance from Stage 1 -> Stage 2 when Set 1 is completed!
      const transitionedToStage2 = idx === 0;
      if (transitionedToStage2) {
        manualStageView = null;
        if (editingSets.length === 1) {
          editingSets.push(
            ex.type === 'bodyweight'
              ? { reps: '', done: false }
              : { weight: s.weight ?? '', reps: '', done: false }
          );
        }
      }

      saveCurrentSets();
      renderSetsEditor();
      renderPrChallenge();

      // Evaluate PR Celebrations!
      const prior = getPriorPRs(ex, selectedDate);
      const m = computeSetsMetrics(ex, editingSets);
      const unit = exerciseUnit(ex);

      const hitSinglePr = !!(prior.bestSingle && m && m.maxSet > prior.bestSingle.value && !sessionCelebrations.singleDone);
      const hitTotalPr = !!(prior.bestTotal && m && m.total > prior.bestTotal.value && !sessionCelebrations.totalDone);

      if (hitSinglePr && hitTotalPr) {
        sessionCelebrations.singleDone = true;
        sessionCelebrations.totalDone = true;
        showPrPopup({
          icon: '👑',
          tag: 'DOUBLE PERSONAL RECORD!',
          title: 'ダブル自己ベスト更新！',
          detail: `最大セット ${fmtNum(m.maxSet)} ${unit} ／ トータル ${fmtNum(m.total)} ${unit}`,
          nextText: '1セット最大も全体ボリュームも両方塗り替えました！最高です！',
          gold: true
        });
      } else if (hitSinglePr) {
        sessionCelebrations.singleDone = true;
        const diff = Math.round((m.maxSet - prior.bestSingle.value) * 10) / 10;
        const nextMsg = prior.bestTotal
          ? `⚡ 次はSTAGE 2！これまでの最大トータル ${fmtNum(prior.bestTotal.value)} ${unit} 超えを目指そう！`
          : '⚡ STAGE 2突入！このままトータルボリュームも積み上げよう！';
        showPrPopup({
          icon: '🔥',
          tag: 'STAGE 1 NEW RECORD!',
          title: '1セット最大ボリューム更新！',
          detail: `${fmtNum(prior.bestSingle.value)} ${unit} → ${fmtNum(m.maxSet)} ${unit}（+${fmtNum(diff)} ${unit}）`,
          nextText: nextMsg,
          gold: false
        });
      } else if (hitTotalPr) {
        sessionCelebrations.totalDone = true;
        const diff = Math.round((m.total - prior.bestTotal.value) * 10) / 10;
        showPrPopup({
          icon: '🏆',
          tag: 'STAGE 2 NEW RECORD!',
          title: 'トータルボリューム更新！',
          detail: `${fmtNum(prior.bestTotal.value)} ${unit} → ${fmtNum(m.total)} ${unit}（+${fmtNum(diff)} ${unit}）`,
          nextText: sessionCelebrations.singleDone
            ? '👑 今日は1セット最大とトータルのダブルPR達成です！'
            : '全セットの合計記録を塗り替えました！さらに伸ばしてもOK！',
          gold: true
        });
      } else if (transitionedToStage2) {
        vibrate(25);
        toast(prior.bestTotal
          ? `⚡ STAGE 2突入！目標トータル ${fmtNum(prior.bestTotal.value)} ${unit} を目指そう`
          : '⚡ 1セット目完了！2セット目以降でトータルを伸ばそう');
      } else {
        vibrate(15);
        toast(`${idx + 1}セット目を記録しました`);
      }
    } else {
      s.done = false;
      saveCurrentSets();
      renderSetsEditor();
      renderPrChallenge();
    }
  }

  function updateLiveMetrics() {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;
    const unit = exerciseUnit(ex);
    const m = computeSetsMetrics(ex, editingSets) || { total: 0, maxSet: 0 };
    $('#metricSingleLabel').textContent = ex.type === 'bodyweight' ? '1セット最大回数' : '1セット最大ボリューム';
    $('#metricTotalLabel').textContent = ex.type === 'bodyweight' ? '全セット合計回数' : '全セット合計ボリューム';
    $('#metricSingleValue').textContent = `${fmtNum(m.maxSet)} ${unit}`;
    $('#metricTotalValue').textContent = `${fmtNum(m.total)} ${unit}`;
  }

  function renderExerciseCharts() {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;

    const unit = exerciseUnit(ex);
    $('#singleChartTitle').textContent = ex.type === 'bodyweight' ? '最大セット回数' : '最大セットボリューム';
    $('#totalChartTitle').textContent = ex.type === 'bodyweight' ? '合計回数' : '総ボリューム';

    const tabs = $('#chartPeriodTabs');
    tabs.innerHTML = '';
    [['day', '実施日'], ['week', '週別'], ['month', '月別']].forEach(([mode, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = chartPeriod === mode ? 'active' : '';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        chartPeriod = mode;
        selectedChartPoints = { single: null, total: null };
        renderExerciseCharts();
      });
      tabs.appendChild(btn);
    });

    const series = buildExerciseSeries(ex, chartPeriod);
    renderCleanChart({
      mountEl: $('#singleChartMount'),
      inspectorEl: $('#singleChartInspector'),
      prChipEl: $('#singleChartPrChip'),
      series,
      valueKey: 'single',
      unit,
      color: '#ea580c',
      areaId: 'gradSingle',
      kind: 'single'
    });

    renderCleanChart({
      mountEl: $('#totalChartMount'),
      inspectorEl: $('#totalChartInspector'),
      prChipEl: $('#totalChartPrChip'),
      series,
      valueKey: 'total',
      unit,
      color: '#059669',
      areaId: 'gradTotal',
      kind: 'total'
    });
  }

  function renderRecentHistory() {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;
    const unit = exerciseUnit(ex);
    const mount = $('#recentHistoryMount');
    const daily = buildExerciseSeries(ex, 'day').slice(-5).reverse();

    if (!daily.length) {
      mount.innerHTML = '<div class="empty">まだ履歴がありません</div>';
      return;
    }

    mount.innerHTML = `<div class="history-list">${daily.map(p => `
      <div class="history-row">
        <div class="history-row-top">
          <strong>${escapeHtml(p.fullDate)}</strong>
          <b>最大 ${fmtNum(p.single)} ${unit} ／ 合計 ${fmtNum(p.total)} ${unit}</b>
        </div>
        <div class="history-sets">${escapeHtml(p.allSetsText)}</div>
      </div>
    `).join('')}</div>`;
  }

  // ---------------------------------------------------------------------------
  // Add / Edit Exercise Modal
  // ---------------------------------------------------------------------------
  function openExerciseModal(exId = null) {
    editingModalExerciseId = exId;
    const isEdit = !!exId;
    const ex = isEdit ? data.exercises.find(e => e.id === exId) : null;

    $('#exerciseModalTitle').textContent = isEdit ? '種目を編集' : '種目を追加';
    $('#modalExerciseName').value = ex ? ex.name : '';
    $('#modalExerciseType').value = ex ? ex.type : 'weighted';
    $('#modalExerciseType').disabled = isEdit; // avoid corrupting historical units
    $('#modalExerciseMuscle').value = ex ? ex.muscleGroup : (MUSCLE_GROUPS.includes(muscleFilter) ? muscleFilter : '胸');
    $('#deleteExerciseBtn').hidden = !isEdit;
    $('#exerciseModal').hidden = false;
    setTimeout(() => $('#modalExerciseName').focus(), 40);
  }

  function closeExerciseModal() {
    $('#exerciseModal').hidden = true;
    editingModalExerciseId = null;
  }

  function saveExerciseFromModal() {
    const name = $('#modalExerciseName').value.trim();
    const type = $('#modalExerciseType').value;
    const muscleGroup = $('#modalExerciseMuscle').value;
    if (!name) {
      toast('種目名を入力してください');
      return;
    }

    if (editingModalExerciseId) {
      const ex = data.exercises.find(e => e.id === editingModalExerciseId);
      if (ex) {
        ex.name = name;
        ex.muscleGroup = muscleGroup;
        persist();
        $('#exerciseTitle').textContent = ex.name;
        $('#exerciseMeta').textContent = `${fmtShortDate(selectedDate)} ・ ${ex.muscleGroup} ・ ${ex.type === 'bodyweight' ? '自重' : '重量'}`;
        renderExercisesList();
        renderHome();
        toast('種目を更新しました');
      }
    } else {
      const newEx = {
        id: 'ex_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name,
        type,
        muscleGroup
      };
      data.exercises.push(newEx);
      persist();
      renderExercisesList();
      toast(`「${name}」を追加しました`);
    }
    closeExerciseModal();
  }

  function deleteExerciseFromModal() {
    const ex = data.exercises.find(e => e.id === editingModalExerciseId);
    if (!ex) return;
    if (!confirm(`「${ex.name}」とこの種目の全記録を削除しますか？`)) return;

    data.exercises = data.exercises.filter(e => e.id !== ex.id);
    Object.keys(data.workouts).forEach(d => {
      if (data.workouts[d]) {
        delete data.workouts[d][ex.id];
        if (!Object.keys(data.workouts[d]).length) delete data.workouts[d];
      }
    });
    persist();
    closeExerciseModal();
    renderHome();
    renderExercisesList();
    showScreen('exercisesScreen');
    toast('種目を削除しました');
  }

  // ---------------------------------------------------------------------------
  // GitHub Private Gist Cloud Sync (Zero-cost Supabase Replacement)
  // ---------------------------------------------------------------------------
  function gistHeaders(token) {
    return {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    };
  }

  function isGistConnected() {
    return !!(gistConfig.token && gistConfig.gistId);
  }

  function formatSyncTime(iso) {
    if (!iso) return 'まだありません';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function renderSyncBadges(overrideText = null, state = null) {
    const connected = isGistConnected();
    const dot = $('#syncDot');
    const pill = $('#gistStatusBadge');

    const label = overrideText || (connected ? 'Gist同期 ON' : '端末保存');
    const cls = state || (connected ? 'ok' : '');

    if (dot) {
      dot.textContent = label;
      dot.className = `sync-badge ${cls}`;
    }
    if (pill) {
      pill.textContent = overrideText || (connected ? '自動同期 ON' : '未接続');
      pill.className = `status-pill ${cls}`;
    }
  }

  function renderSettings() {
    const connected = isGistConnected();
    $('#gistTokenInput').value = gistConfig.token || '';
    $('#gistIdInput').value = gistConfig.gistId || '';
    $('#gistLastSyncRow').hidden = !connected;
    $('#gistLastSyncText').textContent = formatSyncTime(gistConfig.lastSyncAt);
    $('#gistPullBtn').hidden = !connected;
    $('#gistConnectedActions').hidden = !connected;
    $('#gistConnectBtn').textContent = connected ? '設定を更新' : '接続して同期';

    const workoutDays = Object.keys(data.workouts).length;
    $('#settingsStats').textContent = `登録種目：${data.exercises.length}件 ／ 実施日数：${workoutDays}日`;
    renderSyncBadges();
  }

  async function findExistingGistId(token) {
    const res = await fetch('https://api.github.com/gists?per_page=100', {
      headers: gistHeaders(token)
    });
    if (!res.ok) throw new Error(`GitHub認証エラー (${res.status})：トークンとgist権限を確認してください`);
    const list = await res.json();
    const match = list.find(g => g.files && Object.prototype.hasOwnProperty.call(g.files, GIST_FILENAME));
    return match ? match.id : '';
  }

  async function fetchGistData(token, gistId) {
    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
      headers: gistHeaders(token)
    });
    if (!res.ok) throw new Error(`Gistの読み込みに失敗しました (${res.status})`);
    const gist = await res.json();
    const file = gist.files?.[GIST_FILENAME];
    if (!file) throw new Error(`このGistに ${GIST_FILENAME} が見つかりません`);
    const content = file.truncated && file.raw_url
      ? await (await fetch(file.raw_url)).text()
      : file.content;
    return JSON.parse(content);
  }

  async function pushToGist(showFeedback = false) {
    if (!isGistConnected()) return false;
    if (gistSyncInFlight) {
      gistSyncPending = true;
      return false;
    }
    gistSyncInFlight = true;
    gistSyncPending = false;
    renderSyncBadges('同期中…', 'ok');

    try {
      const payload = {
        app: 'workout-pr',
        version: 1,
        exportedAt: new Date().toISOString(),
        data
      };
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistConfig.gistId)}`, {
        method: 'PATCH',
        headers: gistHeaders(gistConfig.token),
        body: JSON.stringify({
          description: GIST_DESCRIPTION,
          files: {
            [GIST_FILENAME]: { content: JSON.stringify(payload, null, 2) }
          }
        })
      });
      if (!res.ok) throw new Error(`保存失敗 (${res.status})`);
      saveGistConfig({ lastSyncAt: new Date().toISOString() });
      renderSettings();
      if (showFeedback) toast('GitHub Gistへ保存しました');
      return true;
    } catch (err) {
      gistSyncPending = true;
      renderSyncBadges('同期失敗', 'warn');
      if (showFeedback) alert('クラウド保存に失敗しました。\n\n' + (err.message || '通信エラー'));
      return false;
    } finally {
      gistSyncInFlight = false;
      if (gistSyncPending && navigator.onLine) {
        clearTimeout(gistSyncTimer);
        gistSyncTimer = setTimeout(() => pushToGist(false), 6000);
      }
    }
  }

  function scheduleGistSync() {
    if (!isGistConnected()) return;
    gistSyncPending = true;
    clearTimeout(gistSyncTimer);
    gistSyncTimer = setTimeout(() => pushToGist(false), 2500);
  }

  async function connectGist() {
    const token = $('#gistTokenInput').value.trim();
    let gistId = $('#gistIdInput').value.trim();
    if (!token) {
      toast('GitHubトークンを入力してください');
      return;
    }

    const btn = $('#gistConnectBtn');
    btn.disabled = true;
    renderSyncBadges('接続中…', 'ok');

    try {
      if (!gistId) {
        gistId = await findExistingGistId(token);
      }

      if (gistId) {
        const remote = await fetchGistData(token, gistId);
        const remoteData = remote?.app === 'workout-pr' && remote.data ? remote.data : remote;
        const localEmpty = data.exercises.length === 0 && Object.keys(data.workouts).length === 0;

        saveGistConfig({ token, gistId, lastSyncAt: new Date().toISOString() });

        if (localEmpty || confirm('既存のクラウドバックアップが見つかりました。\nクラウドのデータでこの端末を復元しますか？\n（「キャンセル」を押すと、この端末のデータでクラウドを上書きします）')) {
          data = normalizeData(remoteData);
          persist({ skipSync: true });
          renderHome();
          renderExercisesList();
          toast('クラウドから復元して接続しました');
        } else {
          await pushToGist(false);
          toast('この端末のデータでクラウドを更新しました');
        }
      } else {
        // Create new private Gist
        const payload = {
          app: 'workout-pr',
          version: 1,
          exportedAt: new Date().toISOString(),
          data
        };
        const res = await fetch('https://api.github.com/gists', {
          method: 'POST',
          headers: gistHeaders(token),
          body: JSON.stringify({
            description: GIST_DESCRIPTION,
            public: false,
            files: {
              [GIST_FILENAME]: { content: JSON.stringify(payload, null, 2) }
            }
          })
        });
        if (!res.ok) throw new Error(`Gist作成エラー (${res.status})：トークンに gist 権限があるか確認してください`);
        const created = await res.json();
        saveGistConfig({ token, gistId: created.id, lastSyncAt: new Date().toISOString() });
        toast('非公開Gistを作成し、自動同期をONにしました！');
      }
      renderSettings();
    } catch (err) {
      renderSyncBadges('接続エラー', 'warn');
      alert('GitHub Gistに接続できませんでした。\n\n' + (err.message || '通信エラー'));
    } finally {
      btn.disabled = false;
    }
  }

  async function pullFromGist() {
    if (!isGistConnected()) return;
    if (!confirm('現在の端末データをクラウド（GitHub Gist）の内容で置き換えますか？')) return;
    renderSyncBadges('復元中…', 'ok');
    try {
      const remote = await fetchGistData(gistConfig.token, gistConfig.gistId);
      const remoteData = remote?.app === 'workout-pr' && remote.data ? remote.data : remote;
      data = normalizeData(remoteData);
      persist({ skipSync: true });
      saveGistConfig({ lastSyncAt: new Date().toISOString() });
      renderHome();
      renderExercisesList();
      renderSettings();
      toast('クラウドから復元しました');
    } catch (err) {
      renderSyncBadges('復元失敗', 'warn');
      alert('復元に失敗しました。\n\n' + (err.message || '通信エラー'));
    }
  }

  // ---------------------------------------------------------------------------
  // JSON Export / Import
  // ---------------------------------------------------------------------------
  function exportJsonBackup() {
    const payload = {
      app: 'workout-pr',
      version: 1,
      exportedAt: new Date().toISOString(),
      data
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workout-pr-backup-${today}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('JSONバックアップを書き出しました');
  }

  // ---------------------------------------------------------------------------
  // Event Wiring
  // ---------------------------------------------------------------------------
  $('#datePrev').addEventListener('click', () => selectDate(shiftDate(selectedDate, -1)));
  $('#dateNext').addEventListener('click', () => selectDate(shiftDate(selectedDate, 1)));
  $('#dateToday').addEventListener('click', () => selectDate(today));
  $('#selectedDate').addEventListener('change', e => selectDate(e.target.value));

  $('#goExercisesBtn').addEventListener('click', () => {
    muscleFilter = 'すべて';
    renderExercisesList();
    showScreen('exercisesScreen');
  });

  $('#navHome').addEventListener('click', () => { renderHome(); showScreen('homeScreen'); });
  $('#navExercises').addEventListener('click', () => { renderExercisesList(); showScreen('exercisesScreen'); });
  $('#navSettings').addEventListener('click', () => { renderSettings(); showScreen('settingsScreen'); });

  $('#exerciseBack').addEventListener('click', () => {
    renderHome();
    renderExercisesList();
    showScreen('exercisesScreen');
  });

  $('#openAddExerciseModal').addEventListener('click', () => openExerciseModal(null));
  $('#openEditExerciseModal').addEventListener('click', () => openExerciseModal(currentExerciseId));
  $('#closeExerciseModal').addEventListener('click', closeExerciseModal);
  $('#exerciseModal').addEventListener('click', e => { if (e.target.id === 'exerciseModal') closeExerciseModal(); });
  $('#saveExerciseModalBtn').addEventListener('click', saveExerciseFromModal);
  $('#deleteExerciseBtn').addEventListener('click', deleteExerciseFromModal);

  $('#addSetBtn').addEventListener('click', () => {
    const ex = data.exercises.find(e => e.id === currentExerciseId);
    if (!ex) return;
    const prev = editingSets[editingSets.length - 1];
    editingSets.push(
      ex.type === 'bodyweight'
        ? { reps: '', done: false }
        : { weight: prev?.weight ?? '', reps: '', done: false }
    );
    renderSetsEditor();
    renderPrChallenge();
  });

  $('#prPopClose').addEventListener('click', () => { $('#prPopOverlay').hidden = true; });
  $('#prPopOverlay').addEventListener('click', e => { if (e.target.id === 'prPopOverlay') $('#prPopOverlay').hidden = true; });

  $('#gistConnectBtn').addEventListener('click', connectGist);
  $('#gistPushBtn').addEventListener('click', () => pushToGist(true));
  $('#gistPullBtn').addEventListener('click', pullFromGist);
  $('#gistDisconnectBtn').addEventListener('click', () => {
    if (!confirm('GitHub Gistとの自動同期を解除しますか？（端末のデータは消えません）')) return;
    saveGistConfig({ token: '', gistId: '', lastSyncAt: '' });
    renderSettings();
    toast('クラウド同期を解除しました');
  });

  $('#exportJsonBtn').addEventListener('click', exportJsonBackup);
  $('#importJsonBtn').addEventListener('click', () => $('#importJsonFile').click());
  $('#importJsonFile').addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!confirm('現在のデータをバックアップ内容で置き換えますか？')) return;
    try {
      const parsed = JSON.parse(await file.text());
      const candidate = parsed?.app === 'workout-pr' && parsed.data ? parsed.data : parsed;
      if (!candidate || !Array.isArray(candidate.exercises)) throw new Error('このアプリのバックアップ形式ではありません');
      data = normalizeData(candidate);
      persist();
      renderHome();
      renderExercisesList();
      renderSettings();
      toast('バックアップから復元しました');
    } catch (err) {
      alert('復元できませんでした。\n\n' + (err.message || '読み込みエラー'));
    }
  });

  $('#resetAllDataBtn').addEventListener('click', () => {
    if (!confirm('この端末の種目・筋トレ記録をすべて消去して初期化しますか？')) return;
    data = defaultData();
    persist();
    renderHome();
    renderExercisesList();
    renderSettings();
    toast('初期化しました');
  });

  window.addEventListener('focus', () => { syncToday(); renderHome(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { syncToday(); renderHome(); } });
  window.addEventListener('online', () => { if (gistSyncPending && isGistConnected()) pushToGist(false); });

  // Expose testable helpers cleanly for automated verification
  window.__workoutPR = {
    computeNiceScale,
    getPriorPRs,
    computeSetsMetrics
  };

  // Initial render
  renderHome();
  renderExercisesList();
  renderSettings();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js').catch(() => {});
    });
  }
})();
