# Enter and private study sync — 2026-12-13

Baseline: local `135f8a42392f3fa78b6a9f57d240e8d93d1b7ffb`, identical website content to the published merge `921952fb73eadaa145875fe8e2087bda51a8ba4d`. Work is limited to the isolated review repository. Original Doubao files, source PDFs, Eudic, Goodnotes and real browser profiles are not changed.

## Requested behavior

- Scene and Jijing dictation: Enter submits a nonblank answer; a new Enter advances after grading; the final action opens results. Empty/whitespace input has a visible accessible warning, receives focus, and is not scored or added to wrong words.
- IME composition, keyCode 229, held-key repeats, modifier combinations, other focused controls and an open synchronization dialog do not inadvertently submit/advance.
- The user chose this website's devices only, and explicitly chose to prepare the feature and initialization scripts without creating a Supabase project. Cloud authentication and deployment are therefore not claimed complete.

## Storage and merge design

`js/study-data.js` retains all legacy keys. Before activation, a page saves only changed records so a stale settings-only Jijing write cannot erase newer wrong entries. Once backup or cloud sync is activated, learning changes become individually identified append-only events; legacy maps remain readable projections.

The first activation preserves raw study values in `ieltsStudy.beforeSync`; neither credentials nor unrelated application data are included. Historical per-word counts use their maximum, because legacy records have no cross-device attempt ID and summing would double-count copied data. Existing tags and active wrong words are unioned; later explicit mastered/tag actions apply in deterministic logical-time order. New count increments are accumulated by event ID. Re-import/re-upload does not duplicate them. Prior inputs remain in seed/change history; the original app only had one recent input per legacy item, so missing earlier attempts cannot be reconstructed.

Incoming events are validated and stored before advancing the server cursor. Conflicting IDs are rejected rather than overwritten. Projection-write failures do not cause already durable increments to be counted again. Cross-tab storage updates are batched; active quiz inputs are preserved. Device-specific settings remain local. Old website code does not write the journal: all devices/tabs must refresh before first connection; new code cannot guarantee compatibility with continued writes from old cached pages.

`js/study-sync.js` adds a modal backup/login interface and an optional Supabase REST transport. No cloud request occurs before user sign-in. Failed requests pause autosync and retain pending changes. User-scoped upload batches and download pages are bounded; refresh tokens are used once as needed. Account/project binding prevents silently uploading one browser's previous history into another account. The only accepted project credentials are publishable/anon public keys; secret/service-role keys are rejected.

## Initialization, permissions and deployment boundary

[cloud/supabase-setup.sql](cloud/supabase-setup.sql) creates two feature-owned tables and one authenticated RPC in a transaction. It refuses unrelated existing same-name tables. Row-level policies isolate users; direct client mutations and anonymous RPC execution are denied. The RPC checks `auth.uid()`, fixes its search path, locks the caller's revision row, deduplicates IDs and rolls back conflicting batches. It uses committed per-user revisions rather than a global sequence that could skip an earlier uncommitted transaction.

This script has not been executed in a real Supabase project. No account, SMTP, billing, system/network configuration, real database or browser credentials were changed. Setup requires the project owner's review/approval. Email templates and default SMTP limitations also need real-project verification; see [cloud/SETUP.md](cloud/SETUP.md).

## Verification

Artifacts: workspace `outputs/跨端同步-20261213`; tests use isolated Edge contexts and test-only records.

| Check | Result |
| --- | --- |
| Merge, counters, conflict preflight, recovery and credential exclusion | 14/14 |
| Browser Enter/empty/IME/repeat, import, mock-cloud two-device offline merge, token refresh, account binding and mobile layouts | 9/9 |
| Real PostgreSQL/WASM initialization, RLS, RPC permissions, idempotence, conflicts and transaction rollback | 9/9 |
| Existing layered spelling/word feedback | 14/14 |
| Existing Jijing/browser workflows | 21/21 and 12/12 |
| Existing audio lifecycle | 24/24 |
| Existing Jijing reading/grading | 92 cases + 26 data assertions |
| Existing scene grading | 31/31 + 41/41 |
| Native connected-audio playback | 12/12 samples |
| Original page recordings | 10/10 workflows; all 29 pages decode/start |

The browser cloud tests use a simulated Supabase HTTP service. The SQL runs in an isolated PostgreSQL implementation with test auth roles. Together they verify protocol/merge logic and real SQL semantics, but are not a substitute for actual Supabase email, CORS, hosting, network or multi-device acceptance after configuration. No real learning records have yet been aggregated.

Startup comparison on the same desktop, 12 alternating local-file samples each: baseline median **171.8 ms**, p95 **195.8 ms**; updated median **174.8 ms**, p95 **184.4 ms**. The 3 ms median difference is small relative to sample variation; it does not establish a guarantee across devices. Unconfigured startup makes no cloud requests; hosted audio files and the optional CMU pronunciation index continue loading only when needed.

### Failures retained and corrections

- Restricted execution initially failed to launch isolated Edge (`Target page, context or browser has been closed`) and download the test package (`ETIMEDOUT 127.0.0.1:7890`). Approved execution of the same scoped operations succeeded; proxy/system configuration was not changed. PGlite is installed only in this run's output directory, without install scripts/global packages.
- One initial browser assertion counted healthy device A's requests as retries by paused device B. Limit the assertion to B; the original result is retained as `browser/first-run-results.json`.
- A newly added SQL ownership preflight initially cast a nonexistent table name to `regclass`; PostgreSQL raised `relation "public.study_sync_heads" does not exist`. Use `to_regclass` in both checks. Fresh and repeated setup then pass the full suite.
- Source review caught an aliasing risk for unsynchronized settings: return a copy so app object replacement cannot empty the same object. Existing settings persistence workflows pass after correction.

## Rollback and remaining acceptance

Create a new reverting commit and redeploy to undo the UI/code. Do not reset shared history, clear browser storage, delete cloud tables, or silently restore older study data. First export each device's current backup and the cloud database if one has subsequently been configured. The original study keys remain readable by old code; the append-only journal and before-sync recovery point remain available.

The remaining live step is owner-approved creation/configuration of the private cloud, followed by signing in once on every device. Until then, only local backup/import merge is actually available. Session-resume after browser reload remains a separate future change.

Lesson: test data merge independently from display, exercise two simultaneous devices rather than only reload persistence, and execute SQL against an empty database as well as rerunning it against initialized objects.
