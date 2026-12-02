(function (root) {
  const scope = 'https://www.googleapis.com/auth/drive.appdata';
  const api = 'https://www.googleapis.com/drive/v3/';
  const scriptUrl = 'https://accounts.google.com/gsi/client';
  let identityScript;

  function identity() {
    if (root.google?.accounts?.oauth2) return Promise.resolve(root.google.accounts.oauth2);
    identityScript ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = scriptUrl;
      script.onload = () => resolve(root.google.accounts.oauth2);
      script.onerror = () => {
        script.remove();
        identityScript = null;
        reject(new Error('Could not load Google Drive authorization.'));
      };
      document.head.append(script);
    });
    return identityScript;
  }

  function create(clientId, ownerEmail) {
    let accessToken, expires = 0;
    const clear = () => { accessToken = null; expires = 0; };
    const needsDrive = message => Object.assign(new Error(message), { code:'DRIVE_AUTH' });
    async function request(url, init = {}, token = accessToken) {
      if (!token || (token === accessToken && Date.now() >= expires)) {
        clear();
        throw needsDrive('Connect private Google Drive to sync or open documents.');
      }
      const response = await fetch(url, {
        ...init, cache: 'no-store', signal: AbortSignal.timeout(60000),
        headers: { ...init.headers, Authorization: 'Bearer ' + token }
      });
      if (response.status === 401) {
        clear();
        throw needsDrive('Reconnect private Google Drive to continue.');
      }
      if (!response.ok) throw Object.assign(new Error('Google Drive request failed (' + response.status + ').'), {
        code: 'DRIVE_REQUEST', driveStatus: response.status
      });
      return response;
    }
    async function authorize() {
      if (!clientId) throw needsDrive('The Google Drive OAuth client is still awaiting configuration.');
      const oauth = await identity();
      const token = await new Promise((resolve, reject) => {
        oauth.initTokenClient({
          client_id: clientId,
          scope,
          include_granted_scopes: false,
          callback: result => result.access_token ? resolve(result) : reject(needsDrive('Google Drive authorization was declined.')),
          error_callback: () => reject(needsDrive('Google Drive authorization did not complete. Allow the Google pop-up and try again.'))
        }).requestAccessToken({ prompt: 'select_account' });
      });
      const expected = await ownerEmail();
      const { user } = await (await request(api + 'about?fields=user(emailAddress)', {}, token.access_token)).json();
      if (!expected || user?.emailAddress?.toLowerCase() !== expected.toLowerCase()) {
        throw needsDrive('Choose the same Google email that you use to sign in to Wenura.');
      }
      accessToken = token.access_token;
      expires = Date.now() + (Number(token.expires_in) - 30) * 1000;
    }
    async function metadata(key) {
      try {
        return await (await request(api + 'files/' + encodeURIComponent(key) + '?fields=size,appProperties,sha256Checksum')).json();
      } catch (error) {
        if (error.driveStatus === 404) return null;
        throw error;
      }
    }
    async function createFile(info, blob) {
      const endpoint = 'https://www.googleapis.com/upload/drive/v3/files';
      if (blob.size > 5 * 1024 * 1024) {
        const start = await request(endpoint + '?uploadType=resumable', {
          method: 'POST', body: JSON.stringify(info),
          headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': 'application/octet-stream' }
        });
        const upload = new URL(start.headers.get('Location') || '');
        if (upload.origin !== 'https://www.googleapis.com') throw new Error('Google Drive did not return a valid upload URL.');
        return request(upload.href, { method: 'PUT', body: blob, headers: { 'Content-Type': 'application/octet-stream' } });
      }
      const boundary = 'wenura-' + crypto.randomUUID();
      const body = new Blob([
        '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(info),
        '\r\n--' + boundary + '\r\nContent-Type: application/octet-stream\r\n\r\n', blob,
        '\r\n--' + boundary + '--\r\n'
      ]);
      return request(endpoint + '?uploadType=multipart', {
        method: 'POST', body, headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }
      });
    }
    return {
      authorize, clear,
      prime() { if (clientId) void identity().catch(() => {}); },
      async reserve() {
        const { ids } = await (await request(api + 'files/generateIds?count=1&space=appDataFolder')).json();
        return ids[0];
      },
      async upload(key, requestId, blob) {
        let stored = await metadata(key);
        if (!stored) {
          const info = { id: key, name: requestId, parents: ['appDataFolder'], appProperties: { wenuraRequest: requestId } };
          try {
            await createFile(info, blob);
          } catch (error) {
            if (error.driveStatus !== 409) throw error;
          }
          stored = await metadata(key);
        }
        if (Number(stored?.size) !== blob.size || stored?.appProperties?.wenuraRequest !== requestId) {
          throw new Error('Google Drive could not verify the uploaded document.');
        }
        if (stored.sha256Checksum) {
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
          const checksum = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
          if (checksum !== stored.sha256Checksum) throw new Error('The uploaded document checksum does not match.');
        }
      },
      async download(key) {
        return (await request(api + 'files/' + encodeURIComponent(key) + '?alt=media')).blob();
      }
    };
  }
  root.WenuraDrive = { create };
})(globalThis);
