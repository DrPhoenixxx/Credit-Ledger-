/* ==========================================================================
   Credit Ledger v1.0 — Google Sheets API v4 + GIS OAuth 2.0 Sync Engine
   Two clean tabs: "Clients" (A:G) & "Ledger" (A:K) — Human-readable first,
   technical sync IDs tucked on the far right. Zero-conflict ID merge.
   ========================================================================== */
(function (global) {
  'use strict';

  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

  const TAB_CLIENTS = 'Clients';
  const TAB_LEDGER = 'Ledger';

  const CLIENTS_HEADERS = Object.freeze([
    'Client_Name', 'Village', 'Phone', 'Note', 'Status', 'Client_ID', 'Updated_At'
  ]);

  const LEDGER_HEADERS = Object.freeze([
    'Date', 'Client_Name', 'Type', 'Amount', 'Vehicle_No', 'Pay_Mode',
    'Note', 'Status', 'Client_ID', 'Entry_ID', 'Updated_At'
  ]);

  let _tokenClient = null;
  let _tokenClientId = '';
  let _accessToken = '';
  let _tokenExpiresAt = 0;
  let _syncInFlight = false;
  let _statusListeners = [];

  function onStatusChange(fn) {
    if (typeof fn === 'function') _statusListeners.push(fn);
  }

  function emitStatus(state, message) {
    for (let i = 0; i < _statusListeners.length; i++) {
      try {
        _statusListeners[i]({ state: state, message: message || '' });
      } catch (e) {
        console.error('[SheetsSync] listener error', e);
      }
    }
  }

  function hasValidToken() {
    return Boolean(_accessToken && Date.now() < (_tokenExpiresAt - 60000));
  }

  function isConfigured() {
    const s = global.CreditStorage.getSettings();
    return Boolean(s.oauthClientId && s.sheetId);
  }

  function isOnline() {
    return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  }

  function ensureGisLoaded() {
    return Boolean(
      global.google &&
      global.google.accounts &&
      global.google.accounts.oauth2
    );
  }

  function requestAccessToken(promptMode) {
    return new Promise(function (resolve, reject) {
      const settings = global.CreditStorage.getSettings();
      if (!settings.oauthClientId) {
        reject(new Error('Enter your Google OAuth Client ID in Settings first.'));
        return;
      }
      if (!isOnline()) {
        reject(new Error('No internet connection. Entries are safely saved on this phone.'));
        return;
      }
      if (!ensureGisLoaded()) {
        reject(new Error('Google Sign-In library is still loading. Check internet and try again.'));
        return;
      }

      if (!_tokenClient || _tokenClientId !== settings.oauthClientId) {
        _tokenClientId = settings.oauthClientId;
        _tokenClient = global.google.accounts.oauth2.initTokenClient({
          client_id: settings.oauthClientId,
          scope: SCOPE,
          callback: function () {}
        });
      }

      _tokenClient.callback = function (resp) {
        if (!resp || resp.error) {
          const code = resp && resp.error ? resp.error : 'auth_failed';
          reject(new Error('Google Sign-In cancelled or failed (' + code + ').'));
          return;
        }
        _accessToken = resp.access_token;
        const expiresInSec = Number(resp.expires_in) || 3500;
        _tokenExpiresAt = Date.now() + expiresInSec * 1000;
        resolve(_accessToken);
      };

      _tokenClient.error_callback = function (err) {
        reject(new Error((err && err.message) || 'Google Sign-In popup could not open.'));
      };

      try {
        _tokenClient.requestAccessToken({ prompt: promptMode !== undefined ? promptMode : '' });
      } catch (e) {
        reject(new Error('Unable to launch Google Sign-In: ' + e.message));
      }
    });
  }

  async function getTokenOrSignIn(interactive) {
    if (hasValidToken()) return _accessToken;
    if (!interactive) {
      throw new Error('Sign in required to sync with Google Drive.');
    }
    return requestAccessToken('');
  }

  function signOut() {
    const token = _accessToken;
    _accessToken = '';
    _tokenExpiresAt = 0;
    if (token && ensureGisLoaded()) {
      try {
        global.google.accounts.oauth2.revoke(token, function () {});
      } catch (e) {}
    }
    emitStatus('signed_out', 'Signed out. Local data remains safe on this device.');
  }

  async function sheetsFetch(url, options) {
    const opts = Object.assign({}, options || {});
    opts.headers = Object.assign(
      {
        Authorization: 'Bearer ' + _accessToken,
        'Content-Type': 'application/json'
      },
      opts.headers || {}
    );

    let res;
    try {
      res = await fetch(url, opts);
    } catch (netErr) {
      throw new Error('Network error reaching Google Sheets. Check your internet connection.');
    }

    if (res.status === 401) {
      _accessToken = '';
      _tokenExpiresAt = 0;
      throw new Error('Google session expired. Tap "Sign In & Sync" to reconnect.');
    }
    if (res.status === 403) {
      throw new Error('Permission denied (403). Make sure this Google account owns or can edit the Sheet.');
    }
    if (res.status === 404) {
      throw new Error('Google Sheet not found (404). Double-check the Sheet link/ID in Settings.');
    }

    let body = null;
    try {
      body = await res.json();
    } catch (e) {
      body = null;
    }

    if (!res.ok) {
      const apiMsg = body && body.error && body.error.message
        ? body.error.message
        : ('HTTP ' + res.status);
      throw new Error('Google Sheets error: ' + apiMsg);
    }
    return body;
  }

  async function ensureTabsExist(sheetId) {
    const metaUrl = SHEETS_API_BASE + '/' + encodeURIComponent(sheetId) +
      '?fields=sheets.properties(sheetId,title)';
    const meta = await sheetsFetch(metaUrl, { method: 'GET' });
    const titles = (meta.sheets || []).map(function (s) {
      return s.properties && s.properties.title;
    });

    const requests = [];
    if (titles.indexOf(TAB_CLIENTS) === -1) {
      requests.push({
        addSheet: {
          properties: {
            title: TAB_CLIENTS,
            gridProperties: { frozenRowCount: 1 }
          }
        }
      });
    }
    if (titles.indexOf(TAB_LEDGER) === -1) {
      requests.push({
        addSheet: {
          properties: {
            title: TAB_LEDGER,
            gridProperties: { frozenRowCount: 1 }
          }
        }
      });
    }

    if (requests.length > 0) {
      await sheetsFetch(
        SHEETS_API_BASE + '/' + encodeURIComponent(sheetId) + ':batchUpdate',
        {
          method: 'POST',
          body: JSON.stringify({ requests: requests })
        }
      );
    }
  }

  function parseClientRows(values) {
    const CE = global.CreditEngine;
    if (!Array.isArray(values) || values.length <= 1) return [];
    const out = [];
    for (let i = 1; i < values.length; i++) {
      const r = values[i];
      if (!r || r.length === 0) continue;
      const name = String(r[0] !== undefined ? r[0] : '').trim();
      const clientId = String(r[5] !== undefined ? r[5] : '').trim();
      if (!clientId && !name) continue;
      out.push({
        clientId: clientId || CE.generateClientId(),
        name: name || 'Unnamed Client',
        village: String(r[1] !== undefined ? r[1] : '').trim(),
        phone: CE.normalizePhone(r[2] !== undefined ? r[2] : ''),
        note: String(r[3] !== undefined ? r[3] : '').trim(),
        status: String(r[4] !== undefined ? r[4] : 'ACTIVE').toUpperCase() || 'ACTIVE',
        updatedAt: String(r[6] !== undefined ? r[6] : '').trim()
      });
    }
    return out;
  }

  function parseLedgerRows(values) {
    const CE = global.CreditEngine;
    if (!Array.isArray(values) || values.length <= 1) return [];
    const out = [];
    for (let i = 1; i < values.length; i++) {
      const r = values[i];
      if (!r || r.length === 0) continue;
      const clientId = String(r[8] !== undefined ? r[8] : '').trim();
      const entryId = String(r[9] !== undefined ? r[9] : '').trim();
      if (!entryId || !clientId) continue;

      const rawType = String(r[2] !== undefined ? r[2] : 'CREDIT').toUpperCase().trim();
      const type = CE.VALID_TYPES[rawType] || CE.VALID_TYPES.CREDIT;
      const amountPaisa = CE.sheetValueToPaisa(r[3]);

      out.push({
        entryId: entryId,
        clientId: clientId,
        clientName: String(r[1] !== undefined ? r[1] : '').trim(),
        date: CE.normalizeSheetDate(r[0]),
        type: type,
        amountPaisa: amountPaisa,
        vehicleNo: CE.normalizeVehicleString(r[4] !== undefined ? r[4] : ''),
        payMode: r[5] ? CE.getPaymentModeInfo(String(r[5])).value : '',
        note: String(r[6] !== undefined ? r[6] : '').trim(),
        status: String(r[7] !== undefined ? r[7] : 'ACTIVE').toUpperCase() === 'VOID' ? 'VOID' : 'ACTIVE',
        updatedAt: String(r[10] !== undefined ? r[10] : '').trim()
      });
    }
    return out;
  }

  function serializeClients(clients) {
    const rows = [CLIENTS_HEADERS.slice()];
    const sorted = clients.slice().sort(function (a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i];
      rows.push([
        String(c.name || ''),
        String(c.village || ''),
        String(c.phone || ''),
        String(c.note || ''),
        String(c.status || 'ACTIVE'),
        String(c.clientId || ''),
        String(c.updatedAt || '')
      ]);
    }
    return rows;
  }

  function serializeLedger(entries, clientsById) {
    const CE = global.CreditEngine;
    const rows = [LEDGER_HEADERS.slice()];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const canonicalName = (clientsById[e.clientId] && clientsById[e.clientId].name)
        ? clientsById[e.clientId].name
        : String(e.clientName || '');

      rows.push([
        String(e.date || ''),
        canonicalName,
        String(e.type || 'CREDIT'),
        CE.paisaToSheetNumber(e.amountPaisa),
        String(e.vehicleNo || ''),
        String(e.payMode || ''),
        String(e.note || ''),
        String(e.status || 'ACTIVE'),
        String(e.clientId || ''),
        String(e.entryId || ''),
        String(e.updatedAt || '')
      ]);
    }
    return rows;
  }

  async function pullRemoteData(sheetId) {
    const ranges = [
      encodeURIComponent(TAB_CLIENTS + '!A1:G'),
      encodeURIComponent(TAB_LEDGER + '!A1:K')
    ];
    const url = SHEETS_API_BASE + '/' + encodeURIComponent(sheetId) +
      '/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&ranges=' + ranges.join('&ranges=');

    const data = await sheetsFetch(url, { method: 'GET' });
    const valueRanges = data.valueRanges || [];
    const rawClients = (valueRanges[0] && valueRanges[0].values) || [];
    const rawLedger = (valueRanges[1] && valueRanges[1].values) || [];

    return {
      clients: parseClientRows(rawClients),
      entries: parseLedgerRows(rawLedger),
      remoteClientRowCount: rawClients.length,
      remoteLedgerRowCount: rawLedger.length
    };
  }

  async function pushMergedData(sheetId, mergedClients, mergedEntries, snapshot, remoteCounts) {
    const clientMatrix = serializeClients(mergedClients);
    const ledgerMatrix = serializeLedger(mergedEntries, snapshot.clientsById);

    const updateBody = {
      valueInputOption: 'RAW',
      data: [
        {
          range: TAB_CLIENTS + '!A1:G' + clientMatrix.length,
          majorDimension: 'ROWS',
          values: clientMatrix
        },
        {
          range: TAB_LEDGER + '!A1:K' + ledgerMatrix.length,
          majorDimension: 'ROWS',
          values: ledgerMatrix
        }
      ]
    };

    await sheetsFetch(
      SHEETS_API_BASE + '/' + encodeURIComponent(sheetId) + '/values:batchUpdate',
      {
        method: 'POST',
        body: JSON.stringify(updateBody)
      }
    );

    const clearRanges = [];
    if (remoteCounts && remoteCounts.remoteClientRowCount > clientMatrix.length) {
      clearRanges.push(
        TAB_CLIENTS + '!A' + (clientMatrix.length + 1) + ':G' + remoteCounts.remoteClientRowCount
      );
    }
    if (remoteCounts && remoteCounts.remoteLedgerRowCount > ledgerMatrix.length) {
      clearRanges.push(
        TAB_LEDGER + '!A' + (ledgerMatrix.length + 1) + ':K' + remoteCounts.remoteLedgerRowCount
      );
    }
    if (clearRanges.length > 0) {
      await sheetsFetch(
        SHEETS_API_BASE + '/' + encodeURIComponent(sheetId) + '/values:batchClear',
        {
          method: 'POST',
          body: JSON.stringify({ ranges: clearRanges })
        }
      );
    }
  }

  async function runSync(options) {
    const opts = options || {};
    const interactive = opts.interactive !== false;
    const mode = opts.mode || 'both';

    if (_syncInFlight) {
      return { ok: false, skipped: true, error: 'Sync already in progress.' };
    }

    const settings = global.CreditStorage.getSettings();
    if (!settings.oauthClientId || !settings.sheetId) {
      return { ok: false, error: 'Configure OAuth Client ID and Google Sheet ID in Settings.' };
    }
    if (!isOnline()) {
      emitStatus('offline', 'Offline — saved safely on this phone.');
      return { ok: false, error: 'Device is offline.' };
    }

    _syncInFlight = true;
    emitStatus('syncing', 'Syncing with Google Sheets...');

    try {
      await getTokenOrSignIn(interactive);
      await ensureTabsExist(settings.sheetId);

      const remote = await pullRemoteData(settings.sheetId);
      const localClients = global.CreditStorage.getClients();
      const localEntries = global.CreditStorage.getEntries();

      const CE = global.CreditEngine;
      const mergedClients = CE.mergeClients(localClients, remote.clients);
      const mergedEntries = CE.mergeEntries(localEntries, remote.entries);

      const previewSnapshot = CE.computeLedgerSnapshot(mergedClients, mergedEntries);
      if (!previewSnapshot.invariantsOk) {
        throw new Error('Merged ledger failed accounting verification. Sync halted safely.');
      }

      if (mode === 'both') {
        await pushMergedData(settings.sheetId, mergedClients, mergedEntries, previewSnapshot, remote);
        const committed = global.CreditStorage.commitSyncedState(mergedClients, mergedEntries, true);
        emitStatus('synced', 'Synced with Google Sheets');
        return {
          ok: true,
          snapshot: committed,
          clientCount: mergedClients.length,
          entryCount: mergedEntries.length
        };
      } else {
        const localDirty = global.CreditStorage.getMeta().dirtyCount;
        const committed = global.CreditStorage.commitSyncedState(
          mergedClients,
          mergedEntries,
          localDirty === 0
        );
        emitStatus(localDirty > 0 ? 'unsynced' : 'synced', 'Refreshed from Google Sheets');
        return {
          ok: true,
          snapshot: committed,
          clientCount: mergedClients.length,
          entryCount: mergedEntries.length
        };
      }
    } catch (err) {
      const msg = (err && err.message) || 'Sync failed.';
      emitStatus('error', msg);
      return { ok: false, error: msg };
    } finally {
      _syncInFlight = false;
    }
  }

  async function tryBackgroundSync() {
    if (!isConfigured() || !isOnline() || !hasValidToken() || _syncInFlight) {
      return { ok: false, skipped: true };
    }
    return runSync({ interactive: false, mode: 'both' });
  }

  global.CreditSheetsSync = Object.freeze({
    TAB_CLIENTS: TAB_CLIENTS,
    TAB_LEDGER: TAB_LEDGER,
    CLIENTS_HEADERS: CLIENTS_HEADERS,
    LEDGER_HEADERS: LEDGER_HEADERS,
    onStatusChange: onStatusChange,
    hasValidToken: hasValidToken,
    isConfigured: isConfigured,
    isOnline: isOnline,
    signInAndSync: function () { return runSync({ interactive: true, mode: 'both' }); },
    refreshFromDrive: function () { return runSync({ interactive: true, mode: 'pull' }); },
    pushLocalToDrive: function () { return runSync({ interactive: true, mode: 'both' }); },
    tryBackgroundSync: tryBackgroundSync,
    signOut: signOut
  });
})(typeof window !== 'undefined' ? window : globalThis);
