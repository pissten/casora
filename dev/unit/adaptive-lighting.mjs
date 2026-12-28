// Adaptive Lighting on a tile: which lamps (via attributes or WS map), and whether play or pause is showing.
//   node dev/unit/adaptive-lighting.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const win = {};
const box = { window: win, console };
vm.createContext(box);
vm.runInContext(read('../../custom_components/casora/scripts/local/49-adaptive-lighting.js'), box);
const A = win._casoraAdaptive;
assert.ok(A, 'module loads');
assert.equal(A._booted, undefined, 'does not mount without a document');

const states = {
  'switch.al_stue': {
    state: 'off',
    attributes: {
      configuration: { lights: ['light.stue', 'light.kjokken'] },
      manual_control: ['light.stue'],
    },
  },
  // Real HA default: include_config_in_attributes is False -> configuration is {}
  'switch.al_bad': {
    state: 'on',
    attributes: {
      configuration: {},
      manual_control: [],
    },
  },
  'switch.other': { state: 'on', attributes: { friendly_name: 'Other' } },
  'light.stue': { state: 'on', attributes: { entity_id: ['light.lampe_a', 'light.lampe_b'] } },
  'light.bad_gruppe': { state: 'off', attributes: { entity_id: ['light.downlights_bad'] } },
};
const entities = {
  'switch.al_stue': { platform: 'adaptive_lighting' },
  'switch.al_bad': { platform: 'adaptive_lighting' },
};
const wsMap = { 'switch.al_bad': ['light.downlights_bad'] };

const list = A.switches(states, entities, wsMap);
assert.equal(list.length, 2, 'both attribute-configured and WS-mapped switches count');
const map = A.index(list);
assert.equal(map['light.stue'][0].paused, true);
assert.equal(map['light.kjokken'][0].paused, false);
assert.equal(map['light.downlights_bad'][0].paused, false);
assert.equal(map['light.lampe_a'], undefined);

const one = A.plan(['light.kjokken'], map);
assert.equal(one.paused, false, 'a running lamp shows pause');
assert.equal(one.switches.length, 1);
assert.equal(one.switches[0].id, 'switch.al_stue');
assert.equal(one.switches[0].lights.join(','), 'light.kjokken');
assert.equal(A.plan(['light.stue'], map).paused, true, 'a lamp in manual_control shows play');
assert.equal(A.plan(['light.ingen'], map), null);
assert.equal(A.plan(['light.stue', 'light.kjokken'], map).paused, false, 'play only when every lamp is paused');

const ids = A.collect(states['light.stue'] && Object.assign({ entity_id: 'light.stue' }, states['light.stue']), states, {
  lights: ['light.kjokken'],
  toggle_entity: 'light.stue',
}, function () { return ['light.lampe_a']; });
assert.equal(ids.join(','), 'light.lampe_a,light.stue,light.lampe_b,light.kjokken');
assert.equal(A.plan(ids, map).paused, false, 'a room tile follows every lamp it stands for');

const badIds = A.collect(Object.assign({ entity_id: 'light.bad_gruppe' }, states['light.bad_gruppe']), states, {}, null);
assert.equal(A.plan(badIds, map).switches[0].id, 'switch.al_bad', 'group tile matches WS-mapped Adaptive Lighting switch');

assert.ok(read('../../custom_components/casora/scripts/casora-local.js').includes("'49-adaptive-lighting'"), 'module in MODULES');
assert.ok(!read('../../custom_components/casora/scripts/local/49-adaptive-lighting.js').includes('setInterval'), 'no dashboard scan on a timer');

// Simulate real HA DOM: home-assistant.shadowRoot -> casora-popup[open].shadowRoot
// -> hui-entities-card.shadowRoot -> hui-toggle-entity-row.shadowRoot -> hui-generic-entity-row.shadowRoot -> state-badge
// (with document.querySelector('casora-popup') === null!)
{
  const calls = [];
  const makeEl = (tag, attrs = {}) => {
    const listeners = {};
    const el = {
      tagName: tag.toUpperCase(),
      localName: tag.toLowerCase(),
      className: '',
      style: {},
      children: [],
      attributes: { ...attrs },
      parentElement: null,
      shadowRoot: null,
      _inner: '',
      classList: {
        contains: (c) => el.className.split(/\s+/).includes(c),
      },
      hasAttribute: (k) => Object.prototype.hasOwnProperty.call(el.attributes, k),
      setAttribute: (k, v) => { el.attributes[k] = String(v); },
      getAttribute: (k) => el.attributes[k],
      appendChild: (ch) => { ch.parentElement = el; el.children.push(ch); return ch; },
      insertBefore: (ch, ref) => {
        ch.parentElement = el;
        const idx = el.children.indexOf(ref);
        if (idx >= 0) el.children.splice(idx, 0, ch);
        else el.children.push(ch);
        return ch;
      },
      addEventListener: (ev, fn) => { (listeners[ev] || (listeners[ev] = [])).push(fn); },
      dispatch: (ev, extra = {}) => {
        const event = { currentTarget: el, stopPropagation() {}, stopImmediatePropagation() {}, preventDefault() {}, ...extra };
        (listeners[ev] || []).forEach((fn) => fn(event));
      },
      set innerHTML(v) {
        el._inner = v;
        if (v.includes('ha-icon')) {
          el._icon = makeEl('ha-icon', { icon: 'mdi:pause' });
        }
      },
      querySelector: (sel) => {
        if (sel === 'state-badge') return el.children.find((c) => c.localName === 'state-badge') || null;
        if (sel === 'ha-icon') return el._icon || null;
        if (sel === 'style.cs-al-row-css') return el.children.find((c) => c.localName === 'style' && c.className === 'cs-al-row-css') || null;
        if (sel === ':scope > .cs-al-row-btn') return el.children.find((c) => c.classList.contains('cs-al-row-btn')) || null;
        return null;
      },
      querySelectorAll: () => el.children,
    };
    return el;
  };
  const makeRoot = (host, kids = []) => {
    const r = makeEl('#shadow');
    r.host = host;
    host.shadowRoot = r;
    kids.forEach((k) => r.appendChild(k));
    return r;
  };

  const badge = makeEl('state-badge');
  badge.stateObj = { entity_id: 'switch.al_stue' };
  const genRow = makeEl('hui-generic-entity-row');
  const genRoot = makeRoot(genRow, [badge]);
  const togRow = makeEl('hui-toggle-entity-row');
  togRow._config = { entity: 'switch.al_stue' };
  makeRoot(togRow, [genRow]);
  const entCard = makeEl('hui-entities-card');
  makeRoot(entCard, [togRow]);
  const pop = makeEl('casora-popup', { open: '' });
  makeRoot(pop, [entCard]);
  const ha = makeEl('home-assistant');
  ha.hass = {
    states,
    entities,
    callService: (d, s, data) => calls.push({ d, s, data }),
  };
  makeRoot(ha, [pop]);

  const win2 = {
    document: {
      nodeType: 9,
      querySelector: (sel) => (sel === 'home-assistant' ? ha : null), // casora-popup NOT in document!
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag),
      addEventListener: () => {},
    },
    addEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    console,
  };
  const box2 = { window: win2, document: win2.document, setTimeout: win2.setTimeout, clearTimeout: win2.clearTimeout, console };
  vm.createContext(box2);
  vm.runInContext(read('../../custom_components/casora/scripts/local/49-adaptive-lighting.js'), box2);
  win2._casoraAdaptive._wsMap = wsMap;
  win2._casoraAdaptive._enhancePopupRows(ha.hass);

  assert.equal(badge.style.display, 'none', 'state-badge hidden when replaced by AL pill');
  const btn = genRoot.children.find((c) => c.className === 'cs-al-row-btn');
  assert.ok(btn, 'AL play/pause pill injected inside home-assistant.shadowRoot casora-popup');
  assert.equal(btn.getAttribute('data-active'), '0', 'off switch starts paused (data-active=0)');

  btn.dispatch('click');
  assert.equal(calls.length, 2, 'resuming off switch calls turn_on + set_manual_control');
  assert.equal(calls[0].d, 'switch');
  assert.equal(calls[0].s, 'turn_on');
  assert.equal(calls[1].d, 'adaptive_lighting');
  assert.equal(calls[1].s, 'set_manual_control');
  assert.equal(calls[1].data.manual_control, false);
  assert.equal(btn.getAttribute('data-active'), '1', 'optimistically flipped to active');
}
