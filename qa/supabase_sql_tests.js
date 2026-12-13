'use strict';
// Real PostgreSQL execution in an isolated WASM database, not a live Supabase project.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require(process.argv[2] || '@electric-sql/pglite');
const sql = fs.readFileSync(path.join(__dirname, '../cloud/supabase-setup.sql'), 'utf8');
const userA = '11111111-1111-4111-8111-111111111111', userB = '22222222-2222-4222-8222-222222222222';
const event = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', at: 100, kind: 'seed', changes: [{ path: 'sceneWrong', key: 'adults', value: { count: 3 } }] };
(async () => {
  const db = new PGlite(); let count = 0;
  async function test(name, run) { await run(); count++; console.log('PASS ' + name); }
  async function asUser(id, role = 'authenticated') { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]); await db.exec('set role ' + role); }
  async function sync(events, cursor = 0) { return (await db.query('select public.sync_study_events($1::jsonb, $2::bigint) as result', [JSON.stringify(events), cursor])).rows[0].result; }
  try {
    await db.exec("create schema auth; create table auth.users(id uuid primary key); create role anon; create role authenticated; grant usage on schema public, auth to anon, authenticated; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;");
    await db.query('insert into auth.users values ($1), ($2)', [userA, userB]);
    await test('setup executes and can be rerun without dropping records', async () => { await db.exec(sql); await db.exec(sql); });
    await test('authenticated RPC inserts once and retry is idempotent', async () => {
      await asUser(userA); const first = await sync([event]); const second = await sync([event]);
      assert.equal(first.head, 1); assert.equal(second.head, 1); assert.equal(second.events.length, 1);
    });
    await test('RLS and RPC isolate two authenticated accounts', async () => {
      await asUser(userB); const result = await sync([]); assert.equal(result.events.length, 0);
      const rows = await db.query('select * from public.study_sync_events'); assert.equal(rows.rows.length, 0);
    });
    await test('anonymous callers cannot execute the sync function', async () => {
      await asUser('', 'anon'); await assert.rejects(() => sync([]), /permission denied/);
    });
    await test('authenticated clients cannot bypass the RPC to overwrite study tables', async () => {
      await asUser(userA); await assert.rejects(() => db.query('update public.study_sync_heads set revision = 999'), /permission denied/);
    });
    await test('conflicting IDs reject an entire batch without changing prior records', async () => {
      await asUser(userA); const conflict = JSON.parse(JSON.stringify(event)); conflict.changes[0].value.count = 999;
      await assert.rejects(() => sync([conflict]), /Event ID conflict/); const after = await sync([]); assert.equal(after.head, 1); assert.equal(after.events[0].payload.changes[0].value.count, 3);
    });
    await test('invalid later event rolls back earlier writes in the same request', async () => {
      const next = { ...event, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
      await assert.rejects(() => sync([next, { id: 'invalid' }]), /Invalid study event/);
      assert.equal((await sync([])).head, 1);
    });
    await test('oversized batches and impossible cursors are rejected', async () => {
      await assert.rejects(() => sync(Array(101).fill(event)), /too large/);
      await assert.rejects(() => sync([], 999), /cursor exceeds/);
      await assert.rejects(() => sync([], -1), /Invalid sync request/);
    });
    await test('retrieval after a committed revision returns only newer events', async () => {
      const next = { ...event, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
      const result = await sync([next], 1); assert.equal(result.cursor, 2); assert.equal(result.events.length, 1); assert.equal(result.events[0].event_id, next.id);
    });
  } finally { await db.close(); }
  console.log(count + '/' + count + ' PostgreSQL initialization/privacy checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
