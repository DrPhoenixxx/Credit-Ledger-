/* ==========================================================================
   Credit Ledger v1.0 — Offline-First Local Storage Layer
   Isolated keys (never collides with Fuel Ledger), atomic JSON persistence
   ========================================================================== */
(function (global) {
  'use strict';

  const KEYS = Object.freeze({
    CLIENTS: 'credit_ledger_v1_clients',
    ENTRIES: 'credit_ledger_v1_entries',
    SETTINGS: 'credit_ledger_v1_settings',
    META: 'credit_ledger_v1_meta'
  });

  const DEFAULT_SETTINGS = Object.freeze({
    oauthClientId: '',
    sheetId: '',
    lastSyncAt: ''
  });

  const DEFAULT_META = Object.freeze({
    dirtyCount: 0,
    schemaVersion: 1
  });

  function safeReadJSON(key, fallback) {
    try {
      const raw = global.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed !== null && parsed !== undefined ? parsed : fallback;
    } catch (err) {
      console.error('[CreditStorage] Read failed for', key, err);
      return fallback;
    }
  }

  function safeWriteJSON(key, value) {
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      console.error('[CreditStorage] Write failed for', key, err);
      return false;
    }
  }

  function extractSheetId(rawInput) {
    const str = String(rawInput || '').trim();
    if (!str) return { ok: true, sheetId: '' };

    const urlMatch = str.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{20,})/);
    if (urlMatch && urlMatch[1]) {
      return { ok: true, sheetId: urlMatch[1] };
    }

    if (/^[a-zA-Z0-9-_]{20,}$/.test(str)) {
      return { ok: true, sheetId: str };
    }

    return {
      ok: false,
      sheetId: '',
      error: 'Invalid Google Sheet link or ID. Paste the full Sheets URL or Sheet ID.'
    };
  }

  function getSettings() {
    const saved = safeReadJSON(KEYS.SETTINGS, {});
    return Object.assign({}, DEFAULT_SETTINGS, saved);
  }

  function saveSettings(partial) {
    const current = getSettings();
    const next = Object.assign({}, current, partial || {});
    next.oauthClientId = String(next.oauthClientId || '').trim();
    next.sheetId = String(next.sheetId || '').trim();
    next.lastSyncAt = String(next.lastSyncAt || '').trim();
    safeWriteJSON(KEYS.SETTINGS, next);
    return next;
  }

  function getMeta() {
    const saved = safeReadJSON(KEYS.META, {});
    return Object.assign({}, DEFAULT_META, saved);
  }

  function setDirtyCount(count) {
    const meta = getMeta();
    meta.dirtyCount = Math.max(0, Math.trunc(Number(count) || 0));
    safeWriteJSON(KEYS.META, meta);
    return meta.dirtyCount;
  }

  function incrementDirty(step) {
    const meta = getMeta();
    return setDirtyCount(meta.dirtyCount + (step || 1));
  }

  function getClients() {
    const list = safeReadJSON(KEYS.CLIENTS, []);
    return Array.isArray(list) ? list : [];
  }

  function getEntries() {
    const list = safeReadJSON(KEYS.ENTRIES, []);
    return Array.isArray(list) ? list : [];
  }

  function persistState(clients, entries, dirtyDelta) {
    const CE = global.CreditEngine;
    const snapshot = CE.computeLedgerSnapshot(clients, entries);
    if (!snapshot.invariantsOk) {
      throw new Error('Accounting invariant check failed. Write aborted to protect ledger integrity.');
    }

    const ok1 = safeWriteJSON(KEYS.CLIENTS, clients);
    const ok2 = safeWriteJSON(KEYS.ENTRIES, entries);
    if (!ok1 || !ok2) {
      throw new Error('Device storage is full or unavailable. Could not save locally.');
    }

    if (typeof dirtyDelta === 'number' && dirtyDelta > 0) {
      incrementDirty(dirtyDelta);
    }
    return snapshot;
  }

  function createCustomer(input) {
    const CE = global.CreditEngine;
    const valid = CE.validateCustomerInput(input);
    if (!valid.ok) return { ok: false, error: valid.error };

    const clients = getClients();
    const entries = getEntries();
    const now = CE.getNowIsoLocal();
    const clientId = CE.generateClientId();

    const newClient = {
      clientId: clientId,
      name: valid.data.name,
      village: valid.data.village,
      phone: valid.data.phone,
      note: valid.data.note,
      status: 'ACTIVE',
      updatedAt: now
    };
    clients.push(newClient);

    let changes = 1;
    let openingEntry = null;
    if (valid.data.openingPaisa > 0) {
      openingEntry = {
        entryId: CE.generateEntryId(),
        clientId: clientId,
        clientName: newClient.name,
        date: valid.data.openingDate,
        type: CE.VALID_TYPES.OPENING,
        amountPaisa: valid.data.openingPaisa,
        vehicleNo: '',
        payMode: '',
        note: 'Opening Balance (Old Book)',
        status: 'ACTIVE',
        updatedAt: now
      };
      entries.push(openingEntry);
      changes += 1;
    }

    const snapshot = persistState(clients, entries, changes);
    return { ok: true, client: newClient, openingEntry: openingEntry, snapshot: snapshot };
  }

  function updateCustomer(clientId, input) {
    const CE = global.CreditEngine;
    const valid = CE.validateCustomerInput({
      name: input.name,
      phone: input.phone,
      village: input.village,
      note: input.note
    });
    if (!valid.ok) return { ok: false, error: valid.error };

    const clients = getClients();
    const entries = getEntries();
    const idx = clients.findIndex(function (c) { return c.clientId === clientId; });
    if (idx === -1) return { ok: false, error: 'Customer not found.' };

    const now = CE.getNowIsoLocal();
    const updated = Object.assign({}, clients[idx], {
      name: valid.data.name,
      phone: valid.data.phone,
      village: valid.data.village,
      note: valid.data.note,
      updatedAt: now
    });
    clients[idx] = updated;

    for (let i = 0; i < entries.length; i++) {
      if (entries[i].clientId === clientId) {
        entries[i].clientName = updated.name;
      }
    }

    const snapshot = persistState(clients, entries, 1);
    return { ok: true, client: updated, snapshot: snapshot };
  }

  function addEntry(input) {
    const CE = global.CreditEngine;
    const valid = CE.validateEntryInput(input);
    if (!valid.ok) return { ok: false, error: valid.error };

    const clients = getClients();
    const entries = getEntries();
    const client = clients.find(function (c) { return c.clientId === valid.data.clientId; });
    if (!client) return { ok: false, error: 'Selected customer does not exist.' };

    const now = CE.getNowIsoLocal();
    const newEntry = {
      entryId: CE.generateEntryId(),
      clientId: client.clientId,
      clientName: client.name,
      date: valid.data.date,
      type: valid.data.type,
      amountPaisa: valid.data.amountPaisa,
      vehicleNo: valid.data.vehicleNo,
      payMode: valid.data.payMode,
      note: valid.data.note,
      status: 'ACTIVE',
      updatedAt: now
    };
    entries.push(newEntry);

    const snapshot = persistState(clients, entries, 1);
    return { ok: true, entry: newEntry, snapshot: snapshot };
  }

  function updateEntry(entryId, input) {
    const CE = global.CreditEngine;
    const clients = getClients();
    const entries = getEntries();
    const idx = entries.findIndex(function (e) { return e.entryId === entryId; });
    if (idx === -1) return { ok: false, error: 'Entry not found.' };

    const existing = entries[idx];
    const valid = CE.validateEntryInput(Object.assign({}, input, {
      clientId: existing.clientId
    }));
    if (!valid.ok) return { ok: false, error: valid.error };

    const client = clients.find(function (c) { return c.clientId === existing.clientId; });
    const now = CE.getNowIsoLocal();

    const updated = Object.assign({}, existing, {
      clientName: client ? client.name : existing.clientName,
      date: valid.data.date,
      type: valid.data.type,
      amountPaisa: valid.data.amountPaisa,
      vehicleNo: valid.data.vehicleNo,
      payMode: valid.data.payMode,
      note: valid.data.note,
      status: 'ACTIVE',
      updatedAt: now
    });
    entries[idx] = updated;

    const snapshot = persistState(clients, entries, 1);
    return { ok: true, entry: updated, snapshot: snapshot };
  }

  function voidEntry(entryId, reason) {
    const CE = global.CreditEngine;
    const clients = getClients();
    const entries = getEntries();
    const idx = entries.findIndex(function (e) { return e.entryId === entryId; });
    if (idx === -1) return { ok: false, error: 'Entry not found.' };

    const cleanReason = String(reason || '').replace(/\s+/g, ' ').trim();
    const existingNote = String(entries[idx].note || '').trim();
    const voidTag = cleanReason ? ('[VOID: ' + cleanReason + ']') : '[VOID]';
    const nextNote = existingNote ? (existingNote + ' ' + voidTag) : voidTag;

    entries[idx] = Object.assign({}, entries[idx], {
      status: 'VOID',
      note: nextNote,
      updatedAt: CE.getNowIsoLocal()
    });

    const snapshot = persistState(clients, entries, 1);
    return { ok: true, entry: entries[idx], snapshot: snapshot };
  }

  function writeOffClient(clientId, reason) {
    const CE = global.CreditEngine;
    const clients = getClients();
    const entries = getEntries();
    const currentSnap = CE.computeLedgerSnapshot(clients, entries);
    const client = currentSnap.clientsById[clientId];

    if (!client) return { ok: false, error: 'Customer not found.' };
    if (client.balancePaisa <= 0) return { ok: false, error: 'Customer has no pending balance.' };
    if (!client.canWriteOff) {
      return { ok: false, error: 'Write-off is only available after 180 days pending.' };
    }

    const cleanReason = String(reason || 'Unrecoverable (180+ days)').replace(/\s+/g, ' ').trim();
    const now = CE.getNowIsoLocal();
    const entry = {
      entryId: CE.generateEntryId(),
      clientId: client.clientId,
      clientName: client.name,
      date: CE.getTodayStr(),
      type: CE.VALID_TYPES.WRITEOFF,
      amountPaisa: client.balancePaisa,
      vehicleNo: '',
      payMode: '',
      note: 'Write-Off: ' + cleanReason,
      status: 'ACTIVE',
      updatedAt: now
    };
    entries.push(entry);

    const snapshot = persistState(clients, entries, 1);
    return { ok: true, entry: entry, snapshot: snapshot };
  }

  function commitSyncedState(mergedClients, mergedEntries, markClean) {
    const CE = global.CreditEngine;
    const snapshot = persistState(mergedClients, mergedEntries, 0);
    if (markClean) {
      setDirtyCount(0);
      saveSettings({ lastSyncAt: CE.getNowIsoLocal() });
    }
    return snapshot;
  }

  function getSnapshot() {
    return global.CreditEngine.computeLedgerSnapshot(getClients(), getEntries());
  }

  global.CreditStorage = Object.freeze({
    KEYS: KEYS,
    extractSheetId: extractSheetId,
    getSettings: getSettings,
    saveSettings: saveSettings,
    getMeta: getMeta,
    setDirtyCount: setDirtyCount,
    getClients: getClients,
    getEntries: getEntries,
    getSnapshot: getSnapshot,
    createCustomer: createCustomer,
    updateCustomer: updateCustomer,
    addEntry: addEntry,
    updateEntry: updateEntry,
    voidEntry: voidEntry,
    writeOffClient: writeOffClient,
    commitSyncedState: commitSyncedState
  });
})(typeof window !== 'undefined' ? window : globalThis);
