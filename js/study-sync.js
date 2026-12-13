/* Optional private Supabase transport. No cloud request is made before explicit sign-in. */
(function (global) {
  'use strict';
  var CONFIG = 'ieltsSync.config', AUTH = 'ieltsSync.auth', OWNER = 'ieltsSync.owner', ACK = 'ieltsSync.acked', CURSOR = 'ieltsSync.cursor';
  var busy = false, paused = false, dirty = false, timer = null, lastSync = '', imported = null;
  var dialog = document.getElementById('studySyncDialog'), status = document.getElementById('studySyncStatus');
  if (!dialog || !global.StudyData) return;
  function read(key, fallback) { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  function write(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
  function show(text, error) {
    var message = document.getElementById('syncMessage'); message.textContent = text; message.classList.toggle('sync-error', !!error);
  }
  function session() { return read(AUTH, null); }
  function validConfig(config) {
    if (!config || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(config.url)) throw new Error('请填写 https://项目编号.supabase.co 格式的项目地址。');
    if (/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(config.key || '')) return config;
    try {
      var part = config.key.split('.')[1]; var payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
      if (payload.role === 'anon') return config;
    } catch (error) { /* Reject secret/service-role credentials, including malformed keys. */ }
    throw new Error('这里只接受公开发布密钥或 anon 公钥，请勿填写 secret / service_role 密钥。');
  }
  function refreshStatus() {
    try {
      var auth = session(), config = read(CONFIG, null);
      status.textContent = !config ? '仅本机保存 · 云端未配置' : !auth ? '仅本机保存 · 尚未登录' : paused ?
        '本机已保存 · 同步暂停' : busy ? '正在合并错题…' : dirty ? '本机已保存 · 待同步' : lastSync ? '已同步 · ' + lastSync : '本机已保存 · 等待同步';
      document.getElementById('syncAccount').textContent = auth ? '当前账号：' + auth.user.email : '各设备使用同一邮箱登录后，才能自动合并错题。';
      document.getElementById('syncNow').disabled = !auth || busy;
      document.getElementById('syncLogout').hidden = !auth;
    } catch (error) { status.textContent = '仅本机保存 · 同步设置无法读取'; }
  }
  async function request(route, body, token) {
    var config = validConfig(read(CONFIG, null)); var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 20000);
    var headers = { apikey: config.key, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    try {
      var response = await fetch(config.url + route, { method: 'POST', headers: headers, body: JSON.stringify(body || {}),
        signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error' });
      var data = await response.json().catch(function () { return {}; });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error('登录或访问权限已失效，请重新登录；本机错题仍保留。');
        if (response.status === 429) throw new Error('请求过于频繁，请稍后手动重试。');
        if (response.status === 404) throw new Error('云端同步接口尚未初始化，请完成私人云库初始化。');
        throw new Error('云端请求失败（HTTP ' + response.status + '），本机错题仍保留。');
      }
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('同步请求超时，本机错题仍保留，请稍后手动重试。');
      if (error instanceof TypeError) throw new Error('无法连接云端，本机错题仍保留，请检查网络后重试。');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  function checkedSession(data) {
    if (!data || typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string' ||
        !data.user || !/^[0-9a-f-]{36}$/i.test(data.user.id || '') || typeof data.user.email !== 'string') throw new Error('云端登录信息不完整，请重新登录。');
    return { access_token: data.access_token, refresh_token: data.refresh_token, user: { id: data.user.id, email: data.user.email },
      expires_at: Number(data.expires_at) || Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600) };
  }
  function checkOwner(auth) {
    var config = validConfig(read(CONFIG, null)), owner = read(OWNER, null);
    if (owner && (owner.url !== config.url || owner.userId !== auth.user.id)) throw new Error('此浏览器已绑定另一个同步账号。为避免混入他人错题，请在独立浏览器中登录新账号。');
  }
  async function token() {
    var auth = session(); if (!auth) throw new Error('请先登录同一个邮箱账号。'); checkOwner(auth);
    if (auth.expires_at < Date.now() / 1000 + 60) {
      var refreshed = checkedSession(await request('/auth/v1/token?grant_type=refresh_token', { refresh_token: auth.refresh_token }));
      if (refreshed.user.id !== auth.user.id) throw new Error('登录身份不一致，已停止同步。');
      write(AUTH, refreshed); auth = refreshed;
    }
    return auth.access_token;
  }
  async function performSync() {
    var access = await token(); global.StudyData.activate();
    for (var round = 0; round < 20; round++) {
      var acked = read(ACK, []); if (!Array.isArray(acked)) throw new Error('本机同步状态无法读取，请先导出备份。');
      var acknowledged = new Set(acked), all = global.StudyData.events();
      var pending = [], bytes = 0;
      all.filter(function (event) { return !acknowledged.has(event.id); }).some(function (event) {
        var size = new TextEncoder().encode(JSON.stringify(event)).length;
        if (pending.length >= 100 || bytes + size > 400000) return true;
        pending.push(event); bytes += size; return false;
      });
      var cursor = read(CURSOR, 0); if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('同步进度无法读取，请先导出备份。');
      var result = await request('/rest/v1/rpc/sync_study_events', { p_events: pending, p_since: cursor }, access);
      if (!result || !Array.isArray(result.events) || !Number.isSafeInteger(result.cursor) || result.cursor < cursor ||
          !Number.isSafeInteger(result.head) || result.head < result.cursor || result.events.length > 1000) throw new Error('云端同步结果不完整，未推进同步进度。');
      var last = cursor;
      var incoming = result.events.map(function (row) {
        if (!row || !Number.isSafeInteger(row.revision) || row.revision <= last || row.revision > result.cursor || row.event_id !== row.payload.id) throw new Error('云端记录顺序异常，未覆盖本机记录。');
        last = row.revision; return row.payload;
      });
      if (last !== result.cursor) throw new Error('云端记录分页异常，未推进同步进度。');
      global.StudyData.merge(incoming);
      pending.forEach(function (event) { acknowledged.add(event.id); });
      // Cursor advances only after every downloaded event has been durably stored.
      write(ACK, Array.from(acknowledged)); write(CURSOR, result.cursor);
      if (!result.has_more && global.StudyData.events().every(function (event) { return acknowledged.has(event.id); })) {
        lastSync = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
        dirty = false;
        show('合并完成。其他设备也需刷新此网站，并使用同一邮箱登录一次。'); return;
      }
    }
    throw new Error('本轮已安全保存部分记录，请再次点击“立即同步”继续剩余记录。');
  }
  async function sync(manual) {
    if (busy || (!manual && paused) || !session()) return;
    busy = true; if (manual) paused = false; refreshStatus();
    try {
      if (navigator.locks) await navigator.locks.request('ielts-private-study-sync', async function () { await performSync(); });
      else await performSync();
    } catch (error) { paused = true; show(error.message, true); }
    finally { busy = false; refreshStatus(); }
  }
  function schedule() {
    clearTimeout(timer);
    try { if (session() && !paused) timer = setTimeout(function () { sync(false); }, 1200); }
    catch (error) { show('本机同步设置无法读取，请先导出学习记录。', true); }
  }
  document.getElementById('studySyncOpen').addEventListener('click', function () { refreshStatus(); dialog.showModal(); });
  document.getElementById('syncClose').addEventListener('click', function () { dialog.close(); });
  document.getElementById('syncSaveConfig').addEventListener('click', function () {
    try {
      var config = validConfig({ url: document.getElementById('syncUrl').value.trim().replace(/\/$/, ''), key: document.getElementById('syncKey').value.trim() });
      var owner = read(OWNER, null);
      if (owner && owner.url !== config.url) throw new Error('此浏览器已绑定其他云库，请使用独立浏览器，避免错题混入。');
      write(CONFIG, config); show('云库地址已保存。现在可以用同一邮箱登录。'); refreshStatus();
    } catch (error) { show(error.message, true); }
  });
  document.getElementById('syncSendCode').addEventListener('click', async function () {
    var button = this; button.disabled = true;
    try {
      var input = document.getElementById('syncEmail');
      if (!input.value.trim() || !input.checkValidity()) throw new Error('请填写有效邮箱。');
      await request('/auth/v1/otp', { email: input.value.trim(), create_user: true });
      show('验证码已请求。请查看邮箱；若只有登录链接，云库管理员需先启用验证码邮件模板。');
    } catch (error) { show(error.message, true); }
    finally { button.disabled = false; }
  });
  document.getElementById('syncLogin').addEventListener('click', async function () {
    var button = this; button.disabled = true;
    try {
      var email = document.getElementById('syncEmail').value.trim(), code = document.getElementById('syncCode').value.trim();
      if (!email || !document.getElementById('syncEmail').checkValidity() || !/^\d{6,8}$/.test(code)) throw new Error('请填写邮箱和邮件中的验证码。');
      var auth = checkedSession(await request('/auth/v1/verify', { email: email, token: code, type: 'email' }));
      checkOwner(auth); global.StudyData.activate();
      write(OWNER, { url: read(CONFIG, null).url, userId: auth.user.id }); write(AUTH, auth);
      paused = false; document.getElementById('syncCode').value = ''; await sync(true);
    } catch (error) { show(error.message, true); }
    finally { button.disabled = false; refreshStatus(); }
  });
  document.getElementById('syncNow').addEventListener('click', function () { sync(true); });
  document.getElementById('syncLogout').addEventListener('click', async function () {
    if (busy) { show('请等待本轮同步结束后再退出。', true); return; }
    try { var auth = session(); if (auth) await request('/auth/v1/logout?scope=local', {}, auth.access_token); }
    catch (error) { /* Local sign-out still removes the credential; study data remains. */ }
    localStorage.removeItem(AUTH); clearTimeout(timer); paused = false;
    show('已退出当前设备登录，本机错题和待同步记录仍然保留。'); refreshStatus();
  });
  document.getElementById('syncExport').addEventListener('click', function () {
    try {
      var backup = global.StudyData.exportBackup(), blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
      var url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url;
      link.download = 'ielts-study-' + new Date().toISOString().slice(0, 10) + '.json'; link.click(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      show('备份已导出，只包含学习记录，不含登录凭据。');
    } catch (error) { show(error.message, true); }
  });
  document.getElementById('syncImportFile').addEventListener('change', async function () {
    try {
      var file = this.files[0]; if (!file) return;
      if (file.size > 8 * 1024 * 1024) throw new Error('备份超过 8 MB，请拆分或先联系维护者处理。');
      var backup = JSON.parse(await file.text());
      if (backup.format !== 'ielts-study-backup' || backup.version !== 1 || !Array.isArray(backup.events) || backup.events.length > 50000) throw new Error('不是可识别的本站学习备份。');
      backup.events.forEach(global.StudyData.validate); imported = backup.events;
      document.getElementById('syncConfirmImport').hidden = false;
      show('已读取 ' + imported.length + ' 条历史改动。确认后只合并；重复导入同一备份不会重复计错。');
    } catch (error) { imported = null; document.getElementById('syncConfirmImport').hidden = true; show(error.message, true); }
    finally { this.value = ''; }
  });
  document.getElementById('syncConfirmImport').addEventListener('click', function () {
    try {
      if (!imported) return; global.StudyData.merge(imported); imported = null; this.hidden = true;
      dirty = true; refreshStatus(); show('备份已合并。没有清空本机错题；旧记录次数取较大值，新答题按唯一编号去重。'); schedule();
    } catch (error) { show(error.message, true); }
  });
  global.addEventListener('study-local-change', function () { dirty = true; refreshStatus(); schedule(); });
  global.addEventListener('study-data-error', function () { paused = true; show('其他页面的学习记录暂时无法合并，请先导出备份。', true); refreshStatus(); });
  global.addEventListener('online', function () { if (paused) show('网络可能已恢复，请点击“立即同步”重试。'); else schedule(); });
  global.addEventListener('focus', schedule);
  setInterval(function () { if (document.visibilityState === 'visible') schedule(); }, 60000);
  try {
    var config = read(CONFIG, null);
    if (config) { document.getElementById('syncUrl').value = config.url; document.getElementById('syncKey').value = config.key; }
    if (session()) { document.getElementById('syncEmail').value = session().user.email; schedule(); }
  } catch (error) { show('同步设置无法读取，本机学习功能仍可使用。', true); }
  refreshStatus();
})(window);
