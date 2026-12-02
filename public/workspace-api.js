(function (root) {
  const names = {
    previouslyProduced: 'previously_produced', productionDate: 'production_date',
    unitPrice: 'unit_price', manufacturingCountry: 'manufacturing_country', packagingDetails: 'packaging_details'
  };
  const numeric = new Set(['unitPrice', 'moq', 'quantity']);
  const dates = new Set(['deadline', 'productionDate']);

  function fields(values) {
    const result = {};
    for (const [name, value] of Object.entries(values)) {
      if (name === 'template') continue;
      if (name.startsWith('spec_') || name.startsWith('packaging_')) {
        const group = name.startsWith('spec_') ? 'specifications' : 'packaging';
        (result[group] ??= {})[name] = value;
      } else {
        result[names[name] || name] = name === 'previouslyProduced' ? value === 'yes'
          : numeric.has(name) ? (value === '' ? null : Number(value))
          : dates.has(name) ? value || null : value;
      }
    }
    return result;
  }

  function record(row) {
    const { specifications, packaging, workflow, ...base } = row;
    return {
      ...base, ...specifications, ...packaging, workflow,
      template: workflow.category, po: row.po_number, done: row.steps || {},
      completed: Boolean(row.completed_at), completedAt: row.completed_at,
      previouslyProduced: row.previously_produced ? 'yes' : 'no', productionDate: row.production_date,
      unitPrice: row.unit_price, manufacturingCountry: row.manufacturing_country, packagingDetails: row.packaging_details
    };
  }

  function connect(config) {
    if (!config?.projectId || !config.apiKey) return null;
    if (!/^[a-z][a-z0-9-]+$/.test(config.projectId)) throw new Error('Invalid Firebase project ID.');
    const region = 'asia-south1';
    const local = ['localhost','127.0.0.1'].includes(location.hostname);
    const authEmulator = config.emulators?.auth;
    const fnEmulator = config.emulators?.functions;
    const firestoreEmulator = config.emulators?.firestore;
    if ((authEmulator || fnEmulator || firestoreEmulator) && !local) throw new Error('Firebase emulators require a local frontend.');
    for (const origin of [authEmulator, fnEmulator, firestoreEmulator].filter(Boolean)) {
      if (!['127.0.0.1','localhost'].includes(new URL(origin).hostname)) throw new Error('Use loopback Firebase emulators.');
    }
    const functionBase = fnEmulator ? fnEmulator + '/' + config.projectId + '/' + region
      : 'https://' + region + '-' + config.projectId + '.cloudfunctions.net';
    const identity = (authEmulator ? authEmulator + '/' : 'https://') + 'identitytoolkit.googleapis.com/v1';
    const secureToken = (authEmulator ? authEmulator + '/' : 'https://') + 'securetoken.googleapis.com/v1';
    const key = encodeURIComponent(config.apiKey);
    const scope = new URL('./', location.href).pathname + '@firebase:' + config.projectId +
      (fnEmulator || ':spark' + (firestoreEmulator || ''));
    const sessionKey = 'wenura-auth:' + scope;

    async function request(url, init = {}, binary = false) {
      const response = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(60000) });
      if (response.ok && binary) return response.blob();
      const result = await response.json().catch(() => null);
      if (response.ok && !result?.error) return result;
      const error = new Error(result?.error?.message || 'Firebase request failed (' + response.status + ').');
      error.status = response.status;
      error.code = result?.error?.status;
      throw error;
    }

    function saveSession(data) {
      const entry = {
        idToken: data.idToken || data.id_token,
        refreshToken: data.refreshToken || data.refresh_token,
        user: { id: data.localId || data.user_id },
        expires: Date.now() + Number(data.expiresIn || data.expires_in) * 1000
      };
      if (!entry.idToken || !entry.refreshToken || !entry.user.id || !Number.isFinite(entry.expires)) {
        throw new Error('Firebase returned an incomplete sign-in session.');
      }
      const claims = entry.idToken.split('.')[1];
      if (claims) entry.user.email = JSON.parse(atob(claims.replaceAll('-', '+').replaceAll('_', '/'))).email;
      sessionStorage.setItem(sessionKey, JSON.stringify(entry));
      return entry;
    }

    async function session() {
      const raw = sessionStorage.getItem(sessionKey);
      if (!raw) return null;
      const stored = JSON.parse(raw);
      if (Date.now() < stored.expires - 30000) return stored;
      try {
        return saveSession(await request(secureToken + '/token?key=' + key, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: stored.refreshToken })
        }));
      } catch (error) {
        if (![400,401,403].includes(error.status)) throw error;
        sessionStorage.removeItem(sessionKey);
        return null;
      }
    }

    async function authorizedHeaders() {
      const entry = await session();
      if (!entry) throw Object.assign(new Error('Sign in to sync your changes.'), { status: 401 });
      return { Authorization: 'Bearer ' + entry.idToken };
    }

    async function call(data) {
      const headers = await authorizedHeaders();
      const result = await request(functionBase + '/purchasing', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ data })
      });
      return result.result;
    }

    async function file(objectKey, method, bytes) {
      const headers = await authorizedHeaders();
      return request(functionBase + '/purchasingFile?key=' + encodeURIComponent(objectKey), {
        method, headers: bytes ? { ...headers, 'Content-Type': 'application/octet-stream' } : headers, body: bytes
      }, method === 'GET');
    }

    const auth = {
      scope, session,
      async signIn(email, password) {
        return saveSession(await request(identity + '/accounts:signInWithPassword?key=' + key, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true })
        }));
      },
      async signOut() { sessionStorage.removeItem(sessionKey); }
    };
    if (!fnEmulator) return {
      ...auth,
      ...root.WenuraSpark.connect({ config, request, headers: authorizedHeaders, session, record })
    };
    const mutate = (requestId, command) => call({ operation: 'mutate', requestId, command });
    return {
      ...auth, mutate,
      catalogue: () => call({ operation: 'catalogue' }),
      async previewPoNumber(category) {
        try {
          return (await call({ operation: 'preview_po_number', category })).number;
        } catch (error) {
          // An already-running local preview may predate this endpoint. Keep
          // its in-memory POs available instead of requiring a server restart.
          if (!fnEmulator || error.message !== 'Unknown preview operation.') throw error;
          const [{ workflows }, orders] = await Promise.all([
            call({ operation: 'catalogue' }), call({ operation: 'orders' })
          ]);
          const prefix = workflows.find(flow => flow.definition.category === category)?.prefix;
          if (!prefix) throw error;
          const year = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Colombo', year: 'numeric' }).format(new Date());
          const base = prefix + '-' + year + '-';
          const highest = orders.reduce((max, order) => {
            const suffix = order.po_number.startsWith(base) ? order.po_number.slice(base.length) : '';
            return /^\d+$/.test(suffix) ? Math.max(max, Number(suffix)) : max;
          }, 0);
          return base + String(highest + 1).padStart(4, '0');
        }
      },
      orders: async id => (await call({ operation: 'orders', id })).map(record),
      download: key => file(key, 'GET'),
      async submit(item) {
        if (item.kind === 'step') return mutate(item.id, item.command);
        const { attachment } = await mutate(item.id, item.command);
        const finish = () => mutate(item.finishId, {
          action: 'finalize_attachment', po_id: item.command.po_id, attachment_id: attachment.id
        });
        try {
          return await finish();
        } catch (error) {
          if (error.code !== 'FAILED_PRECONDITION') throw error;
        }
        const blob = root.WenuraVault.decodeFile(item.bytes, item.type);
        try {
          await file(attachment.object_key, 'PUT', blob);
        } catch (uploadError) {
          // A failed response can hide a successful, immutable upload.
          try { return await finish(); } catch { throw uploadError; }
        }
        return finish();
      }
    };
  }

  root.WenuraAPI = { connect, fields, record };
})(globalThis);
