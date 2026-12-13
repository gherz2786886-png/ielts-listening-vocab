/* Local-first, append-only study changes. Settings and credentials never leave this device. */
(function (global) {
  'use strict';
  var KEYS = { sceneWrong: 'ieltsVocab.wrong', sceneMastered: 'ieltsVocab.mastered',
    sceneLearned: 'ieltsVocab.learned', jijing: 'ieltsJijing.v1' };
  var PREFIX = 'ieltsStudy.event.', ENABLED = 'ieltsStudy.enabled', BACKUP = 'ieltsStudy.beforeSync';
  var observed = {}, clock = 0, listeners = [], applying = false, storageTimer = null, pendingProjection = false;
  function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
  function own(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
  function put(value, key, item) { Object.defineProperty(value, key, { value: item, enumerable: true, writable: true, configurable: true }); }
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function equal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function uuid() {
    var bytes = new Uint8Array(16); global.crypto.getRandomValues(bytes); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(bytes).map(function (v, i) { return ([4, 6, 8, 10].indexOf(i) >= 0 ? '-' : '') + v.toString(16).padStart(2, '0'); }).join('');
  }
  function read(key, fallback) {
    var raw = localStorage.getItem(key); return raw === null ? copy(fallback) : JSON.parse(raw);
  }
  function snapshot() {
    var data = {}, jijing = read(KEYS.jijing, { settings: {}, records: {} });
    if (!object(jijing) || !object(jijing.records) || !object(jijing.settings)) throw new Error('Invalid Jijing records; original data preserved');
    Object.keys(KEYS).forEach(function (path) {
      var value = path === 'jijing' ? jijing.records : read(KEYS[path], {});
      if (!object(value)) throw new Error('Invalid study records; original data preserved');
      Object.keys(value).forEach(function (id) {
        if ((path === 'sceneWrong' || path === 'jijing') && !object(value[id])) throw new Error('Invalid study entry; original data preserved');
      });
      data[path] = value;
    });
    return data;
  }
  function newEvent(kind, changes) { clock = Math.max(Date.now(), clock + 1); return { id: uuid(), at: clock, kind: kind, changes: changes }; }
  function validate(event) {
    if (!object(event) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.id || '') ||
        !Number.isSafeInteger(event.at) || event.at < 0 || ['seed', 'change'].indexOf(event.kind) < 0 ||
        !Array.isArray(event.changes) || !event.changes.length || event.changes.length > 200 || JSON.stringify(event).length > 131072) throw new Error('Invalid study event');
    event.changes.forEach(function (change) {
      if (!object(change) || !own(KEYS, change.path) || typeof change.key !== 'string' || !change.key.length || change.key.length > 160 ||
          /[\u0000-\u001f]/.test(change.key)) throw new Error('Invalid study change');
      if (event.kind === 'seed') {
        if (change.path === 'sceneWrong' || change.path === 'jijing') {
          if (!object(change.value)) throw new Error('Invalid seed record');
          ['count', 'attempts', 'errors'].forEach(function (field) {
            if (own(change.value, field) && (!Number.isSafeInteger(change.value[field]) || change.value[field] < 0)) throw new Error('Invalid study count');
          });
          if (change.value.reasonTags && (!Array.isArray(change.value.reasonTags) || change.value.reasonTags.some(function (tag) {
            return ['meaning', 'spelling', 'listening'].indexOf(tag) < 0;
          }))) throw new Error('Invalid reason tags');
        } else if (change.value !== 1 && change.value !== true) throw new Error('Invalid study flag');
      } else {
        if (!object(change.fields) || !object(change.increments) || !Array.isArray(change.unset) || !object(change.tags)) throw new Error('Invalid study patch');
        if (Object.keys(change.fields).concat(change.unset).some(function (field) {
          return typeof field !== 'string' || ['__proto__', 'prototype', 'constructor', 'count', 'attempts', 'errors', 'reasonTags'].indexOf(field) >= 0;
        })) throw new Error('Invalid study field');
        Object.keys(change.increments).forEach(function (field) {
          if (['count', 'attempts', 'errors'].indexOf(field) < 0 || !Number.isSafeInteger(change.increments[field]) || change.increments[field] < 0) throw new Error('Invalid study increment');
        });
        Object.keys(change.tags).forEach(function (tag) {
          if (['meaning', 'spelling', 'listening'].indexOf(tag) < 0 || typeof change.tags[tag] !== 'boolean') throw new Error('Invalid reason tag change');
        });
      }
    });
    return event;
  }
  function events() {
    var result = [];
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key.indexOf(PREFIX) === 0) { var event = validate(JSON.parse(localStorage.getItem(key))); result.push(event); clock = Math.max(clock, event.at); }
    }
    return result;
  }
  function reduce(list) {
    var data = { sceneWrong: {}, sceneMastered: {}, sceneLearned: {}, jijing: {} }, activeScene = {}, activeJijing = {};
    var ordered = list.slice().sort(function (a, b) { return a.at - b.at || a.id.localeCompare(b.id); });
    ordered.filter(function (event) { return event.kind === 'seed'; }).forEach(function (event) {
      event.changes.forEach(function (change) {
        var map = data[change.path], old = own(map, change.key) ? map[change.key] : null, value = change.value;
        if (change.path === 'sceneMastered' || change.path === 'sceneLearned') { put(map, change.key, 1); return; }
        var merged = object(old) ? copy(old) : {};
        Object.keys(value).forEach(function (field) {
          if (['count', 'attempts', 'errors'].indexOf(field) >= 0) put(merged, field, Math.max(merged[field] || 0, value[field]));
          else if (field === 'reasonTags') put(merged, field, Array.from(new Set((merged[field] || []).concat(value[field]))));
          else put(merged, field, copy(value[field]));
        });
        put(map, change.key, merged);
        if (change.path === 'sceneWrong' && !change.mastered) put(activeScene, change.key, true);
        if (change.path === 'jijing' && value.wrong && !value.mastered) put(activeJijing, change.key, true);
      });
    });
    Object.keys(activeScene).forEach(function (key) { delete data.sceneMastered[key]; });
    Object.keys(activeJijing).forEach(function (key) { data.jijing[key].wrong = true; data.jijing[key].mastered = false; });
    ordered.filter(function (event) { return event.kind === 'change'; }).forEach(function (event) {
      event.changes.forEach(function (change) {
        var map = data[change.path];
        if (change.deleted) { delete map[change.key]; return; }
        if (change.path === 'sceneMastered' || change.path === 'sceneLearned') { put(map, change.key, 1); return; }
        var value = own(map, change.key) ? map[change.key] : {};
        change.unset.forEach(function (field) { delete value[field]; });
        Object.keys(change.fields).forEach(function (field) { put(value, field, copy(change.fields[field])); });
        Object.keys(change.increments).forEach(function (field) { put(value, field, (value[field] || 0) + change.increments[field]); });
        var tags = Array.isArray(value.reasonTags) ? value.reasonTags.slice() : [];
        Object.keys(change.tags).forEach(function (tag) { tags = tags.filter(function (t) { return t !== tag; }); if (change.tags[tag]) tags.push(tag); });
        if (Object.keys(change.tags).length) value.reasonTags = ['meaning', 'spelling', 'listening'].filter(function (tag) { return tags.indexOf(tag) >= 0; });
        if (change.path === 'jijing' && (change.increments.errors || change.fields.manual)) { value.wrong = true; value.mastered = false; }
        put(map, change.key, value);
      });
    });
    return data;
  }
  function notify() { listeners.forEach(function (callback) { callback(); }); }
  function materialize(announce) {
    if (localStorage.getItem(ENABLED) !== '1') return;
    var data = reduce(events()), jijing = read(KEYS.jijing, { settings: {}, records: {} });
    applying = true;
    try {
      Object.keys(KEYS).forEach(function (path) {
        var value = path === 'jijing' ? { settings: jijing.settings || {}, records: data.jijing } : data[path];
        // Avoid redundant storage notifications between tabs.
        if (!equal(read(KEYS[path], path === 'jijing' ? { settings: {}, records: {} } : {}), value)) localStorage.setItem(KEYS[path], JSON.stringify(value));
      });
    } finally { applying = false; }
    if (announce) notify();
    return data;
  }
  function activate() {
    if (localStorage.getItem(ENABLED) === '1') return;
    var data = snapshot(), backup = {};
    Object.keys(KEYS).forEach(function (path) { backup[KEYS[path]] = localStorage.getItem(KEYS[path]); });
    // Saving the recovery point must succeed before adding any synchronization metadata.
    if (!localStorage.getItem(BACKUP)) localStorage.setItem(BACKUP, JSON.stringify({ at: Date.now(), raw: backup }));
    var changes = [];
    Object.keys(KEYS).forEach(function (path) { Object.keys(data[path]).forEach(function (key) {
      var change = { path: path, key: key, value: data[path][key] };
      if (path === 'sceneWrong') change.mastered = !!data.sceneMastered[key];
      changes.push(change);
    }); });
    for (var i = 0; i < changes.length; i += 30) { var event = newEvent('seed', changes.slice(i, i + 30)); validate(event); localStorage.setItem(PREFIX + event.id, JSON.stringify(event)); }
    localStorage.setItem(ENABLED, '1');
  }
  function patches(path, before, after) {
    var result = [];
    Array.from(new Set(Object.keys(before).concat(Object.keys(after)))).forEach(function (key) {
      var old = own(before, key) ? before[key] : undefined, value = own(after, key) ? after[key] : undefined;
      if (equal(old, value)) return;
      var patch = { path: path, key: key, fields: {}, increments: {}, unset: [], tags: {} };
      if (value === undefined) patch.deleted = true;
      else if (path === 'sceneWrong' || path === 'jijing') {
        if (!object(value)) throw new Error('Invalid study record');
        old = object(old) ? old : {};
        Object.keys(old).forEach(function (field) { if (!own(value, field)) patch.unset.push(field); });
        Object.keys(value).forEach(function (field) {
          if (equal(old[field], value[field])) return;
          if (['count', 'attempts', 'errors'].indexOf(field) >= 0) {
            var delta = value[field] - (old[field] || 0);
            if (!Number.isSafeInteger(delta) || delta < 0) throw new Error('Study counts cannot be overwritten with older counts');
            patch.increments[field] = delta;
          } else if (field === 'reasonTags') {
            ['meaning', 'spelling', 'listening'].forEach(function (tag) {
              if (((old.reasonTags || []).indexOf(tag) >= 0) !== ((value.reasonTags || []).indexOf(tag) >= 0)) patch.tags[tag] = (value.reasonTags || []).indexOf(tag) >= 0;
            });
          } else put(patch.fields, field, copy(value[field]));
        });
      }
      result.push(patch);
    });
    return result;
  }
  function observe(key, value) { observed[key] = copy(value); return value; }
  function save(key, value) {
    var path = Object.keys(KEYS).filter(function (name) { return KEYS[name] === key; })[0];
    if (!path) { localStorage.setItem(key, JSON.stringify(value)); return copy(value); }
    var before = observed[key] || (path === 'jijing' ? { settings: {}, records: {} } : {});
    var changes = patches(path, path === 'jijing' ? before.records : before, path === 'jijing' ? value.records : value);
    if (localStorage.getItem(ENABLED) === '1') {
      if (changes.length) {
        var event = validate(newEvent('change', changes)); localStorage.setItem(PREFIX + event.id, JSON.stringify(event));
        // The event is now durable even if updating the legacy display cache fails.
        observe(key, value);
      }
      // Local settings are deliberately separate from cloud study records.
      if (path === 'jijing') {
        var current = read(key, { settings: {}, records: {} }); current.settings = value.settings; localStorage.setItem(key, JSON.stringify(current));
      }
      materialize(false);
    } else {
      // Before cloud setup, merge only the entries changed by this page, never an entire stale map.
      var latest = read(key, path === 'jijing' ? { settings: {}, records: {} } : {});
      var map = path === 'jijing' ? latest.records : latest;
      changes.forEach(function (change) {
        if (change.deleted) delete map[change.key];
        else put(map, change.key, copy((path === 'jijing' ? value.records : value)[change.key]));
      });
      if (path === 'jijing') latest.settings = value.settings;
      localStorage.setItem(key, JSON.stringify(latest));
    }
    var merged = read(key, {}); observe(key, merged);
    if (changes.length) global.dispatchEvent(new Event('study-local-change'));
    return merged;
  }
  function merge(list) {
    if (!Array.isArray(list) || list.length > 50000) throw new Error('Invalid study backup');
    var incoming = {};
    list.forEach(function (event) {
      validate(event);
      var old = own(incoming, event.id) ? incoming[event.id] : localStorage.getItem(PREFIX + event.id);
      if (old && !equal(typeof old === 'string' ? JSON.parse(old) : old, event)) throw new Error('Conflicting study event IDs; no history was overwritten');
      incoming[event.id] = event;
    });
    activate();
    list.forEach(function (event) {
      var stored = localStorage.getItem(PREFIX + event.id);
      if (stored && !equal(JSON.parse(stored), event)) throw new Error('Conflicting study event IDs; no history was overwritten');
      if (!stored) localStorage.setItem(PREFIX + event.id, JSON.stringify(event));
      clock = Math.max(clock, event.at);
    });
    materialize(true);
  }
  global.addEventListener('storage', function (event) {
    if (applying) return;
    var projection = event.key && event.key.indexOf(PREFIX) === 0;
    if (projection || Object.keys(KEYS).some(function (path) { return KEYS[path] === event.key; })) {
      pendingProjection = pendingProjection || projection;
      clearTimeout(storageTimer);
      storageTimer = setTimeout(function () {
        var project = pendingProjection; pendingProjection = false;
        try { if (project) materialize(true); else notify(); }
        catch (error) { global.dispatchEvent(new Event('study-data-error')); }
      }, 30);
    }
  });
  global.StudyData = { observe: observe, save: save, activate: activate, events: events, merge: merge,
    reduce: reduce, validate: validate, snapshot: snapshot, subscribe: function (fn) { listeners.push(fn); },
    exportBackup: function () { activate(); return { format: 'ielts-study-backup', version: 1, exportedAt: new Date().toISOString(), events: events() }; } };
})(typeof window !== 'undefined' ? window : globalThis);
