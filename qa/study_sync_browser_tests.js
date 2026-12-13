'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2] || 'playwright');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[3] || path.join(__dirname, 'sync-results'));
fs.mkdirSync(output, { recursive: true });
const results = [], errors = [];
const server = http.createServer((request, response) => {
  const relative = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const file = path.resolve(root, '.' + (relative === '/' ? '/index.html' : relative));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'Content-Type': ({ '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' })[path.extname(file)] || 'text/html; charset=utf-8' });
  fs.createReadStream(file).pipe(response);
});
let base, browser;
async function device(seed = {}, width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 950 }, acceptDownloads: true });
  await context.addInitScript(seed => {
    Object.entries(seed).forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value)));
    window.Audio = class extends EventTarget {
      constructor(src) { super(); this.src = src; }
      play() { queueMicrotask(() => { this.dispatchEvent(new Event('playing')); this.dispatchEvent(new Event('ended')); }); return Promise.resolve(); }
      load() {} pause() {} removeAttribute() {}
    };
  }, seed);
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(base); return { context, page };
}
async function test(name, run) {
  try { await run(); results.push({ name, passed: true }); console.log('PASS ' + name); }
  catch (error) { results.push({ name, passed: false, error: error.stack }); console.error('FAIL ' + name + ': ' + error.message); }
}
async function openSync(page) { if (!await page.locator('#studySyncDialog').evaluate(dialog => dialog.open)) await page.locator('#studySyncOpen').click(); }
async function closeSync(page) { if (await page.locator('#studySyncDialog').evaluate(dialog => dialog.open)) await page.locator('#syncClose').click(); }
async function manualSync(page) {
  await openSync(page); await page.locator('#syncNow').click();
  await page.waitForFunction(() => /合并完成|失败|暂停|无法|异常/.test(document.querySelector('#syncMessage').textContent));
  await page.waitForFunction(() => !document.querySelector('#syncNow').disabled);
}
function mockCloud() {
  const users = new Map(), counts = { otp: 0, rpc: 0, refresh: 0 };
  const userId = email => email.startsWith('other') ? '22222222-2222-4222-8222-222222222222' : '11111111-1111-4111-8111-111111111111';
  async function attach(context, state) {
    await context.route('https://test-project.supabase.co/**', async route => {
      const req = route.request(); if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
      const url = new URL(req.url()), body = req.postDataJSON() || {}; let response;
      if (url.pathname.endsWith('/otp')) { counts.otp++; response = {}; }
      else if (url.pathname.endsWith('/verify') || url.pathname.endsWith('/token')) {
        if (url.pathname.endsWith('/token')) counts.refresh++;
        const email = body.email || 'alice@example.test', id = userId(email);
        response = { access_token: 'token-' + id, refresh_token: 'refresh-' + id, expires_in: 3600, user: { id, email } };
      } else if (url.pathname.includes('/logout')) response = {};
      else if (url.pathname.endsWith('/sync_study_events')) {
        counts.rpc++; state.rpc = (state.rpc || 0) + 1; if (state.offline) return route.abort('internetdisconnected');
        const id = (req.headers().authorization || '').replace('Bearer token-', '');
        if (!users.has(id)) users.set(id, []); const history = users.get(id);
        for (const event of body.p_events) if (!history.some(row => row.event_id === event.id)) history.push({ event_id: event.id, revision: history.length + 1, payload: event });
        const page = history.filter(row => row.revision > body.p_since).slice(0, 1000);
        response = { events: page, cursor: page.length ? page.at(-1).revision : body.p_since, head: history.length, has_more: false };
      } else return route.fulfill({ status: 404, body: '{}' });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(response) });
    });
  }
  return { attach, users, counts };
}
async function login(page, email = 'alice@example.test') {
  await openSync(page); if (!await page.locator('.sync-config').evaluate(element => element.open)) await page.locator('.sync-config summary').click();
  await page.locator('#syncUrl').fill('https://test-project.supabase.co');
  await page.locator('#syncKey').fill('sb_publishable_example123456789'); await page.locator('#syncSaveConfig').click();
  await page.locator('#syncEmail').fill(email); await page.locator('#syncSendCode').click();
  await page.locator('#syncCode').fill('123456'); await page.locator('#syncLogin').click();
  await page.waitForFunction(() => document.querySelector('#syncMessage').textContent.includes('合并完成'));
}
async function wrongAdult(page) {
  await closeSync(page); await page.goto(base + '#/wrong');
  await page.locator('[data-single-quiz="adults"]').click(); await page.locator('#quizInput').fill('adullts'); await page.keyboard.press('Enter');
}
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await test('scene Enter reports empty input, submits once, advances on a new press and preserves other controls', async () => {
      const d = await device(); const p = d.page; await p.goto(base + '#/dictation'); await p.locator('[data-dstart]').click();
      await p.locator('#quizInput').fill('   '); await p.keyboard.press('Enter'); assert.equal(await p.locator('#quizAnswerError').isVisible(), true);
      assert.match(await p.locator('.quiz-progress').innerText(), /第 1 /); assert.equal(await p.locator('.result-box').count(), 0);
      await p.screenshot({ path: path.join(output, 'empty-answer-scene.png') });
      await p.locator('#quizInput').fill('adults'); assert.equal(await p.locator('#quizAnswerError').isVisible(), false);
      await p.locator('#quizInput').dispatchEvent('keydown', { key: 'Enter', isComposing: true }); assert.equal(await p.locator('.result-box').count(), 0);
      await p.keyboard.press('Enter'); assert.equal(await p.locator('.result-box.ok').count(), 1);
      await p.locator('[data-dnext]').dispatchEvent('keydown', { key: 'Enter', repeat: true }); assert.match(await p.locator('.quiz-progress').innerText(), /第 1 /);
      await p.keyboard.press('Enter'); assert.match(await p.locator('.quiz-progress').innerText(), /第 2 /);
      await p.locator('[data-dreplay]').focus(); await p.keyboard.press('Enter'); assert.match(await p.locator('.quiz-progress').innerText(), /第 2 /);
      await d.context.close();
    });
    await test('Jijing Enter supports empty warning, IME safety, one submission and final-score advance', async () => {
      const d = await device(); const p = d.page; await p.goto(base + '#/jijing/learn'); await p.locator('[data-jsingle="j2019-d05-003"]').click();
      await p.locator('[data-jsubmit]').click(); assert.equal(await p.locator('#jAnswerError').isVisible(), true);
      await p.locator('#jAnswer').fill('back door'); await p.locator('#jAnswer').dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
      assert.equal(await p.locator('.result-box').count(), 0); await p.keyboard.press('Enter'); assert.equal(await p.locator('.result-box.ok').count(), 1);
      await p.locator('[data-jnext]').dispatchEvent('keydown', { key: 'Enter', repeat: true }); assert.equal(await p.locator('.j-score').count(), 0);
      await p.keyboard.press('Enter'); assert.equal(await p.locator('.j-score').innerText(), '100%');
      const record = await p.evaluate(() => JSON.parse(localStorage.getItem('ieltsJijing.v1')).records['j2019-d05-003']); assert.equal(record.attempts, 1);
      await d.context.close();
    });
    await test('unconfigured cloud makes no remote requests and backup import unions without duplication', async () => {
      const d = await device({ 'ieltsVocab.wrong': { adults: { headword: 'adults', count: 2, reasonTags: ['meaning'] } } }); let requests = 0;
      d.page.on('request', req => { if (req.url().includes('supabase.co')) requests++; });
      const other = await device({ 'ieltsVocab.wrong': { gender: { headword: 'gender', count: 4, reasonTags: ['listening'] } } });
      const backup = await other.page.evaluate(() => StudyData.exportBackup()); await openSync(d.page);
      const download = d.page.waitForEvent('download'); await d.page.locator('#syncExport').click(); const file = await download; await file.saveAs(path.join(output, 'exported-backup.json'));
      assert.doesNotMatch(fs.readFileSync(path.join(output, 'exported-backup.json'), 'utf8'), /access_token|refresh_token/);
      for (let i = 0; i < 2; i++) {
        await d.page.locator('#syncImportFile').setInputFiles({ name: 'other-device.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
        await d.page.locator('#syncConfirmImport').click();
      }
      const records = await d.page.evaluate(() => JSON.parse(localStorage.getItem('ieltsVocab.wrong')));
      assert.deepEqual(Object.keys(records).sort(), ['adults', 'gender']); assert.equal(records.gender.count, 4); assert.equal(requests, 0);
      await d.context.close(); await other.context.close();
    });
    await test('merging while answering preserves the unfinished input and dialog Enter does not submit underneath', async () => {
      const d = await device(), other = await device({ 'ieltsVocab.wrong': { gender: { headword: 'gender', count: 1 } } });
      await d.page.goto(base + '#/dictation'); await d.page.locator('[data-dstart]').click(); await d.page.locator('#quizInput').fill('unfinished draft');
      const backup = await other.page.evaluate(() => StudyData.exportBackup()); await openSync(d.page);
      await d.page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      assert.equal(await d.page.locator('.result-box').count(), 0);
      await d.page.evaluate(events => StudyData.merge(events), backup.events); await closeSync(d.page);
      assert.equal(await d.page.locator('#quizInput').inputValue(), 'unfinished draft');
      await d.context.close(); await other.context.close();
    });
    await test('new code prevents stale-tab setting changes from deleting another tab wrong words', async () => {
      const d = await device(); const b = await d.context.newPage(); await d.page.goto(base + '#/jijing/learn'); await b.goto(base + '#/jijing/learn');
      await d.page.locator('[data-jmark="j2019-d05-003"]').click(); await b.locator('#jAccent').selectOption('us');
      const records = await b.evaluate(() => JSON.parse(localStorage.getItem('ieltsJijing.v1')).records); assert.ok(records['j2019-d05-003']);
      await d.context.close();
    });
    await test('two isolated devices merge via authenticated transport, retain offline errors, and separate accounts', async () => {
      const cloud = mockCloud(), aState = {}, bState = {};
      const a = await device({ 'ieltsVocab.wrong': { adults: { headword: 'adults', count: 3, reasonTags: ['spelling'] } } });
      const b = await device({ 'ieltsVocab.wrong': { gender: { headword: 'gender', count: 2, reasonTags: ['meaning'] } } });
      await cloud.attach(a.context, aState); await cloud.attach(b.context, bState); await login(a.page); await login(b.page); await manualSync(a.page);
      assert.deepEqual(await a.page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('ieltsVocab.wrong'))).sort()), ['adults', 'gender']);
      await wrongAdult(a.page); await manualSync(a.page);
      bState.offline = true; await wrongAdult(b.page); await manualSync(b.page);
      assert.match(await b.page.locator('#studySyncStatus').innerText(), /暂停/); const calls = bState.rpc;
      await b.page.waitForTimeout(1600); assert.equal(bState.rpc, calls, 'The failed device does not retry; another healthy device may still sync');
      bState.offline = false; await manualSync(b.page); await manualSync(a.page);
      for (const p of [a.page, b.page]) assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('ieltsVocab.wrong')).adults.count), 5);
      await a.page.evaluate(() => { const auth = JSON.parse(localStorage.getItem('ieltsSync.auth')); auth.expires_at = 0; localStorage.setItem('ieltsSync.auth', JSON.stringify(auth)); });
      await manualSync(a.page); assert.ok(cloud.counts.refresh > 0);
      const c = await device(); await cloud.attach(c.context, {}); await login(c.page, 'other@example.test');
      assert.deepEqual(await c.page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('ieltsVocab.wrong') || '{}'))), []);
      await a.page.screenshot({ path: path.join(output, 'cloud-sync-simulated.png') });
      await a.context.close(); await b.context.close(); await c.context.close();
    });
    await test('service-role credentials and an account switch cannot upload the existing user history', async () => {
      const cloud = mockCloud(), d = await device(); await cloud.attach(d.context, {}); await openSync(d.page); await d.page.locator('.sync-config summary').click();
      await d.page.locator('#syncUrl').fill('https://test-project.supabase.co');
      await d.page.locator('#syncKey').fill('fake.' + Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url') + '.fake');
      await d.page.locator('#syncSaveConfig').click(); assert.match(await d.page.locator('#syncMessage').innerText(), /请勿填写/);
      assert.equal(await d.page.evaluate(() => localStorage.getItem('ieltsSync.config')), null);
      await login(d.page); await d.page.locator('#syncLogout').click();
      await d.page.waitForFunction(() => !localStorage.getItem('ieltsSync.auth'));
      await d.page.locator('#syncEmail').fill('other@example.test'); await d.page.locator('#syncCode').fill('123456'); await d.page.locator('#syncLogin').click();
      await d.page.waitForFunction(() => document.querySelector('#syncMessage').textContent.includes('另一个同步账号'));
      assert.equal(cloud.users.has('22222222-2222-4222-8222-222222222222'), false);
      assert.equal(await d.page.evaluate(() => localStorage.getItem('ieltsSync.auth')), null); await d.context.close();
    });
    for (const width of [320, 390]) await test('sync panel, keyboard errors and toolbar fit width ' + width, async () => {
      const d = await device({}, width); await openSync(d.page);
      assert.equal(await d.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await d.page.locator('#studySyncDialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      if (width === 390) await d.page.screenshot({ path: path.join(output, 'sync-mobile.png') }); await d.context.close();
    });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ results, errors }, null, 2)); }
  console.log(results.filter(item => item.passed).length + '/' + results.length + ' study sync browser checks passed');
  if (results.some(item => !item.passed)) process.exitCode = 1;
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
