'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto').webcrypto;
const source = fs.readFileSync(path.join(__dirname, '../js/study-data.js'), 'utf8');
function device(seed = {}) {
  const data = new Map(Object.entries(seed).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]));
  const context = vm.createContext({ crypto, Event, Date, console, addEventListener() {}, dispatchEvent() {}, localStorage: {
    get length() { return data.size; }, key(index) { return Array.from(data.keys())[index]; },
    getItem(key) { return data.has(key) ? data.get(key) : null; }, setItem(key, value) { data.set(key, value); }
  } });
  context.window = context; vm.runInContext(source, context);
  return { api: context.StudyData, storage: context.localStorage, data, snapshot: () => JSON.parse(JSON.stringify(context.StudyData.snapshot())) };
}
let count = 0;
function test(name, run) { run(); count++; console.log('PASS ' + name); }
function submit(d, input = 'adullts') {
  const key = 'ieltsVocab.wrong'; const value = d.snapshot().sceneWrong; d.api.observe(key, value);
  value.adults.count++; value.adults.lastInput = input; d.api.save(key, value);
}
const seed = { 'ieltsVocab.wrong': { adults: { headword: 'adults', count: 3, reasonTags: ['meaning'], lastInput: 'adult' } } };
test('activation retains original values and saves a recovery point before journaling', () => {
  const d = device(seed); const before = d.snapshot(); d.api.activate(); assert.deepEqual(d.snapshot(), before);
  assert.ok(d.data.has('ieltsStudy.beforeSync'));
});
test('a new answer increments once; replaying the same exported history does not increment again', () => {
  const d = device(seed); d.api.activate(); submit(d); const backup = d.api.exportBackup();
  d.api.merge(backup.events); d.api.merge(backup.events); assert.equal(d.snapshot().sceneWrong.adults.count, 4);
});
test('two devices keep historical counts conservatively and add independent new errors exactly once', () => {
  const a = device(seed), b = device(seed); a.api.activate(); b.api.activate(); submit(a, 'adults-a'); submit(b, 'adults-b');
  a.api.merge(b.api.events()); b.api.merge(a.api.events());
  assert.equal(a.snapshot().sceneWrong.adults.count, 5); assert.deepEqual(a.snapshot(), b.snapshot());
});
test('different devices union different wrong words instead of replacing entire maps', () => {
  const a = device(seed), b = device({ 'ieltsVocab.wrong': { gender: { headword: 'gender', count: 2 } } });
  a.api.merge(b.api.exportBackup().events); assert.deepEqual(Object.keys(a.snapshot().sceneWrong).sort(), ['adults', 'gender']);
});
test('an untouched stale Jijing settings page cannot erase newer wrong answers', () => {
  const d = device(); const key = 'ieltsJijing.v1'; d.api.observe(key, { settings: {}, records: {} });
  d.data.set(key, JSON.stringify({ settings: {}, records: { item: { attempts: 1, errors: 1, wrong: true } } }));
  const result = d.api.save(key, { settings: { accent: 'us' }, records: {} });
  assert.ok(result.records.item); assert.equal(result.settings.accent, 'us');
});
test('mastered status survives adding another device historical seed', () => {
  const a = device(seed), b = device(seed); a.api.activate(); a.api.observe('ieltsVocab.mastered', {});
  a.api.save('ieltsVocab.mastered', { adults: 1 }); a.api.merge(b.api.exportBackup().events);
  assert.equal(a.snapshot().sceneMastered.adults, 1);
});
test('reason tags union across initial devices and later changes remain intentional', () => {
  const a = device(seed), b = device({ 'ieltsVocab.wrong': { adults: { count: 2, reasonTags: ['listening'] } } });
  a.api.merge(b.api.exportBackup().events); let record = a.snapshot().sceneWrong;
  assert.deepEqual(record.adults.reasonTags.sort(), ['listening', 'meaning']);
  a.api.observe('ieltsVocab.wrong', record); record.adults.reasonTags = ['listening']; a.api.save('ieltsVocab.wrong', record);
  assert.deepEqual(a.snapshot().sceneWrong.adults.reasonTags, ['listening']);
});
test('cloud merge never imports another device accent or current day', () => {
  const a = device({ 'ieltsJijing.v1': { settings: { day: 30, accent: 'us' }, records: {} } });
  const b = device({ 'ieltsJijing.v1': { settings: { day: 99, accent: 'uk' }, records: { sample: { errors: 1 } } } });
  a.api.merge(b.api.exportBackup().events);
  assert.deepEqual(JSON.parse(a.data.get('ieltsJijing.v1')).settings, { day: 30, accent: 'us' });
});
test('export contains no login tokens or project credentials', () => {
  const d = device({ ...seed, 'ieltsSync.auth': { access_token: 'NEVER-EXPORT' }, 'ieltsSync.config': { key: 'NEVER-EXPORT-KEY' } });
  assert.doesNotMatch(JSON.stringify(d.api.exportBackup()), /NEVER-EXPORT/);
});
test('malformed original data is preserved and activation stops', () => {
  const d = device({ 'ieltsVocab.wrong': '{broken' });
  assert.throws(() => d.api.activate()); assert.equal(d.data.get('ieltsVocab.wrong'), '{broken');
  assert.equal(d.data.has('ieltsStudy.enabled'), false);
});
test('malformed imported counters are rejected before mutating local storage', () => {
  const d = device(seed), other = device(seed); const events = JSON.parse(JSON.stringify(other.api.exportBackup().events));
  events[0].changes[0].value.count = -9; const before = Array.from(d.data.entries());
  assert.throws(() => d.api.merge(events)); assert.deepEqual(Array.from(d.data.entries()), before);
});
test('a reused event ID with different content cannot overwrite existing history', () => {
  const a = device(seed); a.api.activate(); const event = JSON.parse(JSON.stringify(a.api.events()[0]));
  event.changes[0].value.count = 999; const before = Array.from(a.data.entries());
  assert.throws(() => a.api.merge([event])); assert.deepEqual(Array.from(a.data.entries()), before);
});
test('duplicate IDs with conflicting payloads in one import are rejected before activation', () => {
  const a = device(seed), b = device(seed); const first = JSON.parse(JSON.stringify(b.api.exportBackup().events[0]));
  const second = JSON.parse(JSON.stringify(first)); second.at++;
  assert.throws(() => a.api.merge([first, second])); assert.equal(a.data.has('ieltsStudy.enabled'), false);
});
test('a durable event is not counted again if writing the legacy display cache fails', () => {
  const d = device(seed); d.api.activate(); const key = 'ieltsVocab.wrong'; const value = d.snapshot().sceneWrong; d.api.observe(key, value);
  const original = d.storage.setItem; d.storage.setItem = (name, text) => { if (name === key) throw new Error('QuotaExceededError'); original(name, text); };
  value.adults.count++; assert.throws(() => d.api.save(key, value), /QuotaExceededError/);
  d.storage.setItem = original; value.adults.count++; d.api.save(key, value);
  assert.equal(d.snapshot().sceneWrong.adults.count, 5);
});
console.log(count + '/' + count + ' study data checks passed');
