const Workspace = (() => {
  const status = (text, mode = 'attention') => {
    document.getElementById('workspaceStatus').textContent = text;
    document.getElementById('workspaceControls').dataset.mode = mode;
  };
  const networkFailure = error => !navigator.onLine || error instanceof TypeError ||
    ['AbortError','TimeoutError','AuthRetryableFetchError'].includes(error.name) ||
    [0, 408, 429, 502, 503, 504].includes(Number(error.status)) ||
    /fetch|network|timeout/i.test(error.message || '');
  const accessDenied = error => error.code === '42501' || Number(error.status) === 403;
  const signInRequired = error => Number(error.status) === 401 || ['PGRST301','PGRST303'].includes(error.code);
  let api, vault, availableVault, owner, authorized = false, connected = false, busy = false;
  let cached = [], queue = [], records = [], blocked, authVisible = true;
  let pendingOnline;

  function showAuth(show = true) {
    authVisible = show;
    document.getElementById('workspaceAccess').hidden = !show;
    document.getElementById('workspaceApp').hidden = show;
    document.querySelector('.sidebar').hidden = show;
    document.getElementById('unlockDevice').hidden = !availableVault || Boolean(vault);
    document.getElementById('forgetDevice').hidden = !availableVault;
  }

  function visibleRecords() {
    const source = connected ? records : cached;
    return source.map(record => {
      const done = { ...record.done };
      for (const item of queue) {
        if (item.kind === 'step' && item.command.po_id === record.id && item.id !== blocked?.id) {
          done[item.command.step_id] = item.command.marked;
        }
      }
      return { ...record, done };
    });
  }

  function refresh() {
    const count = queue.length;
    const message = blocked ? blocked.message : count ? `Pending sync · ${count} change(s)`
      : connected ? 'Connected' : vault ? 'Offline · trusted device' : 'Connection required';
    status(message, blocked ? 'attention' : count ? 'pending' : connected ? 'online' : vault ? 'offline' : 'attention');
    document.getElementById('retrySync').hidden = authVisible;
    document.getElementById('connectDrive').hidden = authVisible || !connected || !api?.connectDrive;
    document.getElementById('discardSync').hidden = authVisible || !blocked || blocked.awaitingDrive;
    document.getElementById('trustDevice').textContent = availableVault ? 'Unlock offline access' : 'Enable offline access';
    document.getElementById('trustDevice').hidden = authVisible || !authorized || !connected || Boolean(vault);
    document.getElementById('signOut').hidden = authVisible;
    document.getElementById('reconnect').hidden = authVisible || authorized;
    document.getElementById('unlockDevice').hidden = !availableVault || Boolean(vault);
    if (!authVisible) updateWorkspaceRecords(visibleRecords());
  }

  async function persist(nextRecords = cached, nextQueue = queue) {
    if (vault) await vault.write({ owner, records: nextRecords, queue: nextQueue });
    cached = nextRecords;
    queue = nextQueue;
  }

  function mergeCache(remote) {
    const previousIds = new Set(cached.map(record => record.id));
    return remote.filter(record => previousIds.has(record.id));
  }

  async function authenticate(session) {
    if (!session) return false;
    if (vault && owner !== session.user.id) throw new Error('Sign in with the account that owns this offline workspace.');
    await api.catalogue();
    authorized = true;
    owner = session.user.id;
    return true;
  }

  async function refreshRemote(session) {
    if (!await authenticate(session)) return false;
    const remote = await api.orders();
    await persist(mergeCache(remote));
    records = remote;
    connected = true;
    showAuth(false);
    return true;
  }

  async function sync() {
    if (!api || !navigator.onLine) return;
    let item;
    try {
      if (!await refreshRemote(await api.session())) {
        authorized = false;
        connected = false;
        if (!vault) showAuth();
        return;
      }
      blocked = null;
      let waitingForDrive;
      while ((item = queue.find(entry => !waitingForDrive || entry.kind === 'step'))) {
        try {
          await api.submit(item);
        } catch (error) {
          if (error.code !== 'DRIVE_AUTH') throw error;
          waitingForDrive = { id: item.id, message: error.message, awaitingDrive: true };
          continue;
        }
        const [updated] = await api.orders(item.command.po_id);
        const nextCache = cached.flatMap(record => record.id !== item.command.po_id ? [record] : updated ? [updated] : []);
        await persist(nextCache, queue.filter(entry => entry.id !== item.id));
        records = records.flatMap(record => record.id !== item.command.po_id ? [record] : updated ? [updated] : []);
        item = null;
      }
      blocked = waitingForDrive || null;
    } catch (error) {
      if (networkFailure(error)) {
        connected = false;
        return;
      }
      if (accessDenied(error)) {
        api.clearDrive?.();
        authorized = false;
        connected = false;
        records = [];
        cached = [];
        queue = [];
        vault?.release();
        vault = null;
        clearWorkspaceRecords();
        showAuth();
        throw new Error('This account cannot access the purchasing workspace.');
      }
      if (signInRequired(error)) {
        authorized = false;
        connected = false;
        throw new Error('Sign in again to continue syncing.');
      }
      if (item) {
        blocked = { id: item.id, message: error.code === 'ABORTED'
          ? 'A workflow mark changed on another device. Review the current mark before retrying.'
          : 'Sync paused. ' + (error.message || 'A queued change could not be saved.'), awaitingDrive: error.code === 'DRIVE_AUTH' };
        return;
      }
      throw error;
    }
  }

  async function run(action, onError) {
    if (busy) return false;
    busy = true;
    document.getElementById('workspaceControls').setAttribute('aria-busy', 'true');
    document.getElementById('workspaceApp').inert = true;
    try {
      await action();
      refresh();
      return true;
    } catch (error) {
      refresh();
      const message = error.message || 'The change could not be saved.';
      status(message);
      onError?.(message);
      return false;
    } finally {
      busy = false;
      document.getElementById('workspaceControls').setAttribute('aria-busy', 'false');
      document.getElementById('workspaceApp').inert = false;
    }
  }

  async function openVault(passphrase, create) {
    const opened = await WenuraVault.open(api.scope, authorized ? owner : null, passphrase, create);
    if (opened.data.queue.length && queue.length) {
      opened.release();
      throw new Error('Sync the current session changes before unlocking another queue.');
    }
    vault = opened;
    availableVault = true;
    owner = opened.data.owner;
    cached = opened.data.records;
    queue = [...opened.data.queue, ...queue];
    if (create && current()) {
      const selected = records.find(record => record.id === current().id);
      if (selected) cached = [selected];
    }
    await persist();
    document.getElementById('offlinePassphrase').value = '';
    showAuth(false);
    if (navigator.onLine) await sync();
  }

  async function signOut() {
    const warning = queue.length || (availableVault && !vault)
      ? 'Sign out and remove this device’s offline workspace? Any unsynced changes will be lost.'
      : 'Sign out and remove private offline data from this device?';
    if (!window.confirm(warning)) return;
    api.clearDrive?.();
    if (vault) {
      await vault.remove();
      vault.release();
    } else if (availableVault) await WenuraVault.forget(api.scope);
    vault = null;
    availableVault = false;
    cached = [];
    records = [];
    queue = [];
    blocked = null;
    pendingOnline = null;
    owner = null;
    authorized = false;
    connected = false;
    clearWorkspaceRecords();
    showAuth();
    try {
      await api.signOut();
    } finally {
      sessionStorage.removeItem('wenura-auth:' + api.scope);
    }
  }

  async function start() {
    await run(async () => {
      api = WenuraAPI.connect(window.WENURA_FIREBASE);
      if (!api) throw new Error('The Firebase project is not configured.');
      try {
        availableVault = Boolean(await WenuraVault.read(api.scope));
      } catch { /* Sign-in can still work when browser storage is unavailable. */ }
      showAuth();
      if (!navigator.onLine) return;
      await sync();
    });
  }

  document.getElementById('workspaceLogin').onsubmit = event => {
    event.preventDefault();
    if (!api) return;
    const form = event.currentTarget;
    const credentials = new FormData(form);
    void run(async () => {
      const session = await api.signIn(credentials.get('email'), credentials.get('password'));
      form.reset();
      try {
        await authenticate(session);
      } catch (error) {
        await api.signOut().catch(() => {});
        sessionStorage.removeItem('wenura-auth:' + api.scope);
        throw error;
      }
      await sync();
    });
  };
  document.getElementById('offlineUnlock').onsubmit = event => {
    event.preventDefault();
    void run(() => openVault(document.getElementById('offlinePassphrase').value, false));
  };
  document.getElementById('trustDevice').onclick = () => document.getElementById('trustDialog').showModal();
  document.getElementById('cancelTrust').onclick = () => document.getElementById('trustDialog').close();
  document.getElementById('trustForm').onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget;
    const passphrase = new FormData(form).get('passphrase');
    form.reset();
    document.getElementById('trustDialog').close();
    void run(() => openVault(passphrase, !availableVault));
  };
  document.getElementById('reconnect').onclick = () => {
    showAuth();
    refresh();
  };
  document.getElementById('retrySync').onclick = () => void run(sync);
  document.getElementById('connectDrive').onclick = () => void run(async () => {
    await api.connectDrive();
    await sync();
  });
  document.getElementById('discardSync').onclick = () => void run(async () => {
    if (!blocked || !window.confirm('Discard this queued change?')) return;
    await persist(cached, queue.filter(item => item.id !== blocked.id));
    blocked = null;
    await sync();
  });
  document.getElementById('signOut').onclick = () => void run(signOut);
  document.getElementById('forgetDevice').onclick = () => void run(signOut);
  window.addEventListener('online', () => void run(sync));
  window.addEventListener('offline', () => { connected = false; refresh(); });
  window.addEventListener('focus', () => {
    if (navigator.onLine && (!connected || queue.length) && (authorized || vault)) void run(sync);
  });
  window.addEventListener('beforeunload', event => {
    if ((!vault && queue.length) || pendingOnline) event.preventDefault();
  });

  return {
    start, run,
    get connected() { return connected; },
    get canQueue() { return connected || Boolean(vault); },
    get busy() { return busy; },
    stockPacking: () => api.stockPacking(),
    stockHistory: () => api.stockHistory(),
    postStock: move => api.postStock(move),
    previewPoNumber: category => api.previewPoNumber(category),
    supplierChoices: () => api.supplierChoices?.() ?? Promise.resolve([]),
    connectDrive: () => api.connectDrive(),
    get documentSyncMessage() { return blocked?.message||''; },
    async retryDocumentDrive() {
      await api.connectDrive();
      await sync();
    },
    get queuedDocumentBytes() {
      return queue.reduce((total, item) => total + (item.kind === 'document' ? item.command.size : 0), 0);
    },
    queued: id => queue.filter(item => item.command.po_id === id),
    async remember(record) {
      if (vault && connected && !cached.some(item => item.id === record.id)) {
        const canonical = records.find(item => item.id === record.id);
        if (canonical) await persist([...cached, canonical]);
      }
    },
    async enqueue(items, onSaved) {
      if (!connected && !vault) throw new Error('Enable offline access on a trusted device first.');
      const missing = vault && connected
        ? records.filter(record => items.some(item => item.command.po_id === record.id) && !cached.some(item => item.id === record.id))
        : [];
      await persist([...cached, ...missing], [...queue, ...items]);
      onSaved?.();
      refresh();
      await sync();
    },
    async recordGroup(edits) {
      if(!connected||pendingOnline||queue.length) throw Error('Finish syncing before recording a combined payment.');
      if(!api.recordGroup) throw Error('Reload the updated workspace to combine invoices.');
      await api.recordGroup(edits);
      const updated=await api.orders();
      records=updated;
      await persist(mergeCache(records));
      for(const edit of edits) {
        const saved=records.find(r=>r.id===edit.po_id);
        if(saved?.payment_plan!==edit.fields.payment_plan) throw Error('Payment submitted. Verify the latest invoice history.');
      }
    },
    async command(command) {
      if (!connected) throw new Error('Connect to the internet for this action.');
      const signature = JSON.stringify(command);
      if (pendingOnline && pendingOnline.signature !== signature) {
        throw new Error('Retry the previous save with the same details before making another online change.');
      }
      pendingOnline ??= { signature, id: crypto.randomUUID() };
      let result;
      try {
        result = await api.mutate(pendingOnline.id, command);
      } catch (error) {
        if (networkFailure(error)) connected = false;
        else pendingOnline = null;
        throw error;
      }
      const [updated] = await api.orders(result.po_id);
      const index = records.findIndex(record => record.id === result.po_id);
      if (index === -1 && updated) records = [updated, ...records];
      else if (index >= 0) records = records.flatMap(record => record.id !== result.po_id ? [record] : updated ? [updated] : []);
      await persist(mergeCache(records));
      pendingOnline = null;
      return updated;
    },
    download: key => api.download(key)
  };
})();
