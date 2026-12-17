/* Expert rubric survey (v2): step-by-step bilingual ranking questionnaire.
   info -> rank sub-items of each of the 9 categories (one category per step) -> rank the 9 categories
   -> optional additions -> review & submit. Vanilla JS, no build step, works from file:// too. */
(function () {
  'use strict';

  var BANK = window.SURVEY_BANK;
  var I = window.I18N;
  // Never guess a destination if a network error dropped one of the deployment files.
  if (!BANK || !I || !window.SURVEY_CONFIG) return;
  var SCHEMA = 'expert-rubric-survey/response-v2';
  var G = {}, IT = {}, PR = {};
  BANK.groups.forEach(function (g) { G[g.id] = g; });
  BANK.items.forEach(function (x) { IT[x.id] = x; });
  BANK.probes.forEach(function (x) { PR[x.id] = x; });
  var GROUP_IDS = BANK.groups.map(function (g) { return g.id; });
  // What is ranked in each category step: its sub-items, or (single-item categories) the item's probes.
  var UNITS = {};
  BANK.groups.forEach(function (g) {
    if (g.item_ids.length >= 2) UNITS[g.id] = { level: 'rubric', ids: g.item_ids.slice(), parent_id: null };
    else UNITS[g.id] = { level: 'probe', ids: IT[g.item_ids[0]].probe_ids.slice(), parent_id: g.item_ids[0] };
  });
  var STEPS = ['info'].concat(GROUP_IDS.map(function (g) { return 'g:' + g; })).concat(['top', 'missing', 'review']);
  var AREAS = ['algebra', 'number_theory', 'geometry_topology', 'analysis', 'pde', 'probability_statistics',
    'combinatorics', 'logic_foundations', 'applied_computational', 'other'];
  var STAGES = ['phd_student', 'postdoc', 'assistant', 'associate', 'full', 'industry', 'other'];
  var YEARS = ['lt3', '3_10', '10_20', 'gt20'];
  var KEY_DRAFT = 'ers2:draft:' + BANK.version;
  var KEY_DONE = 'ers2:submitted:' + BANK.version;
  var KEY_LOCAL = 'ers2:local-response:';
  var params = new URLSearchParams(location.search);
  // Previewing a design must not read or overwrite a participant's draft or receipt.
  if (params.get('preview') === '1') { KEY_DRAFT += ':preview'; KEY_DONE += ':preview'; }
  var CFG = window.SURVEY_CONFIG;
  // Only deployment configuration can supply collectors. Never take a URL from a survey link.
  var ENDPOINTS = (CFG.endpoints && CFG.endpoints.length ? CFG.endpoints : [CFG.endpoint || ''])
    .map(function (e) { return e ? e.replace(/\/?$/, '/') : ''; })
    .filter(function (e, i, all) { return all.indexOf(e) === i && (e || location.protocol !== 'file:'); });
  var LOCAL_ONLY = params.get('offline') === '1' || !ENDPOINTS.length;
  var preferred, pending, retryTimer, retryCount = 0, lastTry = 0;

  var $main = document.getElementById('main');
  var $top = document.getElementById('topbar');
  var $status = document.getElementById('statusbar');
  var $progress = document.getElementById('progress');
  var $modal = document.getElementById('modal-root');
  var $live = document.getElementById('live');

  var S = null;
  var ui = { mode: 'checking', healthPromise: null, restored: false, storageOK: true, done: null, showEn: {}, allocating: false, allocFailed: false,
    openDetails: {}, modal: null, modalReturn: null, error: '', submitting: false };

  // ------------------------------------------------------------------ utilities
  function nowISO() { return new Date().toISOString(); }
  function rndInt(n) { var a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; }
  function uuid() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* insecure context */ }
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(s, vars) { return s.replace(/\{(\w+)\}/g, function (m, k) { return vars && k in vars ? vars[k] : m; }); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { ui.storageOK = false; return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { ui.storageOK = false; return false; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }

  // ------------------------------------------------------------------ language
  function L() { return S ? S.lang : 'bi'; }
  function pick(v, which) { return Array.isArray(v) ? v[which === 'zh' ? 0 : 1] : v; }
  function dual(zh, en, inline) {
    var l = L();
    if (l === 'zh') return '<span lang="zh-CN">' + zh + '</span>';
    if (l === 'en') return '<span lang="en">' + en + '</span>';
    if (inline) return '<span lang="zh-CN">' + zh + '</span><span class="sep"> / </span><span lang="en">' + en + '</span>';
    return '<span class="bi"><span class="bi-zh" lang="zh-CN">' + zh + '</span><span class="bi-en" lang="en">' + en + '</span></span>';
  }
  function vars2(vars) {
    var vz = {}, ve = {};
    Object.keys(vars || {}).forEach(function (k) { vz[k] = esc(pick(vars[k], 'zh')); ve[k] = esc(pick(vars[k], 'en')); });
    return [vz, ve];
  }
  function T(key, vars, inline) {
    var pair = I[key]; if (!pair) return esc(key);
    var v = vars2(vars);
    return dual(fmt(esc(pair[0]), v[0]), fmt(esc(pair[1]), v[1]), inline);
  }
  function TJ(parts) {
    var z = [], e = [];
    parts.forEach(function (p) { var pair = I[p[0]], v = vars2(p[1]); z.push(fmt(esc(pair[0]), v[0])); e.push(fmt(esc(pair[1]), v[1])); });
    return dual(z.join(' · '), e.join(' · '), false);
  }
  function P(key, vars) {
    var pair = I[key]; if (!pair) return key;
    var vz = {}, ve = {};
    Object.keys(vars || {}).forEach(function (k) { vz[k] = pick(vars[k], 'zh'); ve[k] = pick(vars[k], 'en'); });
    var z = fmt(pair[0], vz), e = fmt(pair[1], ve), l = L();
    return l === 'zh' ? z : l === 'en' ? e : z + ' / ' + e;
  }
  function ent(id) { return G[id] || IT[id] || PR[id]; }
  function entZh(id) { var e = ent(id); return e.name_zh || e.question_zh; }
  function entEn(id) { var e = ent(id); return e.name_en || e.question_en; }
  function nm(id) { return [entZh(id), entEn(id)]; }
  function plainName(id) { var l = L(); return l === 'zh' ? entZh(id) : l === 'en' ? entEn(id) : entZh(id) + ' / ' + entEn(id); }
  function cText(zh, en, cls, key) {
    var l = L();
    if (l === 'en') return '<span class="' + cls + ' c-en" lang="en">' + esc(en) + '</span>';
    if (l === 'bi') return '<span class="' + cls + ' c-zh" lang="zh-CN">' + esc(zh) + '</span><span class="' + cls + ' c-en" lang="en">' + esc(en) + '</span>';
    var h = '<span class="' + cls + ' c-zh" lang="zh-CN">' + esc(zh) + '</span>';
    if (key && ui.showEn[key]) h += '<span class="' + cls + ' c-en c-revealed" lang="en">' + esc(en) + '</span>';
    return h;
  }
  function enToggle(key) {
    if (L() !== 'zh') return '';
    var on = !!ui.showEn[key];
    return '<button type="button" class="link-btn en-toggle" data-act="toggle-en" data-id="' + esc(key) + '" aria-pressed="' + on + '">' + (on ? T('hide_en') : T('show_en')) + '</button>';
  }
  function shortLabel(id) {
    var l = L(), z = esc(entZh(id)), e = esc(entEn(id));
    if (l === 'zh') return '<span lang="zh-CN">' + z + '</span>';
    if (l === 'en') return '<span lang="en">' + e + '</span>';
    return '<span lang="zh-CN">' + z + '</span><span class="sub-en" lang="en">' + e + '</span>';
  }
  function live(msg) { $live.textContent = ''; setTimeout(function () { $live.textContent = msg; }, 40); }

  // ------------------------------------------------------------------ state
  // Williams squares: separate, frozen treatment permutations for each task.
  // Position counts differ by at most one for every prefix of allocated rows.
  // For odd n the second square reverses the first to balance directed neighbours.
  var LABELS = {
    pages: [0,1,4,2,8,5,3,6,7], top: [3,8,0,1,7,2,6,5,4],
    G01: [3,4,1,5,0,2], G02: [0,2,3,1,5,4], G03: [3,1,2,0],
    G04: [0,4,5,1,3,2], G05: [1,0,2,3], G06: [1,0],
    G07: [2,1,3,0], G08: [0,2,1], G09: [1,2,0]
  };
  var ROWS = { 9:[0,4,7,2,5,8,1,6,3], 6:[0,2,5,3,1,4], 4:[0,3,1,2], 3:[0,2,1], 2:[0,1] };
  function williams(ids, key, design) {
    var n = ids.length, k = design.slot - 1;
    var row = (ROWS[n][k % n] + design.shift) % n;
    var order = ids.map(function (_, j) {
      var delta = j % 2 ? (j + 1) / 2 : -j / 2;
      return ids[LABELS[key][(n + row + delta) % n]];
    });
    if (n % 2 && Math.floor(k / n) % 2) order.reverse();
    return order;
  }
  function useSteps(order) {
    STEPS = ['info'].concat(order.map(function (id) { return 'g:' + id; })).concat(['top','missing','review']);
  }
  function assignOrder(slot, shift, source) {
    var d = S.design = { name: 'williams-v1', slot: slot, shift: shift, source: source };
    S.group_order = williams(GROUP_IDS, 'pages', d);
    useSteps(S.group_order);
    S.top.display_order = williams(GROUP_IDS, 'top', d);
    GROUP_IDS.forEach(function (gid) {
      var g = S.groups[gid];
      g.display_order = williams(UNITS[gid].ids, gid, d);
      if (g.display_order.length === 6) {
        g.split = { phase: 0, parts: [0,3].map(function (i) {
          return { ids: g.display_order.slice(i, i + 3), ranking: [], unable: [] };
        }), picks: [] };
      }
    });
    save();
  }
  function useLocalOrder() {
    var n = Number(lsGet('ers2:local-order-v1')) || 0;
    lsSet('ers2:local-order-v1', String((n + 1) % 36));
    assignOrder((n % 36) + 1, rndShift(), 'local');
  }
  function rndShift() {
    var key = 'ers2:local-shift-v1', v = lsGet(key);
    if (v !== null && /^([0-9]|[12][0-9]|3[0-5])$/.test(v)) return Number(v);
    var shift = rndInt(36); lsSet(key, String(shift)); return shift;
  }
  function startOrder() {
    if (ui.allocating || !stepComplete(0)) return;
    if (S.design) return goStep(1);
    if (S.data_origin === 'preview') {
      var row = Number(params.get('slot'));
      assignOrder(Number.isInteger(row) && row >= 1 && row <= 36 ? row : 1, 0, 'preview');
      return goStep(1);
    }
    if (LOCAL_ONLY) { useLocalOrder(); return goStep(1); }
    // No participant details leave the device here. A retry reuses the same random ID.
    var target = S, bases = ENDPOINTS.slice();
    if (bases.indexOf(preferred) > 0) bases.unshift(bases.splice(bases.indexOf(preferred), 1)[0]);
    ui.allocating = true; ui.allocFailed = false; render();
    function attempt() {
      if (target !== S || !ui.allocating) return;
      if (!bases.length) {
        ui.allocating = false; ui.allocFailed = true; render();
        var alert = document.getElementById('order-error');
        if (alert) alert.scrollIntoView({block:'center'});
        return;
      }
      requestJSON(bases.shift() + 'api/order', JSON.stringify({response_id:target.response_id, data_origin:'real'}), 9500).then(function (r) {
        if (target !== S || !ui.allocating) return;
        var j = r && r.data;
        if (!j || r.status !== 200 || j.response_id !== S.response_id || j.design !== 'williams-v1' ||
            !Number.isInteger(j.slot) || j.slot < 1 || j.slot > 36 || !Number.isInteger(j.shift) || j.shift < 0 || j.shift >= 36) {
          return attempt();
        }
        ui.allocating = false;
        assignOrder(j.slot, j.shift, 'server');
        if (stepComplete(0)) goStep(1); else render();
      });
    }
    attempt();
  }

  function newState() {
    ui.allocating = false; ui.allocFailed = false;
    useSteps(GROUP_IDS);
    var lang = params.get('lang');
    if (['zh', 'en', 'bi'].indexOf(lang) < 0) lang = 'bi';
    var groups = {};
    GROUP_IDS.forEach(function (gid) {
      var u = UNITS[gid];
      groups[gid] = { level: u.level, parent_id: u.parent_id, display_order: u.ids.slice(), ranking: [], unable: [], completed_at: null };
    });
    return {
      schema: SCHEMA, response_id: uuid(), bank_version: BANK.version,
      data_origin: params.get('preview') === '1' ? 'preview' : 'real', mode: null,
      lang: lang, lang_history: [{ lang: lang, at: nowISO() }], started_at: nowISO(), updated_at: nowISO(),
      step: 0, max_step: 0, respondent: { name: '', affiliation: '', areas: [], area_other: '', stage: '', stage_other: '', years: '' },
      group_order: GROUP_IDS.slice(), design: null, groups: groups, top: { display_order: GROUP_IDS.slice(), ranking: [], unable: [] }, suggestions: []
    };
  }
  function save() { if (!S || ui.done) return; S.updated_at = nowISO(); lsSet(KEY_DRAFT, JSON.stringify(S)); }
  function commit(fn, msg) {
    var p = currentSplit(), final = p && p.phase === 3 ? rc(STEPS[S.step].slice(2)) : null;
    var before = final && JSON.stringify(final);
    fn();
    if (final && before !== JSON.stringify(final)) p.edited = true;
    save(); render(); if (msg) live(msg);
  }
  function rc(ctx) {
    if (ctx === 'top') return { ranking: S.top.ranking, unable: S.top.unable, ids: S.top.display_order };
    var g = S.groups[ctx];
    if (g.split && g.split.phase < 2) return g.split.parts[g.split.phase];
    return { ranking: g.ranking, unable: g.unable, ids: g.display_order };
  }
  function rankDone(ctx) { var r = rc(ctx); return r.ranking.length + r.unable.length === r.ids.length; }
  function stepComplete(i) {
    var s = STEPS[i];
    if (s === 'info') { var w = S.respondent; return !!(w.areas.length && w.stage); }
    if (s.indexOf('g:') === 0) {
      var g = S.groups[s.slice(2)];
      return (!g.split || g.split.phase === 3) && rankDone(s.slice(2));
    }
    if (s === 'top') return rankDone('top');
    return s === 'missing';
  }
  function firstIncomplete() {
    for (var i = 0; i < STEPS.length - 1; i++) if (!stepComplete(i)) return i;
    return STEPS.length - 1;
  }
  function stepTitle(i, inline) {
    var s = STEPS[i];
    if (s === 'info') return T('st_info', null, inline);
    if (s.indexOf('g:') === 0) { var gid = s.slice(2); return T('st_group', { g: nm(gid) }, inline); }
    return T({ top: 'st_top', missing: 'st_missing', review: 'st_review' }[s], null, inline);
  }
  function stepTitlePlain(i) {
    var s = STEPS[i];
    if (s.indexOf('g:') === 0) return P('st_group', { g: nm(s.slice(2)) });
    return P({ info: 'st_info', top: 'st_top', missing: 'st_missing', review: 'st_review' }[s]);
  }

  // ------------------------------------------------------------------ ranking operations
  // The full ranking stays empty until both triples and their merge are complete.
  // At most five cross-triple comparisons are needed. Never concatenate independent ranks.
  function currentSplit() {
    var key = STEPS[S.step];
    return key && key.indexOf('g:') === 0 ? S.groups[key.slice(2)].split : null;
  }
  function remaining(p) {
    return p.parts.map(function (part) {
      return part.ranking.filter(function (id) { return p.picks.indexOf(id) < 0; });
    });
  }
  function updateMerge(g) {
    var p = g.split, rem = remaining(p);
    if (rem[0].length && rem[1].length) { p.phase = 2; return; }
    g.ranking = p.picks.concat(rem[0], rem[1]);
    g.unable = p.parts[0].unable.concat(p.parts[1].unable);
    p.phase = 3;
  }
  function stageRender() {
    save(); render();
    var head = document.getElementById('split-title');
    if (head) { head.focus({preventScroll:true}); head.scrollIntoView({block:'start'}); }
  }
  function splitNext(p, gid) {
    if (p.phase >= 2 || !rankDone(gid)) return;
    if (p.phase === 0) p.phase = 1; else updateMerge(S.groups[gid]);
    stageRender();
  }
  function splitBack(p, gid) {
    if (p.phase === 3) {
      S.groups[gid].ranking = []; S.groups[gid].unable = [];
      S.groups[gid].completed_at = null;
    }
    if (p.picks.length) { p.picks.pop(); p.phase = 2; }
    else p.phase = p.phase === 1 ? 0 : 1;
    stageRender();
  }
  function pickWinner(gid, id) {
    var g = S.groups[gid], p = g.split;
    if (p.phase !== 2 || !remaining(p).some(function (q) { return q[0] === id; })) return;
    p.picks.push(id); updateMerge(g); stageRender();
  }
  function canAdvance() {
    var p = currentSplit();
    return p && p.phase < 2 ? rankDone(STEPS[S.step].slice(2)) : stepComplete(S.step);
  }

  function toggleRank(ctx, id) {
    var r = rc(ctx), i = r.ranking.indexOf(id);
    if (i >= 0) { r.ranking.splice(i, 1); return P('announce_removed', { name: nm(id) }); }
    var u = r.unable.indexOf(id); if (u >= 0) r.unable.splice(u, 1);
    r.ranking.push(id);
    return P('announce_ranked', { name: nm(id), n: r.ranking.length });
  }
  function toggleUnable(ctx, id) {
    var r = rc(ctx), u = r.unable.indexOf(id);
    if (u >= 0) { r.unable.splice(u, 1); return P('announce_unable_off', { name: nm(id) }); }
    var i = r.ranking.indexOf(id); if (i >= 0) r.ranking.splice(i, 1);
    r.unable.push(id);
    return P('announce_unable', { name: nm(id) });
  }
  function moveRank(ctx, id, delta) {
    var r = rc(ctx), i = r.ranking.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= r.ranking.length) return null;
    r.ranking.splice(i, 1); r.ranking.splice(j, 0, id);
    return P('announce_moved', { name: nm(id), n: j + 1 });
  }
  function removeRank(ctx, id) {
    var r = rc(ctx), i = r.ranking.indexOf(id);
    if (i >= 0) r.ranking.splice(i, 1);
    return P('announce_removed', { name: nm(id) });
  }
  function markGroupTime() {
    var s = STEPS[S.step];
    if (s.indexOf('g:') === 0 && stepComplete(S.step)) S.groups[s.slice(2)].completed_at = nowISO();
  }

  // ------------------------------------------------------------------ navigation
  function goStep(i) {
    if (i < 0 || i >= STEPS.length || i > firstIncomplete() || (i > 0 && !S.design)) return;
    markGroupTime();
    S.step = i; S.max_step = Math.max(S.max_step || 0, i); ui.error = '';
    save(); render(); focusMain();
  }
  function focusMain() { try { $main.focus({ preventScroll: true }); } catch (e) { $main.focus(); } window.scrollTo(0, 0); }

  // ------------------------------------------------------------------ server / submit
  // The deadline covers the JSON body too. Older WebViews may lack AbortController.
  function requestJSON(url, body, timeout) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var opts = { cache: 'no-store', credentials: 'omit', redirect: 'error' };
    if (ctl) opts.signal = ctl.signal;
    if (body) {
      opts.method = 'POST';
      opts.body = body;
      // The relay reads JSON from the body. Safelisted MIME avoids a second cross-origin round trip.
      opts.headers = { 'Content-Type': 'text/plain;charset=UTF-8' };
    }
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(null); if (ctl) ctl.abort(); }, timeout);
      function finish(result) { clearTimeout(timer); resolve(result); }
      Promise.resolve().then(function () { return fetch(url, opts); }).then(function (r) {
        return r.json().then(function (data) { return { status: r.status, data: data || {} }; });
      }).then(finish, function () { finish(null); });
    });
  }
  // A probe is a hint, never a prerequisite for submitting.
  function checkHealth() {
    if (LOCAL_ONLY) { ui.mode = 'offline'; return Promise.resolve(); }
    return new Promise(function (resolve) {
      var left = ENDPOINTS.length, finished = false;
      ENDPOINTS.forEach(function (base) {
        requestJSON(base + 'api/health', null, 10000).then(function (r) {
          if (finished) return;
          if (r && r.status === 200 && r.data.mode === 'server' && r.data.bank_version === BANK.version) {
            preferred = base;
            ui.mode = 'server';
          } else if (--left) return;
          else ui.mode = 'offline';
          finished = true;
          resolve();
        });
      });
    });
  }
  function buildResponse(final) {
    var groups = {};
    GROUP_IDS.forEach(function (gid) {
      var g = S.groups[gid];
      groups[gid] = { level: g.level, parent_id: g.parent_id, display_order: g.display_order.slice(), ranking: g.ranking.slice(), unable: g.unable.slice(), completed_at: g.completed_at };
    });
    var w = S.respondent;
    return {
      schema: SCHEMA, response_id: S.response_id, bank_version: S.bank_version, data_origin: S.data_origin,
      wording_version: BANK.wording_version,
      mode: ui.mode === 'server' ? 'server' : 'offline', lang: S.lang, lang_history: S.lang_history.slice(),
      started_at: S.started_at, submitted_at: final ? nowISO() : null, draft_copy: !final,
      respondent: { name: w.name.trim(), affiliation: w.affiliation.trim(), areas: w.areas.slice(), area_other: w.areas.indexOf('other') >= 0 ? w.area_other.trim() : '',
        stage: w.stage, stage_other: w.stage === 'other' ? w.stage_other.trim() : '', years: w.years },
      step_order: STEPS.slice(), order_design: S.design,
      groups: groups,
      top: { display_order: S.top.display_order.slice(), ranking: S.top.ranking.slice(), unable: S.top.unable.slice() },
      suggestions: S.suggestions.map(function (s) {
        return { id: s.id, context: s.context, group_id: s.group_id || null, name: s.name, detail: s.detail, group_choice: s.group_choice,
          new_group_name: s.new_group_name, position_relation: s.position_relation, position_target: s.position_target,
          created_at: s.created_at, updated_at: s.updated_at || null };
      })
    };
  }
  function downloadJSON(resp) {
    var blob = new Blob([JSON.stringify(resp, null, 1)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'survey-response-' + resp.response_id.slice(0, 8) + (resp.draft_copy ? '-draft' : '') + '.json';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  function readLocal(id) {
    try {
      var resp = JSON.parse(lsGet(KEY_LOCAL + id));
      return resp && resp.response_id === id && resp.schema === SCHEMA &&
        resp.bank_version === BANK.version && resp.draft_copy === false && resp.submitted_at ? resp : null;
    } catch (e) { return null; }
  }
  function submit() {
    if (ui.submitting || ui.done || firstIncomplete() < STEPS.length - 1) return;
    pending = buildResponse(true);
    pending.mode = LOCAL_ONLY ? 'offline' : 'server';
    ui.done = { mode: LOCAL_ONLY ? 'offline' : 'pending', response_id: pending.response_id, saved_at: nowISO(), lang: S.lang };
    // Keep the draft if either write fails. The live copy is still available for retry/export.
    if (lsSet(KEY_LOCAL + pending.response_id, JSON.stringify(pending)) && lsSet(KEY_DONE, JSON.stringify(ui.done))) {
      lsDel(KEY_DRAFT);
    }
    if (LOCAL_ONLY) { render(); focusMain(); downloadJSON(pending); }
    else sendPending();
  }
  function sendPending() {
    if (LOCAL_ONLY || ui.submitting || !pending || !ui.done || ui.done.response_id !== pending.response_id) return;
    clearTimeout(retryTimer);
    // Old "save locally" actions never authorize automatic transfer. Only the retry button opts in.
    if (ui.done.mode === 'offline') {
      ui.done.mode = 'pending';
      if (readLocal(pending.response_id)) lsSet(KEY_DONE, JSON.stringify(ui.done));
    }
    ui.submitting = true; ui.error = ''; lastTry = Date.now(); render(); focusMain();
    var id = pending.response_id, body = JSON.stringify(pending);
    var bases = ENDPOINTS.slice();
    if (preferred !== undefined) bases = [preferred].concat(bases.filter(function (b) { return b !== preferred; }));

    function fail(reason) {
      ui.submitting = false;
      ui.error = reason || '';
      render(); live(reason || P('pending_title'));
      if (!reason && retryCount < 2) {
        retryTimer = setTimeout(resumePending, [15000, 60000][retryCount++]);
      }
    }
    function attempt() {
      if (!bases.length) { fail(); return; }
      var base = bases.shift();
      requestJSON(base + 'api/submit', body, 12000).then(function (r) {
        var j = r && r.data;
        var duplicate = r && r.status === 409 && j.error === 'duplicate';
        if (r && j.response_id === id && ((r.status === 200 && j.ok === true) || duplicate)) {
          ui.done = { mode: 'server', response_id: id, received_at: j.received_at, duplicate: duplicate, lang: S.lang };
          // Don't clear another response if someone started one in a different tab.
          var current = loadDraft();
          var marker = lsGet(KEY_DONE);
          try { marker = marker && JSON.parse(marker); } catch (e) { marker = null; }
          if ((!current || current.response_id === id) && (!marker || marker.response_id === id)) {
            if (!lsSet(KEY_DONE, JSON.stringify(ui.done))) lsDel(KEY_DONE);
            if (current) lsDel(KEY_DRAFT);
          }
          lsDel(KEY_LOCAL + id);
          pending = null; ui.submitting = false; ui.mode = 'server'; render(); focusMain();
          return;
        }
        if (r && (r.status === 400 || r.status === 413 || r.status === 422) && j.error === 'invalid') {
          fail(P('submit_error', { msg: j.detail || ('HTTP ' + r.status) }));
          return;
        }
        attempt();
      });
    }
    attempt();
  }
  function resumePending() {
    if (!ui.done || ui.done.mode !== 'pending' || ui.error || document.hidden || Date.now() - lastTry < 3000) return;
    sendPending();
  }
  window.addEventListener('online', function () {
    if (ui.done) resumePending();
    else if (!LOCAL_ONLY && ui.mode === 'offline') probe();
  });
  window.addEventListener('pageshow', resumePending);
  document.addEventListener('visibilitychange', resumePending);

  // ------------------------------------------------------------------ rendering helpers
  function attrsFor(act, ctx, id) {
    return 'data-act="' + act + '"' + (ctx ? ' data-ctx="' + esc(ctx) + '"' : '') + (id ? ' data-id="' + esc(id) + '"' : '');
  }
  function det(key, summaryHTML, bodyHTML, cls) {
    return '<details class="' + (cls || '') + '" data-key="' + esc(key) + '"' + (ui.openDetails[key] ? ' open' : '') + '><summary>' + summaryHTML + '</summary>' + bodyHTML + '</details>';
  }
  function defsHTML(item, keyPrefix) {
    var d = item.original_definitions;
    var body = '<p class="defs-note">' + T('orig_note') + '</p>' +
      '<div class="def def-project"><div class="def-label">' + T('item_q_label') + '</div><p lang="en">' + esc(item.question_en) + '</p></div>';
    d.primary.forEach(function (x, i) {
      body += '<div class="def"><div class="def-label">' + (d.primary.length > 1 ? T('orig_def_label', { n: i + 1 }) : T('orig_def_single')) + '</div>' +
        '<p class="def-crit" lang="en">' + esc(x.criterion_en) + '</p><p lang="en">' + esc(x.definition_en) + '</p></div>';
    });
    if (d.related.length) {
      var rb = '';
      d.related.forEach(function (x) { rb += '<div class="def def-rel"><p class="def-crit" lang="en">' + esc(x.criterion_en) + '</p><p lang="en">' + esc(x.definition_en) + '</p></div>'; });
      body += det(keyPrefix + ':rel:' + item.id, T('related_defs', { n: d.related.length }), rb, 'defs-more');
    }
    return det(keyPrefix + ':defs:' + item.id, T('defs_label', null, true), body, 'defs');
  }
  function itemDetailHTML(item, keyPrefix) {
    var k = 'i:' + item.id;
    return '<div class="item-text"><h4 class="item-name">' + cText(item.name_zh, item.name_en, 'nm', k) + '</h4>' +
      '<p class="item-q">' + cText(item.question_zh, item.question_en, 'q', k) + '</p>' + enToggle(k) + defsHTML(item, keyPrefix) + '</div>';
  }
  function orderPanel(ctx) {
    var r = rc(ctx);
    var h = '<aside class="order-panel" data-ctx="' + esc(ctx) + '" data-testid="order-panel" aria-labelledby="ord-h-' + esc(ctx) + '"><h3 id="ord-h-' + esc(ctx) + '">' + T('your_ranking') + '</h3><ol class="order-list" data-ctx="' + esc(ctx) + '">';
    r.ranking.forEach(function (id, i) {
      var name = plainName(id);
      h += '<li class="order-row" tabindex="0" ' + attrsFor('row', ctx, id) + ' aria-label="' + esc(P('rank_n', { n: i + 1 }) + ': ' + name) + '">' +
        '<span class="drag-handle" data-drag="' + esc(id) + '" data-ctx="' + esc(ctx) + '" title="' + esc(P('drag')) + '" aria-hidden="true">⠿</span>' +
        '<span class="pos">' + (i + 1) + '</span><span class="oname">' + shortLabel(id) + '</span><span class="row-btns">' +
        '<button type="button" class="icon-btn" ' + attrsFor('move-up', ctx, id) + (i === 0 ? ' disabled' : '') + ' aria-label="' + esc(P('move_up') + ': ' + name) + '">↑</button>' +
        '<button type="button" class="icon-btn" ' + attrsFor('move-down', ctx, id) + (i === r.ranking.length - 1 ? ' disabled' : '') + ' aria-label="' + esc(P('move_down') + ': ' + name) + '">↓</button>' +
        '<button type="button" class="icon-btn" ' + attrsFor('remove', ctx, id) + ' aria-label="' + esc(P('remove') + ': ' + name) + '">✕</button></span></li>';
    });
    for (var k = r.ranking.length; k < r.ids.length - r.unable.length; k++) {
      h += '<li class="order-slot" aria-hidden="true"><span class="pos">' + (k + 1) + '</span><span class="slot-txt">' + T('slot_hint', null, true) + '</span></li>';
    }
    h += '</ol>';
    if (!r.ranking.length) h += '<p class="sr-only">' + T('order_empty') + '</p>';
    if (r.unable.length) h += '<p class="order-unable">' + T('unable_list') + ' ' + r.unable.map(shortLabel).join('；') + '</p>';
    return h + '<p class="order-hint">' + T('order_hint') + '</p></aside>';
  }
  function promptBox() {
    var l = L(), p = BANK.prompt, h = '';
    if (l !== 'en') h += '<p lang="zh-CN">' + esc(p.zh) + '</p>';
    if (l !== 'zh') h += '<p lang="en">' + esc(p.en) + '</p>';
    return '<section class="prompt-box" data-testid="prompt">' + h + '</section>';
  }
  function navBar(statusHTML, ok) {
    var i = S.step, last = i === STEPS.length - 1;
    var p = currentSplit();
    var label = ui.allocating ? 'assigning' : ui.allocFailed && i === 0 ? 'retry_order' :
      p && p.phase < 2 ? (p.phase === 0 ? 'next_three' : 'compare_next') : 'next';
    var next = last || (p && p.phase === 2) ? '' : '<button type="button" class="btn primary" data-act="next" data-testid="next"' +
      (canAdvance() && !ui.allocating ? '' : ' disabled') + '>' + T(label, null, true) + ' →</button>';
    var prev = i > 0 ? '<button type="button" class="btn" data-act="prev" data-testid="prev">← ' +
      T(p && p.phase === 2 && p.picks.length ? 'undo_pick' : 'prev', null, true) + '</button>' : '';
    var sub = last ? submitButton() : '';
    return '<div class="actionbar"><div class="ab-inner"><div class="ab-status' + (ok ? ' ok' : '') + '" data-testid="ab-status">' + (statusHTML || '') + '</div><div class="ab-btns">' + prev + next + sub + '</div></div></div>';
  }
  function errorBox() { return ui.error ? '<div class="alert alert-error" role="alert">' + esc(ui.error) + '</div>' : ''; }
  function rankStatus(ctx) {
    var r = rc(ctx), m = r.ids.length - r.unable.length, ok = rankDone(ctx);
    return [TJ([['status_rank', { n: r.ranking.length, m: m }], [ok ? 'ready_step' : 'need_all']]), ok];
  }

  // ------------------------------------------------------------------ chrome
  function renderHeader() {
    var langs = [['zh', '中文'], ['bi', '中英对照'], ['en', 'English']];
    var radios = langs.map(function (x) {
      return '<label class="lang-opt' + (L() === x[0] ? ' on' : '') + '"><input type="radio" name="lang" value="' + x[0] + '" data-act="lang" data-id="' + x[0] + '"' + (L() === x[0] ? ' checked' : '') +
        '><span' + (x[0] === 'en' ? ' lang="en"' : ' lang="zh-CN"') + '>' + x[1] + '</span></label>';
    }).join('');
    $top.innerHTML = '<div class="tb-inner"><div class="tb-title"><h1>' + T('title') + '</h1><p class="tb-sub">' + T('subtitle', null, true) + '</p></div>' +
      '<div class="tb-tools"><fieldset class="langsw"><legend class="sr-only">' + esc(P('lang_label')) + '</legend>' + radios + '</fieldset>' +
      '<button type="button" class="link-btn" data-act="open-ref"><span class="long">' + T('reference_btn', null, true) + '</span><span class="short">' + T('reference_btn_short', null, true) + '</span></button>' +
      '<button type="button" class="link-btn" data-act="open-privacy">' + T('privacy_btn', null, true) + '</button></div></div>';
    document.querySelector('.skip-link').innerHTML = T('skip_link', null, true);
  }
  function renderStatus() {
    if (ui.done) { $status.innerHTML = ''; return; }
    var parts = [], m = ui.mode === 'checking' ? 'mode_checking' : ui.mode === 'server' ? 'mode_server' : 'mode_offline';
    if (ui.mode === 'offline' && !LOCAL_ONLY) m = 'mode_unreachable';
    parts.push('<span class="mode mode-' + ui.mode + '" data-testid="mode"><span class="long">' + T(m, null, true) + '</span><span class="short">' + T(m + '_short', null, true) + '</span></span>');
    if (m === 'mode_unreachable') parts.push('<button type="button" class="link-btn" data-act="retry-connect">' + T('retry_connect', null, true) + '</button>');
    if (S && S.data_origin === 'preview') parts.push('<span class="mode mode-preview"><span class="long">' + T('mode_preview', null, true) + '</span><span class="short">' + T('mode_preview_short', null, true) + '</span></span>');
    if (!ui.storageOK) parts.push('<span class="warn">' + T('storage_unavailable', null, true) + '</span>');
    if (ui.restored) parts.push('<span class="restored">' + T('draft_restored', null, true) + ' <button type="button" class="link-btn" data-act="start-over">' + T('start_over', null, true) + '</button></span>');
    $status.innerHTML = '<div class="sb-inner">' + parts.join('') + '</div>';
  }
  function renderProgress() {
    if (ui.done || !S) { $progress.innerHTML = ''; return; }
    var reach = S.step === 0 && !S.max_step ? 0 : firstIncomplete(), n = STEPS.length - 1;
    var segs = STEPS.map(function (s, i) {
      var cls = (i === S.step ? 'cur' : '') + (stepComplete(i) && i <= (S.max_step || 0) ? ' seg-done' : '') + (i <= reach ? '' : ' locked');
      return '<li class="' + cls + (i === 0 ? ' seg-prep' : '') + '"><button type="button" ' + attrsFor('goto', null, String(i)) + (i === S.step ? ' aria-current="step"' : '') + (i <= reach && i !== S.step ? '' : ' disabled') +
        ' title="' + esc(i + '. ' + stepTitlePlain(i)) + '" aria-label="' + esc(i + '. ' + stepTitlePlain(i)) + '"><span>' + i + '</span></button></li>';
    }).join('');
    $progress.innerHTML = '<div class="stepper" data-testid="stepper"><div class="stepper-head"><span class="step-count" data-testid="step-count">' + T('step_of', { k: S.step, n: n }, true) + '</span>' +
      '<span class="step-title">' + stepTitle(S.step, true) + '</span></div><ol class="segments" aria-label="' + esc(P('progress_label')) + '">' + segs + '</ol></div>';
  }

  // ------------------------------------------------------------------ views
  function opt(prefix, v, sel) { return '<option value="' + v + '"' + (sel === v ? ' selected' : '') + '>' + esc(P(prefix + v)) + '</option>'; }
  function viewInfo() {
    var w = S.respondent, ok = stepComplete(0);
    var areas = AREAS.map(function (a) {
      return '<label class="check"><input type="checkbox" id="area-' + a + '" data-act="info-area" value="' + a + '"' + (w.areas.indexOf(a) >= 0 ? ' checked' : '') + '> ' + T('area_' + a, null, true) + '</label>';
    }).join('');
    var h = '<div class="step step-info" data-testid="step-info">' + promptBox() +
      '<p class="instr">' + T('intro_overview') + '</p>' +
      '<form class="info-form" id="info-form" autocomplete="on" novalidate><h2>' + T('about_you') + '</h2>' +
      '<div class="field"><label for="f-name">' + T('f_name', null, true) + '</label><input id="f-name" data-act="info" name="nickname" type="text" maxlength="200" autocomplete="nickname" value="' + esc(w.name) + '"></div>' +
      '<div class="field"><label for="f-aff">' + T('f_aff', null, true) + '</label><input id="f-aff" data-act="info" name="affiliation" type="text" maxlength="300" autocomplete="organization" value="' + esc(w.affiliation) + '"></div>' +
      '<fieldset class="field"><legend>' + T('f_areas', null, true) + ' <span class="req">*</span></legend><div class="checks">' + areas + '</div>' +
      (w.areas.indexOf('other') >= 0 ? '<label class="sub-field" for="f-area-other">' + T('f_area_other', null, true) + '</label><input id="f-area-other" data-act="info" name="area_other" type="text" maxlength="300" value="' + esc(w.area_other) + '">' : '') + '</fieldset>' +
      '<div class="field"><label for="f-stage">' + T('f_stage', null, true) + ' <span class="req">*</span></label><select id="f-stage" data-act="info-select" name="stage"><option value="">' + esc(P('f_choose')) + '</option>' +
      STAGES.map(function (s) { return opt('stage_', s, w.stage); }).join('') + '</select>' +
      (w.stage === 'other' ? '<input id="f-stage-other" class="sub-input" data-act="info" name="stage_other" type="text" maxlength="300" placeholder="' + esc(P('f_stage_other')) + '" value="' + esc(w.stage_other) + '">' : '') + '</div>' +
      '<div class="field"><label for="f-years">' + T('f_years', null, true) + '</label><select id="f-years" data-act="info-select" name="years"><option value="">' + esc(P('f_choose')) + '</option>' +
      YEARS.map(function (y) { return opt('years_', y, w.years); }).join('') + '</select></div></form>' +
      '<p class="privacy-line">' + T('privacy_short') + ' <button type="button" class="link-btn" data-act="open-privacy">' + T('details', null, true) + '</button></p></div>';
    if (ui.allocFailed) h += '<div class="alert alert-warn" role="alert" id="order-error">' + T('allocation_failed') +
      '<p><button type="button" class="link-btn" data-act="use-local">' + T('use_local', null, true) + '</button></p></div>';
    return h + navBar(ok ? T('info_ready') : T('info_missing'), ok);
  }

  // All ten ranking pages use the same card controls and the same ordering panel.
  function rankCard(ctx, id) {
    var top = ctx === 'top', probe = !!PR[id], e = ent(id), r = rc(ctx);
    var rank = r.ranking.indexOf(id) + 1, un = r.unable.indexOf(id) >= 0;
    var key = (top ? 'g:' : probe ? 'p:' : 'i:') + id;
    var title = cText(entZh(id), entEn(id), 'nm', key);
    var state = rank ? P('rank_n', { n: rank }) : un ? P('unable') : P('not_ranked');
    var note = '', more = '';
    if (top) {
      note = '<span class="gnote">' + cText(e.survey_note_zh, e.survey_note_en, 'nt') + '</span>';
      more = '<button type="button" class="link-btn" ' + attrsFor('show-group', null, id) + '>' +
        (UNITS[id].level === 'probe' ? T('three_questions', null, true) : T('sub_items', { n: e.item_ids.length }, true)) + '</button>';
    } else if (!probe) {
      note = '<span class="item-q" id="question-' + id + '">' + cText(e.question_zh, e.question_en, 'q', key) + '</span>';
      more = '<button type="button" class="link-btn" ' + attrsFor('show-item', null, id) + '>' + T('defs_label', null, true) + '</button>';
    }
    return '<div class="gcard' + (rank ? ' ranked' : '') + (un ? ' unable' : '') + '" role="listitem" ' +
      (top ? 'data-testid="gcard" data-gid="' : 'data-testid="icard" data-iid="') + id + '">' +
      '<span class="card-handle" data-drag="' + id + '" data-ctx="' + ctx + '" title="' + esc(P('drag_card')) + '" aria-hidden="true">⠿</span>' +
      '<button type="button" class="gcard-main" ' + attrsFor('toggle-rank', ctx, id) + ' aria-pressed="' + !!rank +
      '" aria-label="' + esc(P('rank_card_label', { name: nm(id), state: state })) + '"' +
      (!top && !probe ? ' aria-describedby="question-' + id + '"' : '') + '>' +
      '<span class="badge' + (rank ? '' : ' empty') + '" aria-hidden="true">' + (rank || '+') + '</span>' +
      '<span class="gname item-name">' + title + '</span>' + note + '</button>' +
      '<div class="gcard-foot">' + more + enToggle(key) +
      '<button type="button" class="chip' + (un ? ' on' : '') + '" ' + attrsFor('toggle-unable', ctx, id) + ' aria-pressed="' + un + '">' +
      T('unable', null, true) + '</button></div></div>';
  }
  function rankLayout(ctx) {
    var ids = rc(ctx).ids;
    var cards = ids.map(function (id) { return rankCard(ctx, id); }).join('');
    return '<div class="rank-layout"><div class="grid9' + (ids.length === 2 ? ' grid-pair' : '') +
      '" role="list" data-testid="grid9">' + cards + '</div>' + orderPanel(ctx) + '</div>';
  }
  function pairView(gid, p) {
    var cols = remaining(p).map(function (part) { return part[0]; });
    // Alternate which triple is on the left, independent of the choice made.
    if ((p.picks.length + S.design.slot) % 2 === 0) cols.reverse();
    return '<div class="grid9 grid-pair compare-grid" data-testid="pair">' + cols.map(function (id) {
      var e = IT[id], key = 'i:' + id;
      return '<div class="gcard" data-iid="' + id + '"><button type="button" class="gcard-main" ' +
        attrsFor('prefer', gid, id) + '><span class="gname item-name">' + cText(e.name_zh, e.name_en, 'nm', key) +
        '</span><span class="item-q">' + cText(e.question_zh, e.question_en, 'q', key) +
        '</span><span class="pick-cta">' + T('prefer_this', null, true) + '</span></button>' +
        '<div class="gcard-foot"><button type="button" class="link-btn" ' + attrsFor('show-item', null, id) +
        '>' + T('defs_label', null, true) + '</button>' + enToggle(key) + '</div></div>';
    }).join('') + '</div>';
  }
  function splitLayout(gid, p) {
    var phase = p.phase, title = ['first_three','second_three','choose_more','check_six'][phase];
    var html = '<section class="split-stage" data-phase="' + phase + '">' +
      '<div class="split-steps" aria-hidden="true">' + ['part_one','part_two','part_pair','part_check'].map(function (k,i) {
        return '<span class="' + (i === phase ? 'current' : i < phase ? 'past' : '') + '">' + T(k) + '</span>';
      }).join('') + '</div><h3 id="split-title" tabindex="-1">' + T(title) + '</h3>';
    if (phase < 2) {
      html += '<p class="how muted small">' + T('triple_hint') + '</p>' + rankLayout(gid);
    } else if (phase === 2) {
      html += '<p class="how muted small">' + T('pair_hint', { n:p.picks.length + 1 }) + '</p>' + pairView(gid,p);
    } else {
      html += '<p class="how muted small">' + T('check_hint') + '</p><div class="check-ranking">' + orderPanel(gid) + '</div>';
      if (!p.edited && p.picks.length) html += '<button class="link-btn" type="button" data-act="undo-pick">' + T('undo_pick', null, true) + '</button>';
      var key = 'cards:' + gid;
      if (!rankDone(gid)) ui.openDetails[key] = true;
      html += det(key, T('all_six', null, true), '<div class="grid9" role="list" data-testid="grid9">' +
        rc(gid).ids.map(function (id) { return rankCard(gid,id); }).join('') + '</div>', 'full-cards');
    }
    return html + '</section>';
  }
  function viewGroup(gid) {
    var g = G[gid], u = UNITS[gid], idx = S.step, p = S.groups[gid].split;
    var probe = u.level === 'probe';
    var intro = probe
      ? '<div class="probe-context"><p class="instr">' + T(gid === 'G08' ? 'focus_known' : 'focus_variant') + '</p>' +
        '<p>' + T('rank_questions') + '</p><button type="button" class="link-btn" ' + attrsFor('show-item', null, u.parent_id) + '>' + T('defs_label', null, true) + '</button></div>'
      : '<p class="reminder">' + T('reminder', null, true) + '</p><p class="instr">' + T('group_intro', { n: u.ids.length }) + '</p>';
    var sugg = S.suggestions.filter(function (s) { return s.context === 'group' && s.group_id === gid; });
    var st = rankStatus(gid);
    if (p && p.phase === 2) st = [T('compare_status'), false];
    return '<div class="step step-group" data-testid="step-group" data-gid="' + gid + '">' +
      '<div class="step-head"><div class="kicker">' + T('category_k', { i: idx }, true) + '</div><h2 class="group-title">' + cText(g.name_zh, g.name_en, 'nm', 'g:' + gid) + '</h2>' +
      (probe ? '' : '<p class="gnote">' + cText(g.survey_note_zh, g.survey_note_en, 'nt') + '</p>') + enToggle('g:' + gid) + '</div>' +
      errorBox() + (p ? splitLayout(gid, p) : intro + '<p class="how muted small">' + T('how_to') + '</p>' + rankLayout(gid)) +
      '<div class="block-sugg"><button type="button" class="btn small" ' + attrsFor('add-sugg', gid, null) + ' data-testid="suggest-group">＋ ' + T('suggest_group', null, true) + '</button>' +
      (sugg.length ? suggestionList(sugg, true) : '') + '</div></div>' + navBar(st[0], st[1]);
  }
  function viewTop() {
    var st = rankStatus('top');
    return '<div class="step step-top" data-testid="step-top"><p class="reminder">' + T('reminder', null, true) + '</p>' +
      '<p class="instr">' + T('top_intro') + '</p><p class="how muted small">' + T('how_to') + '</p>' + errorBox() +
      rankLayout('top') + '</div>' + navBar(st[0], st[1]);
  }
  function relText(s) { return s.position_relation && s.position_target ? T('rel_text_' + s.position_relation, { t: nm(s.position_target) }, true) : ''; }
  function suggestionList(list, editable) {
    if (!list.length) return '<p class="muted">' + T('none_yet') + '</p>';
    return '<ul class="sugg-list">' + list.map(function (s) {
      var grp = s.group_choice === 'new' ? T('new_category', { t: s.new_group_name || '—' }, true)
        : s.group_choice ? cText(G[s.group_choice].name_zh, G[s.group_choice].name_en, 'nm') : T('sugg_group_unsure', null, true);
      var ctx = s.context === 'group' ? T('sugg_from_group', { g: nm(s.group_id) }, true) : T('sugg_from_final', null, true);
      return '<li class="sugg" data-testid="sugg"><div class="sugg-name">' + esc(s.name) + '</div>' + (s.detail ? '<div class="sugg-detail">' + esc(s.detail) + '</div>' : '') +
        '<div class="sugg-meta">' + grp + (relText(s) ? ' · ' + relText(s) : '') + ' · <span class="muted">' + ctx + '</span></div>' +
        (editable ? '<div class="sugg-btns"><button type="button" class="link-btn" ' + attrsFor('edit-sugg', null, s.id) + '>' + T('edit', null, true) + '</button>' +
          '<button type="button" class="link-btn danger" ' + attrsFor('del-sugg', null, s.id) + '>' + T('sugg_delete', null, true) + '</button></div>' : '') + '</li>';
    }).join('') + '</ul>';
  }
  function viewMissing() {
    return '<div class="step step-missing" data-testid="step-missing"><h2>' + T('missing_title') + '</h2><p>' + T('missing_text') + '</p>' +
      '<button type="button" class="btn" ' + attrsFor('add-sugg', 'final', null) + ' data-testid="add-final-sugg">＋ ' + T('add_suggestion', null, true) + '</button>' +
      '<h3>' + T('suggestions_so_far') + '</h3>' + suggestionList(S.suggestions, true) + '</div>' + navBar('', true);
  }
  function submitButton() {
    var ready = firstIncomplete() === STEPS.length - 1;
    return '<button type="button" class="btn primary" data-act="submit" data-testid="submit"' + (ui.submitting || !ready ? ' disabled' : '') + '>' +
      T(LOCAL_ONLY ? 'submit_offline' : 'submit_server', null, true) + '</button>';
  }
  function editBtn(stepIndex) { return '<button type="button" class="link-btn" ' + attrsFor('goto', null, String(stepIndex)) + '>' + T('edit', null, true) + '</button>'; }
  function rankedList(r) {
    return '<ol class="mini-rank">' + r.ranking.map(function (id) { return '<li>' + shortLabel(id) + '</li>'; }).join('') + '</ol>' +
      (r.unable.length ? '<p class="muted small">' + T('unable_list', null, true) + ' ' + r.unable.map(shortLabel).join('；') + '</p>' : '');
  }
  function viewReview() {
    var w = S.respondent, h = '';
    var incomplete = [];
    for (var i = 0; i < STEPS.length - 1; i++) if (!stepComplete(i)) incomplete.push(i);
    if (incomplete.length) {
      h += '<div class="alert alert-error">' + T('review_incomplete', { s: incomplete.map(function (i) { return String(i); }).join('、') }) + '</div>';
    }
    var areaTxt = w.areas.map(function (a) { return P('area_' + a); }).join('；') + (w.area_other ? '（' + w.area_other + '）' : '');
    h += '<section class="review-sec"><div class="rs-head"><h3>' + T('r_info') + '</h3>' + editBtn(0) + '</div><dl class="info-dl">' +
      '<dt>' + T('nickname_display', null, true) + '</dt><dd data-testid="review-name">' + (w.name.trim() ? esc(w.name.trim()) : T('unspecified', null, true)) + '</dd>' +
      (w.affiliation ? '<dt>' + T('f_aff', null, true) + '</dt><dd>' + esc(w.affiliation) + '</dd>' : '') +
      '<dt>' + T('f_areas', null, true) + '</dt><dd>' + esc(areaTxt) + '</dd>' +
      '<dt>' + T('f_stage', null, true) + '</dt><dd>' + (w.stage ? esc(P('stage_' + w.stage)) + (w.stage_other ? '（' + esc(w.stage_other) + '）' : '') : '—') + '</dd>' +
      (w.years ? '<dt>' + T('f_years', null, true) + '</dt><dd>' + esc(P('years_' + w.years)) + '</dd>' : '') + '</dl></section>';
    h += '<section class="review-sec"><h3>' + T('r_groups') + '</h3><div class="review-groups">' + S.group_order.map(function (gid, k) {
      return '<div class="rg"><div class="rs-head"><h4>' + (k + 1) + '. ' + cText(G[gid].name_zh, G[gid].name_en, 'nm') + '</h4>' + editBtn(k + 1) + '</div>' + rankedList(rc(gid)) + '</div>';
    }).join('') + '</div></section>';
    h += '<section class="review-sec"><div class="rs-head"><h3>' + T('r_top') + '</h3>' + editBtn(STEPS.indexOf('top')) + '</div><div data-testid="review-top">' + rankedList(rc('top')) + '</div></section>';
    h += '<section class="review-sec"><div class="rs-head"><h3>' + T('r_sugg') + '</h3>' + editBtn(STEPS.indexOf('missing')) + '</div>' + suggestionList(S.suggestions, false) + '</section>';
    var server = ui.mode === 'server';
    h += '<div class="alert ' + (server ? 'alert-info' : 'alert-warn') + '" data-testid="dest">' + T(LOCAL_ONLY ? 'dest_offline' : 'dest_server') + '</div>' +
      '<p><button type="button" class="link-btn" data-act="download-draft">' + T('download_json', null, true) + '</button></p>';
    return '<div class="step step-review" data-testid="step-review"><h2>' + T('review_title') + '</h2><p>' + T('review_text') + '</p>' + errorBox() + h + '</div>' + navBar('', true);
  }
  function viewDone() {
    var d = ui.done, code = (d.response_id || '').slice(0, 8).toUpperCase(), h;
    if (d.mode === 'server') {
      h = '<div class="done done-server" data-testid="done-server"><h2>' + T('done_server_title') + '</h2><p>' + T('done_server_text', { code: code }) + '</p>' +
        (d.duplicate ? '<p class="muted">' + T('done_dup_text') + '</p>' : '') + '</div>';
    } else {
      var title = ui.submitting ? 'submitting' : !pending ? 'missing_copy' :
        !ui.storageOK ? 'volatile_title' : d.mode === 'offline' ? 'done_offline_title' : 'pending_title';
      h = '<div class="done done-offline alert-warn" data-testid="done-offline"><h2 role="status">' + T(title) + '</h2>' + errorBox();
      if (pending) {
        if (!ui.storageOK) h += '<p>' + T('storage_unavailable') + '</p>';
        if (!ui.submitting) {
          h += '<p>' + T(LOCAL_ONLY ? 'dest_offline' : d.mode === 'offline' ? 'resend_text' : 'pending_text') + '</p>';
          if (!LOCAL_ONLY) h += '<p><button type="button" class="btn primary" data-act="retry-submit">' + T('resend', null, true) + '</button></p>';
        }
        h += '<p><button type="button" class="btn" data-act="download-local">' + T('download_json', null, true) + '</button></p>' +
          '<details class="field"><summary>' + T('copy_manually', null, true) + '</summary><p>' + T('copy_warning') + '</p>' +
          '<textarea readonly rows="5" aria-label="JSON">' + esc(JSON.stringify(pending)) + '</textarea></details>';
      }
      h += '</div>';
      if (pending) return '<div class="step">' + h + '</div>';
    }
    return '<div class="step">' + h + '<p class="new-resp"><button type="button" class="link-btn" data-act="new-response">' + T('new_response', null, true) + '</button></p></div>';
  }

  // ------------------------------------------------------------------ modals
  function groupOptions(sel) {
    return '<option value=""' + (sel === '' ? ' selected' : '') + '>' + esc(P('sugg_group_unsure')) + '</option>' +
      GROUP_IDS.map(function (g) { return '<option value="' + g + '"' + (sel === g ? ' selected' : '') + '>' + esc(plainName(g)) + '</option>'; }).join('') +
      '<option value="new"' + (sel === 'new' ? ' selected' : '') + '>' + esc(P('sugg_group_new')) + '</option>';
  }
  function targetOptions(d) {
    var h = '<option value="">' + esc(P('sugg_target_pick')) + '</option><optgroup label="' + esc(P('opt_categories')) + '">' +
      GROUP_IDS.map(function (g) { return '<option value="' + g + '"' + (d.position_target === g ? ' selected' : '') + '>' + esc(plainName(g)) + '</option>'; }).join('') + '</optgroup>';
    var gid = G[d.group_choice] ? d.group_choice : d.group_id;
    if (gid) {
      var ids = G[gid].item_ids.concat(UNITS[gid].level === 'probe' ? UNITS[gid].ids : []);
      h += '<optgroup label="' + esc(P('opt_items_of', { g: nm(gid) })) + '">' + ids.map(function (id) {
        return '<option value="' + id + '"' + (d.position_target === id ? ' selected' : '') + '>' + esc(plainName(id)) + '</option>';
      }).join('') + '</optgroup>';
    }
    return h;
  }
  function modalShell(titleHTML, bodyHTML, footHTML) {
    return '<div class="modal-backdrop" data-act="modal-backdrop"></div><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
      '<div class="modal-head"><h2 id="modal-title">' + titleHTML + '</h2><button type="button" class="icon-btn" data-act="close-modal" aria-label="' + esc(P('close')) + '">✕</button></div>' +
      '<div class="modal-body">' + bodyHTML + '</div>' + (footHTML ? '<div class="modal-foot">' + footHTML + '</div>' : '') + '</div>';
  }
  function probesHTML(it) {
    if (!it.probe_ids.length) return '';
    return '<div class="probes"><div class="pc-label">' + T('diagnostic_questions') + '</div><ul>' + it.probe_ids.map(function (pid) {
      return '<li>' + cText(PR[pid].question_zh, PR[pid].question_en, 'q', 'p:' + pid) + enToggle('p:' + pid) + '</li>';
    }).join('') + '</ul></div>';
  }
  function renderModal() {
    var m = ui.modal, closeBtn = '<button type="button" class="btn" data-act="close-modal">' + T('close', null, true) + '</button>';
    if (!m) { $modal.innerHTML = ''; document.body.classList.remove('modal-open'); return; }
    document.body.classList.add('modal-open');
    var h = '';
    if (m.type === 'privacy') {
      h = modalShell(T('privacy_title', null, true), '<ul class="plain">' + ['privacy_1', 'privacy_2', 'privacy_3', 'privacy_4'].map(function (k) { return '<li>' + T(k) + '</li>'; }).join('') + '</ul>', closeBtn);
    } else if (m.type === 'item') {
      h = modalShell(T('defs_label', null, true), itemDetailHTML(IT[m.id], 'single'), closeBtn);
    } else if (m.type === 'group') {
      var g = G[m.id];
      h = modalShell(T('group_modal_title', { g: nm(m.id) }, true), '<p class="gnote-modal">' + cText(g.survey_note_zh, g.survey_note_en, 'nt') + '</p>' +
        g.item_ids.map(function (id) { return '<div class="ref-item">' + itemDetailHTML(IT[id], 'gm') + probesHTML(IT[id]) + '</div>'; }).join(''), closeBtn);
    } else if (m.type === 'ref') {
      h = modalShell(T('ref_title', null, true), '<p class="legend">' + T('legend') + '</p>' + BANK.groups.map(function (g) {
        return '<section class="ref-group"><h3>' + cText(g.name_zh, g.name_en, 'nm') + '</h3>' +
          g.item_ids.map(function (id) { return '<div class="ref-item">' + itemDetailHTML(IT[id], 'ref') + probesHTML(IT[id]) + '</div>'; }).join('') + '</section>';
      }).join(''), closeBtn);
    } else if (m.type === 'sugg') {
      var d = m.draft;
      var body = '<p class="muted small">' + T('sugg_lang_note') + '</p>' + (m.error ? '<div class="alert alert-error" role="alert">' + esc(m.error) + '</div>' : '') +
        '<div class="field"><label for="sg-name">' + T('sugg_name', null, true) + ' *</label><input id="sg-name" name="name" type="text" maxlength="300" value="' + esc(d.name) + '" required></div>' +
        '<div class="field"><label for="sg-detail">' + T('sugg_detail', null, true) + '</label><textarea id="sg-detail" name="detail" rows="4" maxlength="4000">' + esc(d.detail) + '</textarea></div>' +
        '<div class="field"><label for="sg-group">' + T('sugg_group', null, true) + '</label><select id="sg-group" name="group_choice" data-act="sugg-group">' + groupOptions(d.group_choice) + '</select></div>' +
        (d.group_choice === 'new' ? '<div class="field"><label for="sg-newgroup">' + T('sugg_new_group', null, true) + '</label><input id="sg-newgroup" name="new_group_name" type="text" maxlength="300" value="' + esc(d.new_group_name) + '"></div>' : '') +
        '<fieldset class="field pos-field"><legend>' + T('sugg_position', null, true) + '</legend><div class="pos-row"><select id="sg-rel" name="position_relation" aria-label="' + esc(P('sugg_position')) + '">' +
        [['', 'rel_none'], ['before', 'rel_before'], ['after', 'rel_after'], ['similar', 'rel_similar']].map(function (x) {
          return '<option value="' + x[0] + '"' + (d.position_relation === x[0] ? ' selected' : '') + '>' + esc(P(x[1])) + '</option>';
        }).join('') + '</select><select id="sg-target" name="position_target" aria-label="' + esc(P('sugg_target')) + '">' + targetOptions(d) + '</select></div></fieldset>';
      h = modalShell(m.id ? T('sugg_title_edit', null, true) : T('sugg_title_new', null, true), '<form id="sugg-form" novalidate>' + body + '</form>',
        '<button type="button" class="btn" data-act="close-modal">' + T('cancel', null, true) + '</button><button type="button" class="btn primary" data-act="save-sugg" data-testid="save-sugg">' + T('sugg_save', null, true) + '</button>');
    }
    $modal.innerHTML = h;
  }
  function readSuggForm() {
    var f = document.getElementById('sugg-form'); if (!f) return;
    ['name', 'detail', 'group_choice', 'new_group_name', 'position_relation', 'position_target'].forEach(function (k) { var el = f.elements[k]; if (el) ui.modal.draft[k] = el.value; });
  }
  function openModal(m, opener) {
    ui.modalReturn = focusKey(opener || document.activeElement);
    ui.modal = m; renderModal();
    var first = m.type === 'sugg' ? document.getElementById('sg-name') : $modal.querySelector('button, input, select, textarea');
    if (first) first.focus();
  }
  function closeModal() { ui.modal = null; renderModal(); restoreFocus(ui.modalReturn); }
  function saveSugg() {
    readSuggForm();
    var m = ui.modal, d = m.draft;
    d.name = (d.name || '').trim();
    if (!d.name) { m.error = P('sugg_name_required'); renderModal(); document.getElementById('sg-name').focus(); return; }
    if (d.position_relation && !d.position_target) { m.error = P('sugg_target_required'); renderModal(); document.getElementById('sg-target').focus(); return; }
    if (!d.position_relation) d.position_target = '';
    if (d.group_choice !== 'new') d.new_group_name = '';
    commit(function () {
      if (m.id) {
        var s = S.suggestions.filter(function (x) { return x.id === m.id; })[0];
        Object.keys(d).forEach(function (k) { s[k] = d[k]; }); s.updated_at = nowISO();
      } else {
        d.id = 's' + Date.now().toString(36) + rndInt(1e6).toString(36); d.created_at = nowISO();
        S.suggestions.push(d);
      }
    });
    ui.modal = null; renderModal(); restoreFocus(ui.modalReturn);
  }

  // ------------------------------------------------------------------ focus management
  function focusKey(el) {
    if (!el || !el.getAttribute) return null;
    if (el.id) return '#' + el.id;
    var act = el.getAttribute('data-act'); if (!act) return null;
    return [act, el.getAttribute('data-ctx') || '', el.getAttribute('data-id') || ''];
  }
  function restoreFocus(k) {
    if (!k) return;
    var el = null;
    if (typeof k === 'string') el = document.querySelector(k);
    else {
      el = document.querySelector('[data-act="' + k[0] + '"]' + (k[1] ? '[data-ctx="' + k[1] + '"]' : '') + (k[2] ? '[data-id="' + k[2] + '"]' : ''));
      if ((!el || el.disabled) && (k[0] === 'move-up' || k[0] === 'move-down')) el = document.querySelector('[data-act="row"][data-ctx="' + k[1] + '"][data-id="' + k[2] + '"]');
      if (!el && k[0] === 'remove') el = document.querySelector('[data-act="toggle-rank"][data-ctx="' + k[1] + '"][data-id="' + k[2] + '"]');
    }
    if (el && !el.disabled) { try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); } }
  }
  function render() {
    var fk = focusKey(document.activeElement);
    document.documentElement.lang = L() === 'en' ? 'en' : 'zh-CN';
    document.title = P('title');
    renderHeader(); renderStatus(); renderProgress();
    var s = S && !ui.done ? STEPS[S.step] : null;
    if (ui.done) $main.innerHTML = viewDone();
    else if (!S) $main.innerHTML = '';
    else if (s === 'info') $main.innerHTML = viewInfo();
    else if (s.indexOf('g:') === 0) $main.innerHTML = viewGroup(s.slice(2));
    else if (s === 'top') $main.innerHTML = viewTop();
    else if (s === 'missing') $main.innerHTML = viewMissing();
    else $main.innerHTML = viewReview();
    $main.setAttribute('data-step', ui.done ? 'done' : s || '');
    if (ui.modal) renderModal();
    else restoreFocus(fk);
  }
  /** Refresh only the status text and Next button (used while typing, so inputs keep focus). */
  function refreshNav() {
    var ok = stepComplete(S.step), btn = document.querySelector('[data-testid=next]'), st = document.querySelector('[data-testid=ab-status]');
    if (btn) btn.disabled = !ok || ui.allocating;
    if (st && STEPS[S.step] === 'info') { st.innerHTML = ok ? T('info_ready') : T('info_missing'); st.classList.toggle('ok', ok); }
    renderProgress();
  }

  // ------------------------------------------------------------------ events
  function handle(act, el, ev) {
    var ctx = el.getAttribute('data-ctx'), id = el.getAttribute('data-id'), msg;
    switch (act) {
      case 'toggle-rank': commit(function () { msg = toggleRank(ctx, id); }); live(msg); break;
      case 'toggle-unable': commit(function () { msg = toggleUnable(ctx, id); }); live(msg); break;
      case 'move-up': commit(function () { msg = moveRank(ctx, id, -1); }); if (msg) live(msg); break;
      case 'move-down': commit(function () { msg = moveRank(ctx, id, 1); }); if (msg) live(msg); break;
      case 'remove': commit(function () { msg = removeRank(ctx, id); }); live(msg); break;
      case 'toggle-en': ui.showEn[id] = !ui.showEn[id]; render(); if (ui.modal) { renderModal(); restoreFocus(['toggle-en', '', id]); } break;
      case 'show-item': ui.openDetails['single:defs:' + id] = true; openModal({ type: 'item', id: id }, el); break;
      case 'show-group': openModal({ type: 'group', id: id }, el); break;
      case 'open-ref': openModal({ type: 'ref' }, el); break;
      case 'open-privacy': openModal({ type: 'privacy' }, el); break;
      case 'close-modal': case 'modal-backdrop': closeModal(); break;
      case 'goto': goStep(parseInt(id, 10)); break;
      case 'next': {
        if (!canAdvance()) break;
        var split = currentSplit();
        if (S.step === 0) startOrder();
        else if (split && split.phase < 2) splitNext(split, STEPS[S.step].slice(2));
        else goStep(S.step + 1);
        break;
      }
      case 'prev': case 'undo-pick': {
        var part = currentSplit();
        if (part && (part.phase === 1 || part.phase === 2 || act === 'undo-pick')) splitBack(part, STEPS[S.step].slice(2));
        else goStep(S.step - 1);
        break;
      }
      case 'prefer': pickWinner(ctx, id); break;
      case 'use-local':
        if (!S.design && ui.allocFailed && stepComplete(0)) { ui.allocFailed = false; useLocalOrder(); goStep(1); }
        break;
      case 'add-sugg': {
        var isG = ctx && ctx !== 'final';
        openModal({ type: 'sugg', id: null, draft: { context: isG ? 'group' : 'final', group_id: isG ? ctx : null, name: '', detail: '', group_choice: isG ? ctx : '', new_group_name: '', position_relation: '', position_target: '' } }, el);
        break;
      }
      case 'edit-sugg': openModal({ type: 'sugg', id: id, draft: JSON.parse(JSON.stringify(S.suggestions.filter(function (x) { return x.id === id; })[0])) }, el); break;
      case 'del-sugg': if (window.confirm(P('confirm_delete'))) commit(function () { S.suggestions = S.suggestions.filter(function (x) { return x.id !== id; }); }); break;
      case 'save-sugg': saveSugg(); break;
      case 'submit': submit(); break;
      case 'download-draft': downloadJSON(buildResponse(false)); break;
      case 'download-local': if (pending) downloadJSON(pending); break;
      case 'retry-submit': retryCount = 0; sendPending(); break;
      case 'retry-connect': probe(); break;
      case 'start-over': if (window.confirm(P('confirm_start_over'))) { lsDel(KEY_DRAFT); S = newState(); ui.restored = false; save(); render(); focusMain(); } break;
      case 'new-response': if (!pending && window.confirm(P('confirm_new'))) { lsDel(KEY_DONE); ui.done = null; ui.error = ''; retryCount = 0; S = newState(); ui.restored = false; save(); render(); focusMain(); probe(); } break;
      default: break;
    }
  }
  var suppressClick = false;
  document.addEventListener('click', function (ev) {
    if (suppressClick) { ev.preventDefault(); ev.stopPropagation(); return; }
    var el = ev.target.closest('[data-act]');
    if (!el || el.disabled) return;
    var act = el.getAttribute('data-act');
    if (['lang', 'sugg-group', 'row', 'info', 'info-area', 'info-select'].indexOf(act) >= 0) return;
    if (!S) return;
    handle(act, el, ev);
  });
  document.addEventListener('input', function (ev) {
    var el = ev.target, act = el.getAttribute && el.getAttribute('data-act');
    if (act === 'info' && S) { S.respondent[el.name === 'nickname' ? 'name' : el.name] = el.value; save(); refreshNav(); }
  });
  document.addEventListener('change', function (ev) {
    var el = ev.target, act = el.getAttribute && el.getAttribute('data-act');
    if (act === 'lang') {
      var v = el.value;
      if (!S || v === S.lang) return;
      if (ui.done) { S.lang = v; render(); return; }
      S.lang = v; S.lang_history.push({ lang: v, at: nowISO() });
      save(); render(); if (ui.modal) renderModal();
      var r = document.querySelector('input[name="lang"][value="' + v + '"]'); if (r) r.focus();
      live(P('announce_lang'));
    } else if (act === 'info-area') {
      var a = S.respondent.areas, i = a.indexOf(el.value);
      if (el.checked && i < 0) a.push(el.value);
      if (!el.checked && i >= 0) a.splice(i, 1);
      a.sort(function (x, y) { return AREAS.indexOf(x) - AREAS.indexOf(y); });
      save(); render();
    } else if (act === 'info-select') {
      S.respondent[el.name] = el.value; save(); render();
    } else if (act === 'sugg-group') {
      readSuggForm(); renderModal(); var g = document.getElementById('sg-group'); if (g) g.focus();
    }
  });
  document.addEventListener('toggle', function (ev) { var k = ev.target.getAttribute && ev.target.getAttribute('data-key'); if (k) ui.openDetails[k] = ev.target.open; }, true);
  document.addEventListener('keydown', function (ev) {
    if (ui.modal) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeModal(); return; }
      if (ev.key === 'Tab') {
        var f = $modal.querySelectorAll('button, input, select, textarea, summary, [tabindex="0"]');
        if (!f.length) return;
        if (ev.shiftKey && document.activeElement === f[0]) { ev.preventDefault(); f[f.length - 1].focus(); }
        else if (!ev.shiftKey && document.activeElement === f[f.length - 1]) { ev.preventDefault(); f[0].focus(); }
      }
      return;
    }
    if (ev.key === 'Enter' && ev.target.getAttribute && ev.target.getAttribute('data-act') === 'info') { ev.preventDefault(); return; }
    var row = ev.target.closest && ev.target.closest('.order-row');
    if (!row || ev.target !== row) return;
    var ctx = row.getAttribute('data-ctx'), id = row.getAttribute('data-id'), msg;
    if ((ev.altKey || ev.ctrlKey) && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
      ev.preventDefault(); commit(function () { msg = moveRank(ctx, id, ev.key === 'ArrowUp' ? -1 : 1); }); restoreFocus(['row', ctx, id]); if (msg) live(msg);
    } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault(); var sib = ev.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling; if (sib && sib.classList.contains('order-row')) sib.focus();
    } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
      ev.preventDefault();
      var next = row.nextElementSibling && row.nextElementSibling.classList.contains('order-row') ? row.nextElementSibling : row.previousElementSibling;
      var nk = next ? ['row', ctx, next.getAttribute('data-id')] : null;
      commit(function () { msg = removeRank(ctx, id); }); restoreFocus(nk); live(msg);
    }
  });

  // ------------------------------------------------------------------ drag and drop
  // Drag an item into "Your ranking" (numbered slots), drag rows to reorder, drag a row back to the items to
  // remove it. Mouse: drag from anywhere on a card or row. Touch / pen: drag from the ⠿ handle.
  var drag = null;
  function dragSource(ev) {
    var t = ev.target;
    if (!t || !t.closest || !S || ui.done) return null;
    var h = t.closest('[data-drag]');
    if (h) return { el: h, id: h.getAttribute('data-drag'), ctx: h.getAttribute('data-ctx'), handle: true };
    if (ev.pointerType !== 'mouse') return null;
    if (t.closest('.row-btns, details, summary, .gcard-foot, a, input, select, textarea, .en-toggle')) return null;
    var s = t.closest('.gcard-main[data-act=toggle-rank], .order-row');
    if (!s || !s.getAttribute('data-id')) return null;
    return { el: s, id: s.getAttribute('data-id'), ctx: s.getAttribute('data-ctx'), handle: false };
  }
  function dragUpdate(x, y) {
    var d = drag, panel = document.querySelector('.order-panel[data-ctx="' + d.ctx + '"]');
    d.ghost.style.left = (x + 14) + 'px'; d.ghost.style.top = (y + 10) + 'px';
    var inside = false;
    if (panel) { var pr = panel.getBoundingClientRect(); inside = x >= pr.left - 16 && x <= pr.right + 16 && y >= pr.top - 16 && y <= pr.bottom + 16; }
    d.target = null;
    if (panel) panel.classList.toggle('drop-active', inside);
    if (inside) {
      var list = panel.querySelector('.order-list');
      var rows = Array.prototype.filter.call(list.querySelectorAll('.order-row'), function (r) { return r.getAttribute('data-id') !== d.id; });
      var idx = 0;
      rows.forEach(function (r) { var rr = r.getBoundingClientRect(); if (y > rr.top + rr.height / 2) idx++; });
      var before = rows[idx] || list.querySelector('.order-slot') || null;
      if (d.ph.parentNode !== list || d.ph.nextSibling !== before) list.insertBefore(d.ph, before);
      d.target = { type: 'insert', index: idx };
    } else {
      if (d.ph.parentNode) d.ph.parentNode.removeChild(d.ph);
      var over = document.elementFromPoint(x, y);
      over = over && over.closest && over.closest('.grid9');
      if (d.fromRanked && over) d.target = { type: 'remove' };
    }
    d.ghost.classList.toggle('remove', !!(d.target && d.target.type === 'remove'));
    d.ghost.querySelector('.dg-hint').textContent = d.target ? (d.target.type === 'remove' ? '✕ ' + P('remove') : '↓ ' + P('rank_n', { n: d.target.index + 1 })) : '';
  }
  function dragStart() {
    var d = drag;
    d.started = true;
    try { d.src.el.setPointerCapture(d.pid); } catch (e) { /* ignore */ }
    try { window.getSelection().removeAllRanges(); } catch (e) { /* ignore */ }
    document.body.classList.add('is-dragging');
    d.ghost = document.createElement('div'); d.ghost.className = 'drag-ghost'; d.ghost.setAttribute('aria-hidden', 'true');
    d.ghost.innerHTML = '<div class="dg-name">' + esc(plainName(d.id)) + '</div><div class="dg-hint"></div>';
    document.body.appendChild(d.ghost);
    d.ph = document.createElement('li'); d.ph.className = 'order-placeholder'; d.ph.setAttribute('aria-hidden', 'true');
    var row = document.querySelector('.order-row[data-ctx="' + d.ctx + '"][data-id="' + d.id + '"]'); if (row) row.classList.add('drag-src');
    var card = document.querySelector('[data-act="toggle-rank"][data-ctx="' + d.ctx + '"][data-id="' + d.id + '"]');
    if (card) (card.closest('.gcard') || card).classList.add('drag-src');
    (function scrollLoop() {
      if (!drag || !drag.started) return;
      var m = 70, v = 0;
      if (drag.y < m) v = -Math.ceil((m - drag.y) / 5);
      else if (drag.y > window.innerHeight - m) v = Math.ceil((drag.y - window.innerHeight + m) / 5);
      if (v) { window.scrollBy(0, v); dragUpdate(drag.x, drag.y); }
      requestAnimationFrame(scrollLoop);
    })();
  }
  function dragCleanup() {
    var d = drag; drag = null;
    document.body.classList.remove('is-dragging');
    if (d && d.ghost) d.ghost.remove();
    if (d && d.ph && d.ph.parentNode) d.ph.parentNode.removeChild(d.ph);
    suppressClick = true; setTimeout(function () { suppressClick = false; }, 60);
    return d;
  }
  document.addEventListener('pointerdown', function (ev) {
    if (ev.button !== 0 || drag) return;
    var src = dragSource(ev);
    if (!src) return;
    drag = { src: src, ctx: src.ctx, id: src.id, pid: ev.pointerId, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, started: false, target: null,
      fromRanked: rc(src.ctx).ranking.indexOf(src.id) >= 0 };
    if (src.handle) ev.preventDefault();
  });
  document.addEventListener('pointermove', function (ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    drag.x = ev.clientX; drag.y = ev.clientY;
    if (!drag.started) { if (Math.abs(ev.clientX - drag.x0) + Math.abs(ev.clientY - drag.y0) < 6) return; dragStart(); }
    ev.preventDefault();
    dragUpdate(ev.clientX, ev.clientY);
  });
  document.addEventListener('pointerup', function (ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    if (!drag.started) { drag = null; return; }
    var d = dragCleanup(), msg = null;
    if (d.target && d.target.type === 'insert') {
      commit(function () {
        var r = rc(d.ctx);
        var i = r.ranking.indexOf(d.id); if (i >= 0) r.ranking.splice(i, 1);
        var u = r.unable.indexOf(d.id); if (u >= 0) r.unable.splice(u, 1);
        r.ranking.splice(Math.min(d.target.index, r.ranking.length), 0, d.id);
        msg = P('announce_ranked', { name: nm(d.id), n: r.ranking.indexOf(d.id) + 1 });
      });
    } else if (d.target && d.target.type === 'remove') commit(function () { msg = removeRank(d.ctx, d.id); });
    else render();
    if (msg) live(msg);
  });
  document.addEventListener('pointercancel', function (ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    var started = drag.started; dragCleanup(); if (started) render();
  });

  // ------------------------------------------------------------------ init
  function loadDraft() {
    var raw = lsGet(KEY_DRAFT); if (!raw) return null;
    try {
      var d = JSON.parse(raw);
      if (d.schema !== SCHEMA || d.bank_version !== BANK.version || !d.groups || !d.top) return null;
      return d;
    } catch (e) { return null; }
  }
  function probe() {
    ui.mode = 'checking';
    renderStatus();
    ui.healthPromise = checkHealth().then(function () {
      if (S && !ui.done) { S.mode = ui.mode; save(); renderStatus(); }
    });
  }
  function init() {
    var doneRaw = lsGet(KEY_DONE);
    if (doneRaw) { try { ui.done = JSON.parse(doneRaw); } catch (e) { ui.done = null; } }
    if (ui.done) {
      S = { lang: ui.done.lang || 'bi' };
      if (ui.done.mode !== 'server') pending = readLocal(ui.done.response_id);
      if (ui.done.mode === 'offline' && ui.done.pending === true) ui.done.mode = 'pending';
      render(); resumePending(); return;
    }
    var d = loadDraft();
    if (d) {
      S = d;
      // Keep the order and ranking method of any v2 response already in progress.
      if (!S.group_order) {
        S.group_order = GROUP_IDS.slice();
        if (S.max_step > 0 || S.step > 0) S.design = {name:'legacy',source:'legacy'};
      }
      delete S.guide;
      useSteps(S.group_order);
      ui.restored = S.step > 0 || !!d.respondent.name || !!d.respondent.areas.length || !!d.respondent.stage;
      if (S.step > firstIncomplete()) S.step = firstIncomplete();
    } else S = newState();
    save();
    probe();
    render();
  }
  window.__survey = {
    state: function () { return JSON.parse(JSON.stringify(S)); },
    ui: function () { return { mode: ui.mode, done: ui.done, error: ui.error }; },
    get steps() { return STEPS.slice(); },
    buildResponse: function () { return buildResponse(false); }
  };
  init();
})();
