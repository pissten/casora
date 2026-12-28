// Adaptive Lighting on a tile: an Adaptive Lighting mark + play/pause button in the top-right
// (directly underneath the tile's toggle switch when visible, or in the toggle slot when not).
// Every light the tile stands for (one lamp, a group, a room, the house) is included when an
// adaptive_lighting switch lists it, whether that switch or lamp is currently on or off.
(function () {
  if (typeof window === 'undefined') return;

  function lightsOf(cfg) {
    if (!cfg) return [];
    if (typeof cfg === 'string') {
      try { cfg = JSON.parse(cfg); } catch (e) { return []; }
    }
    var lights = cfg && cfg.lights;
    if (!Array.isArray(lights)) return [];
    return lights.filter(function (x) { return typeof x === 'string' && x.indexOf('.') > 0; });
  }

  function manualOf(list) {
    var out = {};
    if (!Array.isArray(list)) return out;
    list.forEach(function (x) { if (typeof x === 'string') out[x] = true; });
    return out;
  }

  function regOf(entities, id) {
    if (!entities) return null;
    if (typeof entities.get === 'function') {
      var got = entities.get(id);
      if (got) return got;
    }
    return entities[id] || null;
  }

  // Switches that represent an adaptive_lighting setup.
  // Combines backend WS map (extraMap, needed when include_config_in_attributes is False)
  // with attributes.configuration.lights fallback.
  function switches(states, entities, extraMap) {
    var out = [];
    var extra = extraMap || {};
    var keys = {};
    Object.keys(states || {}).forEach(function (k) { keys[k] = 1; });
    Object.keys(extra).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (id) {
      if (id.indexOf('switch.') !== 0) return;
      var st = states && states[id];
      var a = (st && st.attributes) || {};
      var reg = regOf(entities, id);
      var fromCfg = lightsOf(a.configuration);
      var fromWs = Array.isArray(extra[id]) ? extra[id].filter(function (x) { return typeof x === 'string' && x.indexOf('.') > 0; }) : [];
      var lights = fromCfg.length ? fromCfg : fromWs;
      var known = (reg && (reg.platform === 'adaptive_lighting' || reg.platform === 'adaptive_lighting_knx')) || fromWs.length > 0;
      if (!known && !(lights.length && Array.isArray(a.manual_control))) return;
      if (!lights.length) return;
      var hasMcList = Array.isArray(a.manual_control);
      var swOff = !!(st && st.state === 'off' && !hasMcList);
      var manual = manualOf(a.manual_control);
      if (swOff) {
        lights.forEach(function (lid) { manual[lid] = true; });
      }
      out.push({ id: id, lights: lights, manual: manual, switchOff: !!(st && st.state === 'off') });
    });
    return out;
  }

  function index(list) {
    var map = {};
    (list || []).forEach(function (sw) {
      sw.lights.forEach(function (lid) {
        (map[lid] || (map[lid] = [])).push({
          switchId: sw.id,
          paused: !!sw.manual[lid],
          switchOff: !!sw.switchOff,
        });
      });
    });
    return map;
  }

  // The tile's own entity, its group members (recursively expanded), and any room/tally lights.
  function collect(entity, states, vars, tally) {
    var id = (entity && entity.entity_id) || '';
    var ids = [];
    if (typeof tally === 'function') {
      try {
        var got = tally(entity, states, null, vars) || [];
        for (var i = 0; i < got.length; i++) ids.push(got[i]);
      } catch (e) { /* tile without light tally keeps its own entity */ }
    }
    if (id) ids.push(id);
    if (vars && typeof vars.toggle_entity === 'string') ids.push(vars.toggle_entity);
    if (vars && typeof vars.group_entity === 'string') ids.push(vars.group_entity);
    var mem = entity && entity.attributes && entity.attributes.entity_id;
    if (Array.isArray(mem)) mem.forEach(function (m) { if (typeof m === 'string') ids.push(m); });
    if (vars && Array.isArray(vars.lights)) {
      vars.lights.forEach(function (m) { if (typeof m === 'string') ids.push(m); });
    }
    if (vars && Array.isArray(vars.active_entities)) {
      vars.active_entities.forEach(function (m) { if (typeof m === 'string' && m.indexOf('light.') === 0) ids.push(m); });
    }
    // Expand nested light groups present in states (preserving initial order first).
    var seen = {};
    var unique = [];
    ids.forEach(function (x) {
      if (!x || seen[x]) return;
      seen[x] = 1;
      unique.push(x);
    });
    for (var k = 0; k < unique.length && unique.length < 120; k++) {
      var cur = unique[k];
      var sub = states && states[cur] && states[cur].attributes && states[cur].attributes.entity_id;
      if (Array.isArray(sub)) {
        sub.forEach(function (m) {
          if (typeof m === 'string' && !seen[m]) {
            seen[m] = 1;
            unique.push(m);
          }
        });
      }
    }
    return unique;
  }

  // One control for every setup that lists one of these lamps.
  // Paused only when every listed lamp is in manual_control, so play means "resume all".
  function plan(ids, map) {
    var by = {};
    var offBy = {};
    var paused = true;
    var n = 0;
    (ids || []).forEach(function (id) {
      (map[id] || []).forEach(function (h) {
        var bucket = by[h.switchId] || (by[h.switchId] = []);
        if (bucket.indexOf(id) < 0) bucket.push(id);
        if (h.switchOff) offBy[h.switchId] = true;
        if (!h.paused) paused = false;
        n++;
      });
    });
    if (!n) return null;
    return {
      paused: paused,
      switches: Object.keys(by).map(function (sid) {
        return { id: sid, lights: by[sid], switchOff: !!offBy[sid] };
      }),
    };
  }

  function friendlyName(states, id) {
    var st = states && states[id];
    var fn = st && st.attributes && st.attributes.friendly_name;
    if (fn) return String(fn);
    return String(id || '').split('.').pop().replace(/_/g, ' ');
  }

  function expandLights(lightIds, states) {
    var seen = {};
    var out = [];
    (lightIds || []).forEach(function (id) {
      if (typeof id !== 'string' || !id || seen[id]) return;
      seen[id] = 1;
      out.push(id);
    });
    for (var i = 0; i < out.length && out.length < 240; i++) {
      var cur = out[i];
      var sub = states && states[cur] && states[cur].attributes && states[cur].attributes.entity_id;
      if (Array.isArray(sub)) {
        sub.forEach(function (m) {
          if (typeof m === 'string' && !seen[m]) {
            seen[m] = 1;
            out.push(m);
          }
        });
      }
    }
    return out;
  }

  function buildRowObj(sw, matchedLights, states) {
    var st = states && states[sw.id];
    var isOn = !!(st && st.state === 'on');
    var allPaused = !isOn || matchedLights.every(function (lid) { return !!sw.manual[lid]; });
    var rawName = friendlyName(states, sw.id).replace(/^adaptive lighting:\s*/i, '').trim();
    return {
      id: sw.id,
      name: rawName || friendlyName(states, sw.id),
      fullName: friendlyName(states, sw.id),
      on: isOn,
      paused: allPaused,
      lights: matchedLights.slice(),
    };
  }

  function rowsForLights(lightIds, h) {
    var states = (h && h.states) || {};
    var entities = (h && h.entities) || {};
    if (h && typeof fetchWsMap === 'function') fetchWsMap(h);
    var expanded = expandLights(lightIds, states);
    var expSet = {};
    expanded.forEach(function (id) { expSet[id] = 1; });
    var swList = switches(states, entities, api._wsMap);
    var rows = [];
    swList.forEach(function (sw) {
      var match = sw.lights.filter(function (lid) { return !!expSet[lid]; });
      if (!match.length) return;
      rows.push(buildRowObj(sw, match, states));
    });
    rows.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return rows;
  }

  function rowForSwitch(switchId, h) {
    if (!switchId || switchId.indexOf('switch.') !== 0) return null;
    var states = (h && h.states) || {};
    var entities = (h && h.entities) || {};
    if (h && typeof fetchWsMap === 'function') fetchWsMap(h);
    var swList = switches(states, entities, api._wsMap);
    for (var i = 0; i < swList.length; i++) {
      if (swList[i].id === switchId) {
        return buildRowObj(swList[i], swList[i].lights, states);
      }
    }
    return null;
  }

  function togglePause(swId, lights, nextPaused, h) {
    var targetH = h || (typeof hass === 'function' ? hass() : null);
    if (!swId || !targetH || typeof targetH.callService !== 'function') return;
    var st = targetH.states && targetH.states[swId];
    var swOff = !!(st && st.state === 'off');
    if (window.casoraHaptic) window.casoraHaptic('light');
    if (!nextPaused && swOff) {
      targetH.callService('switch', 'turn_on', { entity_id: swId });
    }
    targetH.callService('adaptive_lighting', 'set_manual_control', {
      entity_id: swId,
      lights: Array.isArray(lights) && lights.length ? lights : undefined,
      manual_control: !!nextPaused,
    });
  }

  function toggleSwitch(swId, h) {
    var targetH = h || (typeof hass === 'function' ? hass() : null);
    if (!swId || !targetH || typeof targetH.callService !== 'function') return;
    if (window.casoraHaptic) window.casoraHaptic('light');
    targetH.callService('switch', 'toggle', { entity_id: swId });
  }

  var AL_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" aria-hidden="true" style="display:block;flex:none;">'
    + '<path d="M5.2 18.8L18.8 5.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'
    + '<path d="M9.6 4.1a4.2 4.2 0 1 0 3.7 5.7A3.2 3.2 0 0 1 9.6 4.1Z" fill="currentColor"/>'
    + '<circle cx="5.2" cy="5.5" r=".95" fill="currentColor"/>'
    + '<circle cx="11.8" cy="3.7" r=".7" fill="currentColor"/>'
    + '<path d="M11.6 15.6a3.4 3.4 0 0 0 4.8-4.8Z" fill="currentColor"/>'
    + '<path d="M17.9 12.2h1.9M17 15.2l1.4 1.4M14.3 17.1v1.9M12 16.9l-1.2 1.2M18 9.2l1.2-1.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'
    + '</svg>';

  var api = window._casoraAdaptive = window._casoraAdaptive || {};
  api.switches = switches;
  api.index = index;
  api.collect = collect;
  api.plan = plan;
  api.rowsForLights = rowsForLights;
  api.rowForSwitch = rowForSwitch;
  api.togglePause = togglePause;
  api.toggleSwitch = toggleSwitch;
  api.glyphSvg = AL_SVG;
  if (!window.document || window.document.nodeType !== 9) return;
  if (api._booted) return;
  api._booted = true;

  function tr(s) { return window.casoraTr ? window.casoraTr(s) : s; }

  function hass() {
    var ha = document.querySelector('home-assistant');
    return ha && ha.hass;
  }

  function haCard(card) {
    return card.shadowRoot && card.shadowRoot.querySelector('ha-card');
  }

  var SKIP_TPL = /^(casora_badge_|casora_room$|casora_scene_|casora_menu_|casora_assist_|casora_notifications_|casora_settings_|casora_time$|casora_weather$|casora_mobile_|casora_now_playing)/;

  var CSS = [
    '.cs-al{position:absolute;z-index:6;display:inline-flex;align-items:center;gap:5px;',
    'height:32px;padding:0 10px;border-radius:999px;box-sizing:border-box;pointer-events:auto;cursor:pointer;user-select:none;-webkit-user-select:none;',
    'background:rgba(140,115,90,.12);',
    'border:1px solid rgba(140,115,90,.22);',
    'color:var(--casora-entity-name, var(--primary-text-color));line-height:0;',
    'transition:background .16s ease, border-color .16s ease, transform .12s ease, opacity .16s ease;}',
    '.cs-al::after{content:\'\';position:absolute;inset:-6px;}',
    '.cs-al:active{transform:scale(.94);}',
    '.cs-al[data-paused="0"]{background:rgba(255,159,10,.16);border-color:rgba(255,159,10,.34);}',
    '.cs-al-mark{width:17px;height:17px;display:inline-flex;align-items:center;justify-content:center;color:var(--casora-color-orange, #e07a00);opacity:.72;}',
    '.cs-al[data-paused="0"] .cs-al-mark{opacity:1;}',
    '.cs-al.cs-al-slot{top:calc(var(--casora-icon-center-y, 38px) - 16px);',
    'right:var(--casora-entity-inner-pad-current, var(--casora-entity-inner-pad-desktop, 20px));}',
    '.cs-al-go{border:0;padding:0;margin:0;width:18px;height:18px;border-radius:999px;background:transparent;',
    'display:inline-flex;align-items:center;justify-content:center;cursor:pointer;color:inherit;}',
    '.cs-al-go ha-icon{--mdc-icon-size:17px;width:17px;height:17px;display:inline-flex;align-items:center;justify-content:center;}',
    '@media (max-width:767px),(max-height:500px),(max-height:600px) and (hover:hover){',
    'ha-card:has(>.cs-al) #name{margin-inline-end:64px;}}',
  ].join('');

  // Find the Adaptive Lighting control in the event path (shadow DOM included).
  function rowOf(ev) {
    var path = (ev.composedPath && ev.composedPath()) || [];
    for (var i = 0; i < path.length; i++) {
      var n = path[i];
      if (n && n.classList && n.classList.contains('cs-al')) return n;
    }
    return null;
  }

  function block(ev) {
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    if (ev.cancelable) ev.preventDefault();
  }

  function place(card, row) {
    var host = haCard(card);
    var root = card.shadowRoot;
    if (!host || !root) return;
    var pick = null;
    ['#toggle', '#progress', '#timer'].some(function (sel) {
      var el = root.querySelector(sel);
      if (!el) return false;
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      var rect = el.getBoundingClientRect();
      if (rect.height < 6 || rect.width < 6) return false;
      pick = el;
      return true;
    });
    if (!pick) {
      row.classList.add('cs-al-slot');
      row.style.top = '';
      row.style.right = '';
      return;
    }
    var hr = host.getBoundingClientRect();
    var ar = pick.getBoundingClientRect();
    if (hr.height < 10) {
      row.classList.add('cs-al-slot');
      return;
    }
    var rr = row.getBoundingClientRect();
    var rowH = rr.height > 10 ? rr.height : 32;
    row.classList.remove('cs-al-slot');
    row.style.top = Math.round((ar.top + ar.bottom) / 2 - hr.top - rowH / 2) + 'px';
    row.style.right = Math.max(8, Math.round(hr.right - ar.left + 8)) + 'px';
  }

  function paint(row, spec) {
    row._csPlan = spec;
    row.setAttribute('data-paused', spec.paused ? '1' : '0');
    var icon = row.querySelector('.cs-al-go ha-icon');
    var name = spec.paused ? 'mdi:play' : 'mdi:pause';
    if (icon) {
      icon.icon = name;
      icon.setAttribute('icon', name);
    }
    var label = tr(spec.paused ? 'Adaptives Licht fortsetzen' : 'Adaptives Licht pausieren');
    row.setAttribute('aria-label', label);
    var btn = row.querySelector('.cs-al-go');
    if (btn) btn.setAttribute('aria-label', label);
    row.title = tr('Adaptives Licht') + ' · ' + label;
  }

  function toggleRow(row) {
    var now = Date.now();
    if (now - (row._csTapAt || 0) < 350) return;
    row._csTapAt = now;
    var spec = row._csPlan;
    var h = hass();
    if (!spec || !h || typeof h.callService !== 'function') return;
    var next = !spec.paused;
    if (window.casoraHaptic) window.casoraHaptic('light');
    // Keep the tile from treating this as its own tap (popup / toggle).
    window._casoraSuppressDismiss = Date.now() + 700;
    window._casoraUILastTap = Date.now();
    spec.switches.forEach(function (sw) {
      if (!next && sw.switchOff) {
        h.callService('switch', 'turn_on', { entity_id: sw.id });
      }
      h.callService('adaptive_lighting', 'set_manual_control', {
        entity_id: sw.id,
        lights: sw.lights,
        manual_control: next,
      });
    });
    spec.paused = next;
    paint(row, spec);
  }

  // Capture on window BEFORE button-card sees the tap – otherwise the tile's
  // own popup opens (same pattern as dish-start / music / plex recent).
  if (!api._tapBound) {
    api._tapBound = true;
    var tp0 = null;
    var steal = function (ev) {
      // Stop the event on window capture so it never reaches the tile.
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    };
    window.addEventListener('pointerdown', function (ev) {
      if (!rowOf(ev)) return;
      steal(ev);
      tp0 = { x: ev.clientX, y: ev.clientY };
    }, true);
    window.addEventListener('touchstart', function (ev) {
      if (!rowOf(ev)) return;
      // Tell the popup sheet this touch belongs to a control, not a drag/dismiss.
      ev._casoraDialRing = true;
      steal(ev);
      var t = ev.touches && ev.touches[0];
      tp0 = t ? { x: t.clientX, y: t.clientY } : null;
    }, { capture: true, passive: true });
    window.addEventListener('touchend', function (ev) {
      var row = rowOf(ev);
      if (!row) return;
      block(ev);
      var t = ev.changedTouches && ev.changedTouches[0];
      if (tp0 && t && (Math.abs(t.clientX - tp0.x) > 24 || Math.abs(t.clientY - tp0.y) > 24)) {
        tp0 = null;
        return;
      }
      tp0 = null;
      toggleRow(row);
    }, true);
    window.addEventListener('click', function (ev) {
      var row = rowOf(ev);
      if (!row) return;
      block(ev);
      // A mouse click after a handled touchend: already toggled.
      if (Date.now() - (row._csTapAt || 0) < 450) return;
      if (tp0 && (Math.abs(ev.clientX - tp0.x) > 24 || Math.abs(ev.clientY - tp0.y) > 24)) {
        tp0 = null;
        return;
      }
      tp0 = null;
      toggleRow(row);
    }, true);
  }

  function ensure(card) {
    var host = haCard(card);
    var root = card.shadowRoot;
    if (!host || !root) return null;
    if (!root.querySelector('style.cs-al-css')) {
      var style = document.createElement('style');
      style.className = 'cs-al-css';
      style.textContent = CSS;
      root.appendChild(style);
    }
    var row = host.querySelector(':scope > .cs-al');
    if (row) return row;
    row = document.createElement('div');
    row.className = 'cs-al cs-al-slot';
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.innerHTML = '<span class="cs-al-mark">' + AL_SVG + '</span>'
      + '<span class="cs-al-go"><ha-icon icon="mdi:pause"></ha-icon></span>';
    host.appendChild(row);
    if (typeof ResizeObserver === 'function') {
      row._ro = new ResizeObserver(function () { place(card, row); });
      row._ro.observe(host);
    }
    return row;
  }

  function drop(card) {
    var host = haCard(card);
    if (!host) return;
    var row = host.querySelector(':scope > .cs-al');
    if (!row) return;
    if (row._ro) row._ro.disconnect();
    row.remove();
  }

  function fetchWsMap(h) {
    if (!h || typeof h.callWS !== 'function' || api._wsPending) return;
    if (api._wsMap && Date.now() - (api._wsAt || 0) < 60000) return;
    api._wsPending = true;
    Promise.resolve(h.callWS({ type: 'casora/adaptive_lighting' })).then(function (res) {
      api._wsPending = false;
      if (res && res.switches && typeof res.switches === 'object') {
        api._wsMap = res.switches;
        api._wsAt = Date.now();
        schedulePass(30);
      }
    }).catch(function () {
      api._wsPending = false;
    });
  }

  var painted = [];
  function pass() {
    var h = hass();
    if (!h || !h.states) return;
    fetchWsMap(h);
    var map = index(switches(h.states, h.entities, api._wsMap));
    if (!Object.keys(map).length && !painted.length) return;
    painted = [];
    var seen = [];
    var pendingShadow = false;
    var walk = function (root, d) {
      if (!root || d > 14 || !root.querySelectorAll) return;
      var cards = root.querySelectorAll('button-card');
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i];
        if (seen.indexOf(card) !== -1) continue;
        seen.push(card);
        var cfg = card._config || {};
        var tpl = [].concat(cfg.template || []);
        if (!tpl.some(function (t) { var s = String(t); return s.indexOf('casora_') === 0 && !SKIP_TPL.test(s); })) continue;
        // Skip cards rendered inside popups.
        var up = card;
        var inPopup = false;
        for (var p = 0; p < 12 && up; p++) {
          if (up.tagName === 'CASORA-POPUP') { inPopup = true; break; }
          up = up.parentElement || (up.parentNode && up.parentNode.host) || null;
        }
        if (inPopup) continue;
        if (!haCard(card)) { pendingShadow = true; continue; }
        var eid = cfg.entity || '';
        var st = (eid && h.states[eid]) || null;
        var ids = collect(st || { entity_id: eid, attributes: {} }, h.states, cfg.variables || {},
          window._casoraLightTallyIds
            ? function (entity, states, _h, vars) { return window._casoraLightTallyIds(entity, states, h, vars); }
            : null);
        var spec = plan(ids, map);
        if (!spec) { drop(card); continue; }
        var row = ensure(card);
        if (!row) continue;
        paint(row, spec);
        place(card, row);
        painted.push(card);
      }
      var all = root.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) if (all[j].shadowRoot) walk(all[j].shadowRoot, d + 1);
    };
    walk(document, 0);
    enhancePopupRows(h);
    painted = painted.filter(function (c) { return c.isConnected; });
    if (pendingShadow) schedulePass(250);
  }

  function entityIdOfRow(badge, hostEl, parentHost) {
    if (badge && badge.stateObj && typeof badge.stateObj.entity_id === 'string') {
      return badge.stateObj.entity_id;
    }
    var cands = [hostEl, parentHost];
    for (var i = 0; i < cands.length; i++) {
      var el = cands[i];
      if (!el) continue;
      if (el.config && typeof el.config.entity === 'string') return el.config.entity;
      if (el._config && typeof el._config.entity === 'string') return el._config.entity;
      if (el.stateObj && typeof el.stateObj.entity_id === 'string') return el.stateObj.entity_id;
    }
    return '';
  }

  function findOpenPopups() {
    var out = [];
    var add = function (el) {
      if (!el || out.indexOf(el) !== -1) return;
      if (typeof el.hasAttribute === 'function' && !el.hasAttribute('open')) return;
      if (!el.shadowRoot) return;
      out.push(el);
    };
    var ha = document.querySelector('home-assistant');
    if (ha && ha.shadowRoot && typeof ha.shadowRoot.querySelectorAll === 'function') {
      var inHa = ha.shadowRoot.querySelectorAll('casora-popup');
      for (var i = 0; i < inHa.length; i++) add(inHa[i]);
    }
    if (typeof document.querySelectorAll === 'function') {
      var inDoc = document.querySelectorAll('casora-popup');
      for (var j = 0; j < inDoc.length; j++) add(inDoc[j]);
    }
    if (window.casoraPopup) {
      add(window.casoraPopup.shown);
      add(window.casoraPopup._el);
    }
    return out;
  }

  function watchShadow(target, opts, hFn) {
    if (!target || target._csAlMo || typeof MutationObserver !== 'function') return;
    target._csAlMo = new MutationObserver(function () {
      enhancePopupRows(hFn());
      clearTimeout(api._popWait);
      api._popWait = setTimeout(function () { enhancePopupRows(hFn()); }, 160);
    });
    target._csAlMo.observe(target, opts);
  }

  function bindPopupOpenHook() {
    var cp = window.casoraPopup;
    if (!cp || cp._csAlWrapped || typeof cp.open !== 'function') return;
    cp._csAlWrapped = true;
    var origOpen = cp.open.bind(cp);
    cp.open = function () {
      var res = origOpen.apply(null, arguments);
      [50, 180, 420].forEach(function (ms) {
        setTimeout(function () { enhancePopupRows(hass()); }, ms);
      });
      return res;
    };
  }

  function enhancePopupRows(h) {
    var curH = h || hass();
    if (!curH || !curH.states) return;
    if (typeof fetchWsMap === 'function') fetchWsMap(curH);
    var pops = findOpenPopups();
    if (!pops.length) return;
    var cssText = '.cs-al-row-btn{position:relative;z-index:3;height:32px;border-radius:999px;border:1px solid rgba(140,115,90,0.22);padding:0 10px;margin-inline-end:10px;display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;flex:none;background:rgba(140,115,90,0.12);color:var(--primary-text-color);line-height:0;box-sizing:border-box;transition:background .15s ease,border-color .15s ease,transform .12s ease;}'
      + '.cs-al-row-btn[data-active="1"]{background:rgba(255,159,10,0.16);border-color:rgba(255,159,10,0.34);}'
      + '.cs-al-row-btn:active{transform:scale(.94);}'
      + '.cs-al-row-btn .cs-al-rm{display:inline-flex;width:16px;height:16px;color:var(--casora-color-orange,#e07a00);opacity:.72;}'
      + '.cs-al-row-btn[data-active="1"] .cs-al-rm{opacity:1;}'
      + '.cs-al-row-btn ha-icon{--mdc-icon-size:17px;width:17px;height:17px;display:inline-flex;align-items:center;justify-content:center;}';

    var paintRowBtn = function (btn, info) {
      btn._csAlInfo = info;
      var active = info.on && !info.paused;
      btn.setAttribute('data-active', active ? '1' : '0');
      var ic = btn.querySelector('ha-icon');
      var icName = active ? 'mdi:pause' : 'mdi:play';
      if (ic) { ic.icon = icName; if (ic.setAttribute) ic.setAttribute('icon', icName); }
      var lbl = tr(active ? 'Adaptives Licht pausieren' : 'Adaptives Licht fortsetzen');
      btn.setAttribute('aria-label', lbl);
      btn.title = (info.fullName || info.name) + ' · ' + lbl;
    };

    var walkRows = function (root, parentHost, d) {
      if (!root || d > 14 || typeof root.querySelectorAll !== 'function') return;
      // Directly check if this shadowRoot owns a state-badge inside an entity row.
      var hostTag = String((root.host && root.host.localName) || (root.host && root.host.tagName) || '').toLowerCase();
      if (hostTag === 'hui-entities-card' || hostTag === 'hui-toggle-entity-row' || hostTag === 'hui-generic-entity-row') {
        watchShadow(root, { childList: true, subtree: true }, hass);
      }
      var badge = root.querySelector ? root.querySelector('state-badge') : null;
      if (badge && (hostTag === 'hui-generic-entity-row' || hostTag === 'hui-toggle-entity-row' || !parentHost)) {
        var eid = entityIdOfRow(badge, root.host, parentHost);
        var info = rowForSwitch(eid, curH);
        if (!info && eid && eid.indexOf('switch.adaptive_lighting_') === 0 && !/^switch\.adaptive_lighting_(adapt_|sleep_mode_)/.test(eid)) {
          var stRaw = curH.states[eid];
          if (stRaw) {
            var isOn = stRaw.state === 'on';
            var mc = Array.isArray(stRaw.attributes && stRaw.attributes.manual_control) ? stRaw.attributes.manual_control : [];
            info = {
              id: eid,
              name: friendlyName(curH.states, eid).replace(/^adaptive lighting:\s*/i, '').trim(),
              fullName: friendlyName(curH.states, eid),
              on: isOn,
              paused: !isOn || mc.length > 0,
              lights: mc.length ? mc.slice() : [],
            };
          }
        }
        if (info) {
          var slot = badge.parentElement || root;
          var btn = slot.querySelector ? slot.querySelector(':scope > .cs-al-row-btn') : null;
          if (!btn && slot.children) {
            for (var ci = 0; ci < slot.children.length; ci++) {
              if (slot.children[ci] && slot.children[ci].classList && slot.children[ci].classList.contains('cs-al-row-btn')) {
                btn = slot.children[ci];
                break;
              }
            }
          }
          if (!btn) {
            if (root.querySelector && !root.querySelector('style.cs-al-row-css')) {
              var stEl = document.createElement('style');
              stEl.className = 'cs-al-row-css';
              stEl.textContent = cssText;
              root.appendChild(stEl);
            }
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'cs-al-row-btn';
            btn.innerHTML = '<span class="cs-al-rm">' + AL_SVG + '</span><ha-icon icon="mdi:pause"></ha-icon>';
            var swallow = function (ev) {
              if (ev.stopPropagation) ev.stopPropagation();
              if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
            };
            var onTap = function (ev) {
              swallow(ev);
              if (ev.preventDefault) ev.preventDefault();
              var b = ev.currentTarget || btn;
              var now = Date.now();
              if (now - (b._csAlTapAt || 0) < 350) return;
              b._csAlTapAt = now;
              var cur = b._csAlInfo;
              if (!cur) return;
              var nextPaused = !cur.paused;
              togglePause(cur.id, cur.lights, nextPaused, hass() || curH);
              var nextInfo = Object.assign({}, cur, { on: !nextPaused ? true : cur.on, paused: nextPaused });
              paintRowBtn(b, nextInfo);
            };
            btn.addEventListener('pointerdown', swallow, true);
            btn.addEventListener('touchstart', swallow, true);
            btn.addEventListener('touchend', onTap, true);
            btn.addEventListener('click', onTap, true);
            if (badge.style) badge.style.display = 'none';
            if (slot.insertBefore) slot.insertBefore(btn, badge);
          }
          paintRowBtn(btn, info);
        }
      }
      var all = root.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) {
        var child = all[j];
        if (child && child.shadowRoot) {
          walkRows(child.shadowRoot, root.host || parentHost, d + 1);
        }
      }
    };

    for (var p = 0; p < pops.length; p++) {
      var pop = pops[p];
      watchShadow(pop, { attributes: true, attributeFilter: ['open'] }, hass);
      watchShadow(pop.shadowRoot, { childList: true, subtree: true }, hass);
      walkRows(pop.shadowRoot, null, 0);
    }
  }

  api._enhancePopupRows = enhancePopupRows;

  function schedulePass(ms) {
    clearTimeout(api._wait);
    api._wait = setTimeout(pass, ms == null ? 80 : ms);
  }

  function observeDom() {
    if (api._mo || typeof MutationObserver !== 'function') return;
    var ha = document.querySelector('home-assistant');
    if (!ha || !ha.shadowRoot) return;
    api._mo = new MutationObserver(function () { schedulePass(140); });
    api._mo.observe(ha.shadowRoot, { childList: true, subtree: true });
  }

  function listen() {
    var h = hass();
    if (!h || !h.connection || typeof h.connection.subscribeEvents !== 'function' || api._sub) return;
    api._sub = true;
    Promise.resolve(h.connection.subscribeEvents(function (ev) {
      var id = ev && ev.data && ev.data.entity_id || '';
      if (id.indexOf('switch.') !== 0 && id.indexOf('light.') !== 0) return;
      schedulePass(60);
      if (id.indexOf('switch.adaptive_lighting') === 0 && window._casoraLF && window._casoraLightPopupRefresh) {
        setTimeout(function () { window._casoraLightPopupRefresh(); }, 80);
      }
    }, 'state_changed')).catch(function () { api._sub = false; });
  }

  function arm() {
    observeDom();
    bindPopupOpenHook();
    listen();
    pass();
  }
  window.addEventListener('location-changed', function () { schedulePass(120); setTimeout(arm, 450); });
  window.addEventListener('popstate', function () { schedulePass(120); });
  window.addEventListener('hass-action', function () {
    [50, 180, 420].forEach(function (ms) { setTimeout(function () { enhancePopupRows(hass()); }, ms); });
  }, true);
  [300, 900, 2200].forEach(function (ms) { setTimeout(arm, ms); });
})();
