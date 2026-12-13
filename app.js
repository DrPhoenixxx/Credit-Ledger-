/* ==========================================================================
   Credit Ledger v1.0 — Application Controller & UI Renderer
   100% Vanilla ES6 · Single-Snapshot Rendering · Zero External Libraries
   ========================================================================== */
(function () {
  'use strict';

  const CE = window.CreditEngine;
  const CS = window.CreditStorage;
  const SYNC = window.CreditSheetsSync;

  const state = {
    snapshot: null,
    activeTab: 'add',
    addSubview: 'home',
    searchSubview: 'list',
    wsClientId: null,
    wsFolder: 'add',
    wsShowVoided: false,
    entryMode: 'CREDIT',
    selectedPayMode: 'Cash',
    roClientId: null,
    pendingActionClientId: null,
    pendingLedgerClientId: null,
    detailEntryId: null,
    writeOffClientId: null,
    pendingConfirmCallback: null,
    deferredInstallPrompt: null,
    toastTimer: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg, variant) {
    const el = $('toast');
    if (!el) return;
    clearTimeout(state.toastTimer);
    el.textContent = msg;
    el.className = 'toast' + (variant ? ' toast--' + variant : '');
    state.toastTimer = setTimeout(function () {
      el.classList.add('hidden');
    }, 2800);
  }

  function showError(id, msg) {
    const el = $(id);
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  function openModal(id) {
    const el = $(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.add('hidden');
  }

  function setDateInputConstraints(el, defaultToday) {
    if (!el) return;
    const today = CE.getTodayStr();
    el.max = today;
    if (defaultToday || !el.value) {
      el.value = today;
    }
  }

  function bindDigitsOnly(el, maxLen) {
    if (!el) return;
    el.addEventListener('input', function () {
      let v = el.value.replace(/\D/g, '');
      if (maxLen) v = v.slice(0, maxLen);
      if (el.value !== v) el.value = v;
    });
  }

  function bindDecimalOnly(el) {
    if (!el) return;
    el.addEventListener('input', function () {
      let v = el.value.replace(/[^0-9.]/g, '');
      const firstDot = v.indexOf('.');
      if (firstDot !== -1) {
        const before = v.slice(0, firstDot);
        const after = v.slice(firstDot + 1).replace(/\./g, '').slice(0, 2);
        v = before + '.' + after;
      }
      if (el.value !== v) el.value = v;
    });
  }

  function bindPlateInputs(rtoEl, seriesEl, numEl) {
    if (rtoEl) {
      rtoEl.addEventListener('input', function () {
        const v = rtoEl.value.replace(/\D/g, '').slice(0, 2);
        if (rtoEl.value !== v) rtoEl.value = v;
        if (v.length === 2 && seriesEl) seriesEl.focus();
      });
    }
    if (seriesEl) {
      seriesEl.addEventListener('input', function () {
        const v = seriesEl.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
        if (seriesEl.value !== v) seriesEl.value = v;
        if (v.length === 3 && numEl) numEl.focus();
      });
    }
    if (numEl) {
      bindDigitsOnly(numEl, 4);
    }
  }

  function populateStateSelect(selectEl) {
    if (!selectEl) return;
    const opts = CE.INDIAN_STATE_CODES.map(function (st) {
      return '<option value="' + st.code + '">' + st.code + ' — ' + escapeHtml(st.name) + '</option>';
    });
    selectEl.innerHTML = opts.join('');
    selectEl.value = 'KA';
  }

  function renderPaymentModeControls() {
    const grid = $('paymentModeGrid');
    if (grid) {
      grid.innerHTML = CE.PAYMENT_MODES.map(function (m) {
        const active = m.value === state.selectedPayMode ? ' active' : '';
        const gpayBar = m.slug === 'gpay'
          ? '<span class="gpay-dots"><i style="background:#4285F4"></i><i style="background:#EA4335"></i><i style="background:#FBBC05"></i><i style="background:#34A853"></i></span>'
          : '';
        return (
          '<button type="button" class="pay-pill pay-pill--' + m.slug + active + '" ' +
          'data-pay-mode="' + escapeHtml(m.value) + '" role="radio" aria-checked="' + (active ? 'true' : 'false') + '">' +
          '<span>' + escapeHtml(m.label) + '</span>' + gpayBar +
          '</button>'
        );
      }).join('');
    }

    const editSel = $('edPayMode');
    if (editSel) {
      editSel.innerHTML = CE.PAYMENT_MODES.map(function (m) {
        return '<option value="' + escapeHtml(m.value) + '">' + escapeHtml(m.label) + '</option>';
      }).join('');
    }
  }

  function renderMiniPayModePill(modeStr) {
    const info = CE.getPaymentModeInfo(modeStr || 'Cash');
    const gpayBar = info.slug === 'gpay'
      ? ' <span class="gpay-dots"><i style="background:#4285F4"></i><i style="background:#EA4335"></i><i style="background:#FBBC05"></i><i style="background:#34A853"></i></span>'
      : '';
    return '<span class="mini-pill mini-pill--' + info.slug + '">' + escapeHtml(info.label) + gpayBar + '</span>';
  }

  function renderEntryDetailPills(row) {
    const parts = [];
    if (row.type === 'OPENING') {
      parts.push('<span class="opening-pill">Old Book Balance</span>');
    } else if (row.type === 'WRITEOFF') {
      parts.push('<span class="writeoff-pill">Write-Off</span>');
    } else if (row.type === 'PAYMENT') {
      parts.push(renderMiniPayModePill(row.payMode));
    } else if (row.vehicleNo) {
      parts.push('<span class="veh-pill">' + escapeHtml(row.vehicleNo) + '</span>');
    }

    if (row.note && !(row.type === 'OPENING' && row.note === 'Opening Balance (Old Book)')) {
      parts.push('<span class="detail-note">' + escapeHtml(row.note) + '</span>');
    }
    return parts.join('');
  }

  function formatRowAmountHtml(row) {
    if (row.type === 'PAYMENT') {
      return '<span class="amt-payment">−' + escapeHtml(CE.formatPaisaIN(row.amountPaisa)) + '</span>';
    }
    if (row.type === 'OPENING') {
      return '<span class="amt-opening">+' + escapeHtml(CE.formatPaisaIN(row.amountPaisa)) + '</span>';
    }
    if (row.type === 'WRITEOFF') {
      return '<span class="amt-writeoff">−' + escapeHtml(CE.formatPaisaIN(row.amountPaisa)) + '</span>';
    }
    return '<span class="amt-credit">+' + escapeHtml(CE.formatPaisaIN(row.amountPaisa)) + '</span>';
  }

  function formatBalanceText(paisa) {
    if (paisa > 0) return 'Pending ' + CE.formatPaisaIN(paisa);
    if (paisa < 0) return 'Advance ' + CE.formatPaisaIN(Math.abs(paisa));
    return 'Settled ₹0.00';
  }

  function dialPhone(phone) {
    const cleaned = CE.normalizePhone(phone);
    if (!cleaned) {
      showToast('No phone number saved for this customer.');
      return;
    }
    window.location.href = 'tel:' + cleaned;
  }

  function refreshSnapshotAndRender() {
    state.snapshot = CS.getSnapshot();
    renderHeaderAndBadges();
    renderSyncUI();

    if (state.activeTab === 'add') {
      if (state.addSubview === 'home') renderHomeFeed();
      else if (state.addSubview === 'select-customer') renderSelectSearchResults();
      else if (state.addSubview === 'workspace') renderWorkspace();
    } else if (state.activeTab === 'search') {
      if (state.searchSubview === 'list') renderTabSearchResults();
      else renderReadonlyPassbook();
    } else if (state.activeTab === 'pending') {
      renderPendingTab();
    } else if (state.activeTab === 'summary') {
      renderSummaryTab();
    }
  }

  function renderHeaderAndBadges() {
    const s = state.snapshot.summary;
    $('headerSubtitle').textContent =
      s.totalClients + ' client' + (s.totalClients === 1 ? '' : 's') + ' · ' +
      s.totalActiveEntries + ' entr' + (s.totalActiveEntries === 1 ? 'y' : 'ies');

    const badge = $('navPendingBadge');
    if (s.pendingClientCount > 0) {
      badge.textContent = s.pendingClientCount > 99 ? '99+' : String(s.pendingClientCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function renderSyncUI(overrideState) {
    const pill = $('syncPill');
    const text = $('syncText');
    const banner = $('unsyncedBanner');
    const bannerText = $('unsyncedBannerText');

    const dirty = CS.getMeta().dirtyCount;
    const configured = SYNC.isConfigured();
    const online = SYNC.isOnline();
    const signedIn = SYNC.hasValidToken();

    let statusKey = overrideState || '';
    if (!statusKey) {
      if (!online) statusKey = 'offline';
      else if (!configured) statusKey = 'idle';
      else if (dirty > 0) statusKey = 'unsynced';
      else if (signedIn) statusKey = 'synced';
      else statusKey = 'idle';
    }

    pill.className = 'sync-pill sync-pill--' + statusKey;
    if (statusKey === 'syncing') {
      text.textContent = 'Syncing...';
    } else if (statusKey === 'synced') {
      text.textContent = 'Synced';
    } else if (statusKey === 'unsynced') {
      text.textContent = 'Sync (' + dirty + ')';
    } else if (statusKey === 'offline') {
      text.textContent = 'Offline';
    } else if (statusKey === 'error') {
      text.textContent = 'Retry Sync';
    } else {
      text.textContent = configured ? 'Sign In' : 'Setup Sync';
    }

    if (dirty > 0) {
      banner.classList.remove('hidden');
      bannerText.textContent = !online
        ? dirty + ' local change' + (dirty === 1 ? '' : 's') + ' saved offline — will sync when online'
        : dirty + ' unsynced change' + (dirty === 1 ? '' : 's') + ' — Tap to Sync with Drive';
    } else {
      banner.classList.add('hidden');
    }
  }

  function switchTab(tabName) {
    state.activeTab = tabName;

    const tabs = ['add', 'search', 'pending', 'summary'];
    for (let i = 0; i < tabs.length; i++) {
      const t = tabs[i];
      const panel = $('tab-' + t);
      if (panel) panel.classList.toggle('active', t === tabName);
    }

    const navBtns = document.querySelectorAll('.nav-btn');
    for (let i = 0; i < navBtns.length; i++) {
      navBtns[i].classList.toggle('active', navBtns[i].getAttribute('data-tab') === tabName);
    }

    if (tabName === 'add' && state.addSubview === 'home') {
      renderHomeFeed();
    } else if (tabName === 'add' && state.addSubview === 'workspace') {
      renderWorkspace();
    } else if (tabName === 'add' && state.addSubview === 'select-customer') {
      renderSelectSearchResults();
    } else if (tabName === 'search') {
      setSearchSubview('list');
    } else if (tabName === 'pending') {
      renderPendingTab();
    } else if (tabName === 'summary') {
      renderSummaryTab();
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function setAddSubview(name) {
    state.addSubview = name;
    const views = ['home', 'new-customer', 'select-customer', 'workspace'];
    for (let i = 0; i < views.length; i++) {
      const el = $('add-view-' + views[i]);
      if (el) el.classList.toggle('active', views[i] === name);
    }

    if (name === 'home') {
      renderHomeFeed();
    } else if (name === 'new-customer') {
      resetNewCustomerForm();
    } else if (name === 'select-customer') {
      $('selSearchName').value = '';
      $('selSearchPhone').value = '';
      renderSelectSearchResults();
    } else if (name === 'workspace') {
      renderWorkspace();
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function setSearchSubview(name) {
    state.searchSubview = name;
    $('search-view-list').classList.toggle('active', name === 'list');
    $('search-view-readonly').classList.toggle('active', name === 'readonly');
    if (name === 'list') {
      renderTabSearchResults();
    } else {
      renderReadonlyPassbook();
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function openClientWorkspace(clientId, folder) {
    if (!state.snapshot.clientsById[clientId]) return;
    state.wsClientId = clientId;
    state.wsFolder = folder || 'add';
    state.wsShowVoided = false;
    state.entryMode = 'CREDIT';
    state.selectedPayMode = 'Cash';
    resetEntryFormFields();
    state.activeTab = 'add';

    ['add', 'search', 'pending', 'summary'].forEach(function (t) {
      $('tab-' + t).classList.toggle('active', t === 'add');
    });
    document.querySelectorAll('.nav-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === 'add');
    });

    setAddSubview('workspace');
  }

  function renderHomeFeed() {
    const snap = state.snapshot;
    const recentEl = $('homeRecentList');
    const mostEl = $('homeMostUsedList');

    $('homeRecentCount').textContent = snap.recentEntries.length ? (snap.recentEntries.length + ' latest') : '';
    $('homeMostUsedCount').textContent = snap.mostUsedClients.length ? (snap.mostUsedClients.length + ' regulars') : '';

    if (snap.recentEntries.length === 0) {
      recentEl.innerHTML = '<div class="empty-state">No entries yet. Tap <strong>Add New Customer</strong> to get started.</div>';
    } else {
      recentEl.innerHTML = snap.recentEntries.slice(0, 6).map(function (row) {
        const subBits = [CE.formatShortDate(row.date)];
        if (row.type === 'OPENING') subBits.push('Old Book');
        else if (row.type === 'WRITEOFF') subBits.push('Write-Off');
        else if (row.type === 'PAYMENT') subBits.push(row.payMode || 'Cash');
        else if (row.vehicleNo) subBits.push(row.vehicleNo);
        else subBits.push('Credit');
        if (row.note && row.note !== 'Opening Balance (Old Book)') {
          subBits.push(row.note);
        }

        return (
          '<button type="button" class="feed-item" data-open-ws="' + escapeHtml(row.clientId) + '">' +
            '<div class="feed-item-main">' +
              '<div class="feed-item-name">' + escapeHtml(row.clientName) + '</div>' +
              '<div class="feed-item-sub">' + escapeHtml(subBits.join(' · ')) + '</div>' +
            '</div>' +
            '<div class="feed-item-right">' +
              '<div class="feed-item-amt">' + formatRowAmountHtml(row) + '</div>' +
            '</div>' +
          '</button>'
        );
      }).join('');
    }

    if (snap.mostUsedClients.length === 0) {
      mostEl.innerHTML = '<div class="empty-state">Frequent fleets and regular clients will appear here automatically.</div>';
    } else {
      mostEl.innerHTML = snap.mostUsedClients.map(function (c) {
        const subBits = [];
        if (c.village) subBits.push(c.village);
        subBits.push(c.activeEntryCount + ' entr' + (c.activeEntryCount === 1 ? 'y' : 'ies'));
        const balCls = c.balancePaisa > 0 ? 'result-bal--pending' : (c.balancePaisa < 0 ? 'result-bal--advance' : 'result-bal--settled');
        const balText = c.balancePaisa > 0
          ? CE.formatPaisaIN(c.balancePaisa)
          : (c.balancePaisa < 0 ? 'Adv ' + CE.formatPaisaIN(Math.abs(c.balancePaisa)) : 'Settled ₹0');

        return (
          '<button type="button" class="feed-item" data-open-ws="' + escapeHtml(c.clientId) + '">' +
            '<div class="feed-item-main">' +
              '<div class="feed-item-name">' + escapeHtml(c.name) + '</div>' +
              '<div class="feed-item-sub">' + escapeHtml(subBits.join(' · ')) + '</div>' +
            '</div>' +
            '<div class="feed-item-right">' +
              '<div class="result-bal ' + balCls + '">' + escapeHtml(balText) + '</div>' +
            '</div>' +
          '</button>'
        );
      }).join('');
    }
  }

  function resetNewCustomerForm() {
    $('formNewCustomer').reset();
    setDateInputConstraints($('ncOpeningDate'), true);
    showError('ncError', '');
  }

  function handleNewCustomerSubmit(e) {
    e.preventDefault();
    showError('ncError', '');

    const payload = {
      name: $('ncName').value,
      phone: $('ncPhone').value,
      village: $('ncVillage').value,
      note: $('ncNote').value,
      openingAmount: $('ncOpeningAmt').value,
      openingDate: $('ncOpeningDate').value
    };

    const valid = CE.validateCustomerInput(payload);
    if (!valid.ok) {
      showError('ncError', valid.error);
      return;
    }

    const dup = CE.findDuplicateCustomer(CS.getClients(), valid.data);
    const executeCreate = function () {
      try {
        const res = CS.createCustomer(payload);
        if (!res.ok) {
          showError('ncError', res.error);
          return;
        }
        state.snapshot = res.snapshot;
        showToast(
          res.openingEntry
            ? 'Customer saved with Old Book Balance!'
            : 'Customer saved!',
          'success'
        );
        openClientWorkspace(res.client.clientId, 'add');
        triggerSilentSync();
      } catch (err) {
        showError('ncError', err.message || 'Could not save customer.');
      }
    };

    if (dup) {
      openConfirmModal({
        title: 'Possible Duplicate Customer',
        warning: dup.message + ' Create another customer anyway?',
        rows: [
          ['Name', valid.data.name],
          ['Phone', valid.data.phone || '—'],
          ['Village', valid.data.village || '—'],
          ['Old Book Bal', valid.data.openingPaisa > 0 ? CE.formatPaisaIN(valid.data.openingPaisa) : '₹0.00']
        ],
        confirmLabel: 'Create Anyway',
        onConfirm: executeCreate
      });
    } else {
      executeCreate();
    }
  }

  function filterClientsByInputs(nameQueryRaw, phoneQueryRaw) {
    const qText = String(nameQueryRaw || '').trim().toLowerCase();
    const qPhone = String(phoneQueryRaw || '').replace(/\D/g, '');
    const qCompact = qText.replace(/[^a-z0-9]/g, '');

    const out = [];
    const list = state.snapshot.clients;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      let matchedVehicle = '';

      if (qPhone) {
        if (!c.phone || c.phone.indexOf(qPhone) === -1) continue;
      }

      if (qText) {
        const nameMatch = c.name.toLowerCase().indexOf(qText) !== -1;
        const villageMatch = c.village.toLowerCase().indexOf(qText) !== -1;
        const noteMatch = c.note.toLowerCase().indexOf(qText) !== -1;
        let vehMatch = false;
        if (!nameMatch && !villageMatch && !noteMatch && qCompact.length >= 2) {
          for (let v = 0; v < c.savedVehicles.length; v++) {
            const compactVeh = c.savedVehicles[v].toLowerCase().replace(/[^a-z0-9]/g, '');
            if (compactVeh.indexOf(qCompact) !== -1) {
              vehMatch = true;
              matchedVehicle = c.savedVehicles[v];
              break;
            }
          }
        }
        if (!nameMatch && !villageMatch && !noteMatch && !vehMatch) continue;
      }

      out.push({ client: c, matchedVehicle: matchedVehicle });
    }
    return out;
  }

  function renderClientResultList(containerEl, countEl, items, dataAttr) {
    if (countEl) {
      countEl.textContent = items.length + ' found';
    }
    if (items.length === 0) {
      containerEl.innerHTML = '<div class="empty-state">No matching customers found.</div>';
      return;
    }
    containerEl.innerHTML = items.map(function (item) {
      const c = item.client;
      const subParts = [];
      if (c.village) subParts.push(escapeHtml(c.village));
      if (c.phone) subParts.push(escapeHtml(c.phone));
      if (item.matchedVehicle) {
        subParts.push('<span class="match-chip">🚛 ' + escapeHtml(item.matchedVehicle) + '</span>');
      }

      const balCls = c.balancePaisa > 0 ? 'result-bal--pending' : (c.balancePaisa < 0 ? 'result-bal--advance' : 'result-bal--settled');
      const balText = c.balancePaisa > 0
        ? CE.formatPaisaIN(c.balancePaisa)
        : (c.balancePaisa < 0 ? 'Adv ' + CE.formatPaisaIN(Math.abs(c.balancePaisa)) : 'Settled ₹0');

      return (
        '<button type="button" class="result-item" ' + dataAttr + '="' + escapeHtml(c.clientId) + '">' +
          '<div class="feed-item-main">' +
            '<div class="result-name">' + escapeHtml(c.name) + '</div>' +
            '<div class="result-sub">' + (subParts.length ? subParts.join(' · ') : 'No details') + '</div>' +
          '</div>' +
          '<div class="result-right">' +
            '<div class="result-bal ' + balCls + '">' + escapeHtml(balText) + '</div>' +
          '</div>' +
        '</button>'
      );
    }).join('');
  }

  function renderSelectSearchResults() {
    const matches = filterClientsByInputs($('selSearchName').value, $('selSearchPhone').value);
    renderClientResultList($('selSearchResults'), $('selResultsCount'), matches, 'data-select-ws');
  }

  function resetEntryFormFields() {
    setDateInputConstraints($('entryDate'), true);
    $('entryAmount').value = '';
    $('vehState').value = 'KA';
    $('vehRto').value = '';
    $('vehSeries').value = '';
    $('vehNumber').value = '';
    $('entryIsOpening').checked = false;
    $('entryNote').value = '';
    showError('entryError', '');
  }

  function setEntryMode(mode) {
    state.entryMode = mode === 'PAYMENT' ? 'PAYMENT' : 'CREDIT';
    const isCredit = state.entryMode === 'CREDIT';

    $('btnModeCredit').classList.toggle('active', isCredit);
    $('btnModePayment').classList.toggle('active', !isCredit);

    const card = $('formEntry');
    card.classList.toggle('entry-card--credit', isCredit);
    card.classList.toggle('entry-card--payment', !isCredit);

    $('entryCreditFields').classList.toggle('hidden', !isCredit);
    $('entryPaymentFields').classList.toggle('hidden', isCredit);
    $('entryAmountLabel').textContent = isCredit ? 'Credit Amount (₹)' : 'Payment Received (₹)';

    const saveBtn = $('btnSaveEntry');
    saveBtn.textContent = isCredit ? 'OK · Save Credit' : 'OK · Save Payment';
    saveBtn.classList.toggle('btn--credit', isCredit);
    saveBtn.classList.toggle('btn--emerald', !isCredit);

    updateFullBalanceChip();
    updateLivePreview();
    showError('entryError', '');
  }

  function setWorkspaceFolder(folder) {
    state.wsFolder = folder === 'ledger' ? 'ledger' : 'add';
    const isAdd = state.wsFolder === 'add';
    $('wsTabBtnAdd').classList.toggle('active', isAdd);
    $('wsTabBtnAdd').setAttribute('aria-selected', isAdd ? 'true' : 'false');
    $('wsTabBtnLedger').classList.toggle('active', !isAdd);
    $('wsTabBtnLedger').setAttribute('aria-selected', !isAdd ? 'true' : 'false');
    $('ws-pane-add').classList.toggle('active', isAdd);
    $('ws-pane-ledger').classList.toggle('active', !isAdd);

    if (!isAdd) {
      renderWorkspaceLedger();
    }
  }

  function updateFullBalanceChip() {
    const client = state.snapshot && state.snapshot.clientsById[state.wsClientId];
    const chip = $('btnFillFullBalance');
    if (state.entryMode === 'PAYMENT' && client && client.balancePaisa > 0) {
      chip.textContent = 'Full ' + CE.formatPaisaIN(client.balancePaisa, { omitZeroDecimals: true });
      chip.classList.remove('hidden');
    } else {
      chip.classList.add('hidden');
    }
  }

  function updateLivePreview() {
    const client = state.snapshot && state.snapshot.clientsById[state.wsClientId];
    const el = $('entryLivePreview');
    if (!client || !el) return;

    const current = client.balancePaisa;
    const raw = $('entryAmount').value.trim();

    if (!raw) {
      el.className = 'live-preview';
      el.textContent = 'Current: ' + formatBalanceText(current);
      return;
    }

    const parsed = CE.parseRupeesToPaisa(raw);
    if (!parsed.ok) {
      el.className = 'live-preview';
      el.textContent = parsed.error;
      return;
    }

    const delta = state.entryMode === 'PAYMENT' ? -parsed.paisa : parsed.paisa;
    const nextBal = current + delta;
    const signStr = state.entryMode === 'PAYMENT' ? ' − ' : ' + ';

    if (nextBal === 0) {
      el.className = 'live-preview live-preview--settled';
      el.textContent = '✓ Account settles cleanly to ₹0.00';
    } else if (nextBal < 0) {
      el.className = 'live-preview live-preview--advance';
      el.textContent = 'New Advance Balance: ' + CE.formatPaisaIN(Math.abs(nextBal));
    } else {
      el.className = 'live-preview ' + (state.entryMode === 'PAYMENT' ? 'live-preview--payment' : 'live-preview--credit');
      el.textContent =
        CE.formatPaisaIN(current) + signStr + CE.formatPaisaIN(parsed.paisa) +
        ' = New Pending ' + CE.formatPaisaIN(nextBal);
    }
  }

  function renderWorkspace() {
    const client = state.snapshot.clientsById[state.wsClientId];
    if (!client) {
      setAddSubview('home');
      return;
    }

    $('wsClientName').textContent = client.name;
    $('wsClientVillage').textContent = client.village || client.note || 'Registered Customer';

    const phoneBtn = $('wsClientPhoneBtn');
    if (client.phone) {
      $('wsClientPhone').textContent = client.phone;
      phoneBtn.disabled = false;
    } else {
      $('wsClientPhone').textContent = 'No phone';
      phoneBtn.disabled = true;
    }

    const vehWrap = $('savedVehiclesWrap');
    if (client.savedVehicles.length > 0) {
      vehWrap.classList.remove('hidden');
      vehWrap.innerHTML = client.savedVehicles.slice(0, 12).map(function (v) {
        return '<button type="button" class="veh-chip" data-fill-veh="' + escapeHtml(v) + '">' + escapeHtml(v) + '</button>';
      }).join('');
    } else {
      vehWrap.classList.add('hidden');
      vehWrap.innerHTML = '';
    }

    setEntryMode(state.entryMode);
    setWorkspaceFolder(state.wsFolder);
    renderJustAddedStrip(client);
    renderWorkspaceLedger();
  }

  function renderJustAddedStrip(client) {
    const section = $('justAddedSection');
    const listEl = $('justAddedList');
    if (!client || client.rows.length === 0) {
      section.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    const latest = client.rows.slice(-3).reverse();
    listEl.innerHTML = latest.map(function (row) {
      return (
        '<div class="just-added-row">' +
          '<div class="ja-left">' +
            '<div class="ja-top">' +
              '<span>' + escapeHtml(CE.formatShortDate(row.date)) + '</span>' +
              renderEntryDetailPills(row) +
            '</div>' +
            '<div class="ja-sub">Bal: ' + escapeHtml(CE.formatPaisaIN(row.runningPaisa)) + '</div>' +
          '</div>' +
          '<div class="ja-right">' +
            '<div class="ja-amt">' + formatRowAmountHtml(row) + '</div>' +
            '<button type="button" class="ja-lock-btn" data-entry-lock="' + escapeHtml(row.entryId) + '" aria-label="View or edit entry">🔒</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function buildPassbookRowsHtml(client, options) {
    const editable = Boolean(options && options.editable);
    const includeVoided = Boolean(options && options.includeVoided);
    const colSpan = editable ? 4 : 3;

    const combined = includeVoided
      ? client.rows.concat(client.voidedRows).sort(function (a, b) {
          if (a.date !== b.date) return a.date < b.date ? -1 : 1;
          return a.entryId < b.entryId ? -1 : 1;
        })
      : client.rows;

    if (combined.length === 0) {
      return '<tr><td colspan="' + colSpan + '" class="empty-state">No ledger entries recorded yet.</td></tr>';
    }

    const html = [];
    for (let i = 0; i < combined.length; i++) {
      const row = combined[i];
      const isVoid = row.status === 'VOID';
      const balLine = isVoid
        ? '<span class="detail-bal">VOIDED (Ignored)</span>'
        : '<span class="detail-bal">Bal ' + escapeHtml(CE.formatPaisaIN(row.runningPaisa)) + '</span>';

      html.push(
        '<tr class="' + (isVoid ? 'row-void' : '') + '">' +
          '<td>' + escapeHtml(CE.formatShortDate(row.date)) + '</td>' +
          '<td class="col-amt">' + formatRowAmountHtml(row) + '</td>' +
          '<td><div class="detail-stack">' + renderEntryDetailPills(row) + balLine + '</div></td>' +
          (editable
            ? '<td class="col-act">' +
                (isVoid
                  ? '—'
                  : '<button type="button" class="row-lock-btn" data-entry-lock="' + escapeHtml(row.entryId) + '" aria-label="Lock edit">🔒</button>') +
              '</td>'
            : '') +
        '</tr>'
      );

      if (!isVoid && row.settledZero) {
        html.push(
          '<tr class="row-settled-divider"><td colspan="' + colSpan + '">✓ Settled ₹0.00 — ' +
            escapeHtml(CE.formatDisplayDate(row.date)) +
          '</td></tr>'
        );
      }
    }
    return html.join('');
  }

  function renderFooterValues(client, labelEl, heroEl, subEl) {
    if (client.balancePaisa > 0) {
      labelEl.textContent = 'PENDING BALANCE';
      heroEl.textContent = CE.formatPaisaIN(client.balancePaisa);
      heroEl.className = 'ledger-footer-hero';
    } else if (client.balancePaisa < 0) {
      labelEl.textContent = 'ADVANCE BALANCE';
      heroEl.textContent = CE.formatPaisaIN(Math.abs(client.balancePaisa));
      heroEl.className = 'ledger-footer-hero ledger-footer-hero--advance';
    } else {
      labelEl.textContent = 'PENDING BALANCE';
      heroEl.textContent = '₹0.00';
      heroEl.className = 'ledger-footer-hero ledger-footer-hero--settled';
    }

    let sub = 'Credit: ' + CE.formatPaisaIN(client.totalCreditPaisa) + '  ·  Paid: ' + CE.formatPaisaIN(client.totalPaidPaisa);
    if (client.totalWriteOffPaisa > 0) {
      sub += '  ·  Written Off: ' + CE.formatPaisaIN(client.totalWriteOffPaisa);
    }
    subEl.textContent = sub;
  }

  function renderWorkspaceLedger() {
    const client = state.snapshot.clientsById[state.wsClientId];
    if (!client) return;

    const voidBtn = $('btnToggleVoided');
    if (client.voidedRows.length > 0) {
      voidBtn.classList.remove('hidden');
      voidBtn.textContent = state.wsShowVoided
        ? 'Hide Voided (' + client.voidedRows.length + ')'
        : 'Show Voided (' + client.voidedRows.length + ')';
    } else {
      voidBtn.classList.add('hidden');
    }

    $('wsLedgerTbody').innerHTML = buildPassbookRowsHtml(client, {
      editable: true,
      includeVoided: state.wsShowVoided
    });

    renderFooterValues(client, $('wsFooterLabel'), $('wsFooterPending'), $('wsFooterSub'));

    const woBtn = $('btnWsWriteOff');
    woBtn.classList.toggle('hidden', !client.canWriteOff);
  }

  function handleEntrySubmit(e) {
    e.preventDefault();
    showError('entryError', '');

    const client = state.snapshot.clientsById[state.wsClientId];
    if (!client) return;

    const isCredit = state.entryMode === 'CREDIT';
    const isOpening = isCredit && $('entryIsOpening').checked;
    const type = isCredit ? (isOpening ? 'OPENING' : 'CREDIT') : 'PAYMENT';

    const rawInput = {
      clientId: client.clientId,
      date: $('entryDate').value,
      type: type,
      amount: $('entryAmount').value,
      vehicleParts: isCredit
        ? {
            state: $('vehState').value,
            rto: $('vehRto').value,
            series: $('vehSeries').value,
            number: $('vehNumber').value
          }
        : null,
      payMode: isCredit ? '' : state.selectedPayMode,
      note: $('entryNote').value || (isOpening ? 'Opening Balance (Old Book)' : '')
    };

    const valid = CE.validateEntryInput(rawInput);
    if (!valid.ok) {
      showError('entryError', valid.error);
      return;
    }

    const warnings = [];
    const dup = CE.findDuplicateEntry(CS.getEntries(), valid.data);
    if (dup) {
      warnings.push(
        'Possible duplicate: ' + CE.formatPaisaIN(dup.amountPaisa) +
        (dup.vehicleNo ? ' (' + dup.vehicleNo + ')' : '') +
        ' on ' + CE.formatDisplayDate(dup.date) + ' already exists.'
      );
    }

    const delta = CE.signedImpactPaisa({ type: valid.data.type, amountPaisa: valid.data.amountPaisa, status: 'ACTIVE' });
    const nextBal = client.balancePaisa + delta;
    if (valid.data.type === 'PAYMENT' && nextBal < 0) {
      warnings.push(
        'Payment exceeds current pending balance by ' + CE.formatPaisaIN(Math.abs(nextBal)) +
        ' and will create an Advance. Check for an extra zero.'
      );
    }

    const summaryRows = [
      ['Customer', client.name],
      ['Date', CE.formatDisplayDate(valid.data.date)],
      ['Type', valid.data.type === 'PAYMENT' ? 'Payment Received' : (valid.data.type === 'OPENING' ? 'Old Book Balance' : 'Fuel Credit')],
      ['Amount', (valid.data.type === 'PAYMENT' ? '−' : '+') + CE.formatPaisaIN(valid.data.amountPaisa)]
    ];
    if (valid.data.vehicleNo) summaryRows.push(['Vehicle', valid.data.vehicleNo]);
    if (valid.data.payMode) summaryRows.push(['Pay Mode', valid.data.payMode]);
    if (valid.data.note) summaryRows.push(['Note', valid.data.note]);
    summaryRows.push(['New Balance', formatBalanceText(nextBal)]);

    openConfirmModal({
      title: valid.data.type === 'PAYMENT' ? 'Confirm Payment' : 'Confirm Credit Entry',
      warning: warnings.join(' '),
      rows: summaryRows,
      confirmLabel: 'Confirm & Save',
      confirmClass: valid.data.type === 'PAYMENT' ? 'btn--emerald' : 'btn--credit',
      onConfirm: function () {
        try {
          const res = CS.addEntry(rawInput);
          if (!res.ok) {
            showError('entryError', res.error);
            return;
          }
          state.snapshot = res.snapshot;
          const keptDate = $('entryDate').value;
          resetEntryFormFields();
          $('entryDate').value = keptDate;
          renderHeaderAndBadges();
          renderSyncUI();
          renderWorkspace();
          showToast('Saved ' + CE.formatPaisaIN(res.entry.amountPaisa), 'success');
          triggerSilentSync();
        } catch (err) {
          showError('entryError', err.message || 'Save failed.');
        }
      }
    });
  }

  function openConfirmModal(opts) {
    $('ceTitle').textContent = opts.title || 'Confirm';
    const warnBox = $('ceWarningBox');
    if (opts.warning) {
      warnBox.textContent = '⚠ ' + opts.warning;
      warnBox.classList.remove('hidden');
    } else {
      warnBox.textContent = '';
      warnBox.classList.add('hidden');
    }

    $('ceSummaryBody').innerHTML = (opts.rows || []).map(function (r) {
      return '<div class="confirm-row"><span>' + escapeHtml(r[0]) + '</span><strong>' + escapeHtml(r[1]) + '</strong></div>';
    }).join('');

    const btn = $('btnCeConfirm');
    btn.textContent = opts.confirmLabel || 'Confirm';
    btn.className = 'btn btn--full ' + (opts.confirmClass || 'btn--primary');
    state.pendingConfirmCallback = opts.onConfirm || null;
    openModal('modalConfirmEntry');
  }

  function openEntryDetailModal(entryId) {
    const entries = CS.getEntries();
    const entry = entries.find(function (e) { return e.entryId === entryId; });
    if (!entry) return;
    const client = state.snapshot.clientsById[entry.clientId];

    state.detailEntryId = entryId;
    $('edTitle').textContent = 'Entry Details (Locked)';
    $('edLockedView').classList.remove('hidden');
    $('edEditForm').classList.add('hidden');
    $('edVoidView').classList.add('hidden');
    showError('edError', '');

    const rows = [
      ['Customer', client ? client.name : entry.clientName],
      ['Date', CE.formatDisplayDate(entry.date)],
      ['Type', entry.type],
      ['Amount', CE.formatPaisaIN(entry.amountPaisa)]
    ];
    if (entry.vehicleNo) rows.push(['Vehicle', entry.vehicleNo]);
    if (entry.payMode) rows.push(['Pay Mode', entry.payMode]);
    if (entry.note) rows.push(['Note', entry.note]);

    $('edReadonlySummary').innerHTML = rows.map(function (r) {
      return '<div class="confirm-row"><span>' + escapeHtml(r[0]) + '</span><strong>' + escapeHtml(r[1]) + '</strong></div>';
    }).join('');

    $('btnEdRequestUnlock').classList.toggle('hidden', entry.type === 'WRITEOFF');

    openModal('modalEntryDetail');
  }

  function unlockEntryForEdit() {
    const entry = CS.getEntries().find(function (e) { return e.entryId === state.detailEntryId; });
    if (!entry) return;

    $('edTitle').textContent = 'Edit Entry (Unlocked)';
    $('edLockedView').classList.add('hidden');
    $('edEditForm').classList.remove('hidden');
    showError('edError', '');

    $('edType').value = entry.type === 'PAYMENT' ? 'PAYMENT' : (entry.type === 'OPENING' ? 'OPENING' : 'CREDIT');
    setDateInputConstraints($('edDate'), false);
    $('edDate').value = entry.date;
    $('edAmount').value = CE.formatPaisaPlain(entry.amountPaisa);

    const split = CE.splitVehiclePlate(entry.vehicleNo);
    $('edVehState').value = split.state || 'KA';
    $('edVehRto').value = split.rto;
    $('edVehSeries').value = split.series;
    $('edVehNumber').value = split.number;

    $('edPayMode').value = entry.payMode ? CE.getPaymentModeInfo(entry.payMode).value : 'Cash';
    $('edNote').value = entry.note || '';
    syncEditFormTypeVisibility();
  }

  function syncEditFormTypeVisibility() {
    const isPay = $('edType').value === 'PAYMENT';
    $('edVehicleGroup').classList.toggle('hidden', isPay);
    $('edPayModeGroup').classList.toggle('hidden', !isPay);
  }

  function handleEditEntrySubmit(e) {
    e.preventDefault();
    showError('edError', '');
    const type = $('edType').value;
    const isPay = type === 'PAYMENT';

    const payload = {
      type: type,
      date: $('edDate').value,
      amount: $('edAmount').value,
      vehicleParts: isPay
        ? null
        : {
            state: $('edVehState').value,
            rto: $('edVehRto').value,
            series: $('edVehSeries').value,
            number: $('edVehNumber').value
          },
      payMode: isPay ? $('edPayMode').value : '',
      note: $('edNote').value
    };

    try {
      const res = CS.updateEntry(state.detailEntryId, payload);
      if (!res.ok) {
        showError('edError', res.error);
        return;
      }
      closeModal('modalEntryDetail');
      refreshSnapshotAndRender();
      showToast('Entry updated & totals recalibrated', 'success');
      triggerSilentSync();
    } catch (err) {
      showError('edError', err.message || 'Update failed.');
    }
  }

  function handleConfirmVoid() {
    const reason = $('edVoidReason').value;
    try {
      const res = CS.voidEntry(state.detailEntryId, reason);
      if (!res.ok) {
        showToast(res.error || 'Could not void entry.', 'error');
        return;
      }
      closeModal('modalEntryDetail');
      refreshSnapshotAndRender();
      showToast('Entry voided & balances updated', 'success');
      triggerSilentSync();
    } catch (err) {
      showToast(err.message || 'Void failed.', 'error');
    }
  }

  function openEditClientModal() {
    const client = state.snapshot.clientsById[state.wsClientId];
    if (!client) return;

    $('ecTitle').textContent = 'Customer Details (Locked)';
    $('ecLockedView').classList.remove('hidden');
    $('ecForm').classList.add('hidden');
    showError('ecError', '');

    $('ecSummary').innerHTML = [
      ['Name', client.name],
      ['Phone', client.phone || 'Not saved'],
      ['Village', client.village || '—'],
      ['Note', client.note || '—']
    ].map(function (r) {
      return '<div class="confirm-row"><span>' + escapeHtml(r[0]) + '</span><strong>' + escapeHtml(r[1]) + '</strong></div>';
    }).join('');

    openModal('modalEditClient');
  }

  function unlockClientForEdit() {
    const client = state.snapshot.clientsById[state.wsClientId];
    if (!client) return;
    $('ecTitle').textContent = 'Edit Customer (Unlocked)';
    $('ecLockedView').classList.add('hidden');
    $('ecForm').classList.remove('hidden');
    $('ecName').value = client.name;
    $('ecPhone').value = client.phone;
    $('ecVillage').value = client.village;
    $('ecNote').value = client.note;
    showError('ecError', '');
  }

  function handleEditClientSubmit(e) {
    e.preventDefault();
    showError('ecError', '');
    try {
      const res = CS.updateCustomer(state.wsClientId, {
        name: $('ecName').value,
        phone: $('ecPhone').value,
        village: $('ecVillage').value,
        note: $('ecNote').value
      });
      if (!res.ok) {
        showError('ecError', res.error);
        return;
      }
      closeModal('modalEditClient');
      refreshSnapshotAndRender();
      showToast('Customer info updated', 'success');
      triggerSilentSync();
    } catch (err) {
      showError('ecError', err.message || 'Update failed.');
    }
  }

  function openWriteOffModal(clientId) {
    const client = state.snapshot.clientsById[clientId];
    if (!client || !client.canWriteOff) return;
    state.writeOffClientId = clientId;
    $('woWarningText').innerHTML =
      'Writing off <strong>' + escapeHtml(client.name) + '</strong> (' +
      escapeHtml(CE.formatPaisaIN(client.balancePaisa)) + ' pending for ' + client.agingDays +
      ' days) will remove them from Pending without inflating Total Received.';
    $('woReason').value = '';
    $('woAck').checked = false;
    showError('woError', '');
    openModal('modalWriteOff');
  }

  function handleConfirmWriteOff() {
    showError('woError', '');
    if (!$('woAck').checked) {
      showError('woError', 'Tick the confirmation checkbox to proceed.');
      return;
    }
    try {
      const res = CS.writeOffClient(state.writeOffClientId, $('woReason').value);
      if (!res.ok) {
        showError('woError', res.error);
        return;
      }
      closeModal('modalWriteOff');
      refreshSnapshotAndRender();
      showToast('Account marked as Written Off', 'success');
      triggerSilentSync();
    } catch (err) {
      showError('woError', err.message || 'Write-off failed.');
    }
  }

  function renderTabSearchResults() {
    const matches = filterClientsByInputs($('tabSearchName').value, $('tabSearchPhone').value);
    renderClientResultList($('tabSearchResults'), $('tabSearchCount'), matches, 'data-open-ro');
  }

  function renderReadonlyPassbook() {
    const client = state.snapshot.clientsById[state.roClientId];
    if (!client) {
      setSearchSubview('list');
      return;
    }

    $('roClientName').textContent = client.name;
    $('roClientVillage').textContent = client.village || client.note || 'Registered Customer';

    const phoneBtn = $('roClientPhoneBtn');
    if (client.phone) {
      $('roClientPhone').textContent = client.phone;
      phoneBtn.disabled = false;
    } else {
      $('roClientPhone').textContent = 'No phone';
      phoneBtn.disabled = true;
    }

    $('roLedgerTbody').innerHTML = buildPassbookRowsHtml(client, { editable: false, includeVoided: false });
    renderFooterValues(client, $('roFooterLabel'), $('roFooterPending'), $('roFooterSub'));
  }

  function renderPendingTab() {
    const list = state.snapshot.pendingList;
    $('pendingCountBadge').textContent = list.length + ' client' + (list.length === 1 ? '' : 's');

    const container = $('pendingListContainer');
    if (list.length === 0) {
      container.innerHTML = '<div class="card empty-state">All accounts are settled! Zero pending receivables.</div>';
      return;
    }

    container.innerHTML = list.map(function (c) {
      const subParts = [];
      if (c.village) subParts.push(c.village);
      if (c.phone) subParts.push(c.phone);

      return (
        '<button type="button" class="pending-card pending-card--' + c.agingZone + '" data-pending-client="' + escapeHtml(c.clientId) + '">' +
          '<div class="pending-card-left">' +
            '<div class="pending-card-name">' + escapeHtml(c.name) + '</div>' +
            '<div class="pending-card-meta">' + escapeHtml(subParts.join(' · ') || 'Tap to view or call') + '</div>' +
          '</div>' +
          '<div class="pending-card-right">' +
            '<div class="pending-card-amt">' + escapeHtml(CE.formatPaisaIN(c.balancePaisa)) + '</div>' +
            '<div class="pending-card-days">' + escapeHtml(c.agingLabel) + '</div>' +
          '</div>' +
        '</button>'
      );
    }).join('');
  }

  function openPendingActionSheet(clientId) {
    const client = state.snapshot.clientsById[clientId];
    if (!client) return;
    state.pendingActionClientId = clientId;

    $('paClientName').textContent = client.name;
    $('paClientMeta').textContent =
      CE.formatPaisaIN(client.balancePaisa) + ' · ' + client.agingLabel +
      (client.village ? ' · ' + client.village : '');

    const callBtn = $('btnPaCall');
    if (client.phone) {
      callBtn.textContent = '📞 Call ' + client.phone;
      callBtn.disabled = false;
    } else {
      callBtn.textContent = '📞 No Phone Saved';
      callBtn.disabled = true;
    }

    $('btnPaWriteOff').classList.toggle('hidden', !client.canWriteOff);
    openModal('modalPendingAction');
  }

  function openPendingLedgerOverlay(clientId) {
    const client = state.snapshot.clientsById[clientId];
    if (!client) return;
    state.pendingLedgerClientId = clientId;

    $('plClientName').textContent = client.name;
    $('plClientSub').textContent = [client.village, client.phone, client.agingLabel].filter(Boolean).join(' · ');
    $('plLedgerTbody').innerHTML = buildPassbookRowsHtml(client, { editable: false, includeVoided: false });

    $('plFooterPending').textContent = CE.formatPaisaIN(client.balancePaisa);
    $('plFooterSub').textContent =
      'Credit: ' + CE.formatPaisaIN(client.totalCreditPaisa) +
      '  ·  Paid: ' + CE.formatPaisaIN(client.totalPaidPaisa);

    const callBtn = $('btnPlCall');
    callBtn.disabled = !client.phone;
    callBtn.textContent = client.phone ? ('📞 Call ' + client.phone) : '📞 No Phone';

    openModal('modalPendingLedger');
  }

  function renderSummaryTab() {
    const s = state.snapshot.summary;

    $('sumTotalClientsBadge').textContent = s.totalClients + ' registered';
    $('sumGrandPending').textContent = CE.formatPaisaIN(s.grandPendingPaisa);
    $('sumPendingClients').textContent =
      'Across ' + s.pendingClientCount + ' pending client' + (s.pendingClientCount === 1 ? '' : 's');

    const advEl = $('sumAdvanceNote');
    if (s.grandAdvancePaisa > 0) {
      advEl.textContent =
        'Client Advances: ' + CE.formatPaisaIN(s.grandAdvancePaisa) +
        ' (' + s.advanceClientCount + ' client' + (s.advanceClientCount === 1 ? '' : 's') + ')';
      advEl.classList.remove('hidden');
    } else {
      advEl.classList.add('hidden');
    }

    $('sumGrandCredit').textContent = CE.formatPaisaIN(s.grandCreditPaisa);
    $('sumCreditClients').textContent = 'From ' + s.creditClientCount + ' client' + (s.creditClientCount === 1 ? '' : 's');

    $('sumGrandPaid').textContent = CE.formatPaisaIN(s.grandPaidPaisa);
    $('sumPaidClients').textContent = 'From ' + s.paidClientCount + ' client' + (s.paidClientCount === 1 ? '' : 's');

    $('sumRecoveryPct').textContent = s.recoveryPct + '% collected';
    $('sumBarPaid').style.width = s.recoveryPct + '%';

    $('sumZoneGreenAmt').textContent = CE.formatPaisaIN(s.zones.green.paisa, { omitZeroDecimals: true });
    $('sumZoneGreenCnt').textContent = s.zones.green.count + ' client' + (s.zones.green.count === 1 ? '' : 's');

    $('sumZoneAmberAmt').textContent = CE.formatPaisaIN(s.zones.amber.paisa, { omitZeroDecimals: true });
    $('sumZoneAmberCnt').textContent = s.zones.amber.count + ' client' + (s.zones.amber.count === 1 ? '' : 's');

    $('sumZoneRedAmt').textContent = CE.formatPaisaIN(s.zones.red.paisa, { omitZeroDecimals: true });
    $('sumZoneRedCnt').textContent = s.zones.red.count + ' client' + (s.zones.red.count === 1 ? '' : 's');

    const woCard = $('sumWriteOffCard');
    if (s.grandWriteOffPaisa > 0) {
      woCard.classList.remove('hidden');
      $('sumWriteOffAmt').textContent = CE.formatPaisaIN(s.grandWriteOffPaisa);
      $('sumWriteOffClients').textContent = s.writeOffClientCount + ' client' + (s.writeOffClientCount === 1 ? '' : 's');
    } else {
      woCard.classList.add('hidden');
    }
  }

  function printClientStatement(clientId) {
    const client = state.snapshot.clientsById[clientId];
    if (!client) return;

    const rowsHtml = client.rows.map(function (r) {
      const creditCol = (r.type === 'CREDIT' || r.type === 'OPENING') ? CE.formatPaisaIN(r.amountPaisa) : '';
      const paidCol = (r.type === 'PAYMENT' || r.type === 'WRITEOFF') ? CE.formatPaisaIN(r.amountPaisa) : '';
      const detail = [
        r.type === 'OPENING' ? 'Old Book Balance' : (r.type === 'WRITEOFF' ? 'Write-Off' : ''),
        r.vehicleNo,
        r.payMode,
        r.note
      ].filter(Boolean).join(' · ');

      return (
        '<tr>' +
          '<td>' + escapeHtml(CE.formatDisplayDate(r.date)) + '</td>' +
          '<td>' + escapeHtml(detail || r.type) + '</td>' +
          '<td class="num">' + escapeHtml(creditCol) + '</td>' +
          '<td class="num">' + escapeHtml(paidCol) + '</td>' +
          '<td class="num"><strong>' + escapeHtml(CE.formatPaisaIN(r.runningPaisa)) + '</strong></td>' +
        '</tr>'
      );
    }).join('');

    $('printArea').innerHTML =
      '<div class="print-header">' +
        '<div>' +
          '<h1>' + escapeHtml(client.name) + '</h1>' +
          '<div class="print-meta">' +
            escapeHtml([client.village, client.phone ? ('Phone: ' + client.phone) : ''].filter(Boolean).join('  |  ')) +
          '</div>' +
        '</div>' +
        '<div class="print-meta">Statement Date: ' + escapeHtml(CE.formatDisplayDate(CE.getTodayStr())) + '</div>' +
      '</div>' +
      '<table class="print-table">' +
        '<thead><tr><th>Date</th><th>Details</th><th class="num">Credit (+)</th><th class="num">Paid (−)</th><th class="num">Running Bal</th></tr></thead>' +
        '<tbody>' + (rowsHtml || '<tr><td colspan="5">No entries.</td></tr>') + '</tbody>' +
      '</table>' +
      '<div class="print-footer">' +
        '<span>Total Credit: ' + escapeHtml(CE.formatPaisaIN(client.totalCreditPaisa)) + ' | Total Paid: ' + escapeHtml(CE.formatPaisaIN(client.totalPaidPaisa)) + '</span>' +
        '<span>' + escapeHtml(formatBalanceText(client.balancePaisa)) + '</span>' +
      '</div>';

    window.print();
  }

  function openSettingsModal() {
    const settings = CS.getSettings();
    const s = state.snapshot.summary;
    const dirty = CS.getMeta().dirtyCount;

    $('setClientId').value = settings.oauthClientId;
    $('setSheetUrl').value = settings.sheetId;
    $('setLocalStats').textContent = s.totalClients + ' Clients · ' + s.totalActiveEntries + ' Entries';

    if (settings.lastSyncAt) {
      $('setLastSync').textContent = settings.lastSyncAt.replace('T', ' ').slice(0, 16);
    } else {
      $('setLastSync').textContent = 'Never';
    }

    if (!SYNC.isConfigured()) {
      $('setSyncState').textContent = 'Not Configured';
    } else if (!SYNC.isOnline()) {
      $('setSyncState').textContent = 'Offline (' + dirty + ' pending sync)';
    } else if (SYNC.hasValidToken()) {
      $('setSyncState').textContent = dirty > 0 ? ('Connected · ' + dirty + ' unsynced') : 'Connected & Synced';
    } else {
      $('setSyncState').textContent = 'Configured · Sign In to Sync';
    }

    $('btnInstallPwa').classList.toggle('hidden', !state.deferredInstallPrompt);
    showError('setError', '');
    openModal('modalSettings');
  }

  function saveSettingsFromModal() {
    showError('setError', '');
    const clientId = $('setClientId').value.trim();
    const sheetRes = CS.extractSheetId($('setSheetUrl').value);

    if (!clientId) {
      showError('setError', 'Enter your Google OAuth Client ID.');
      return false;
    }
    if (!sheetRes.ok || !sheetRes.sheetId) {
      showError('setError', sheetRes.error || 'Enter a valid Google Sheet link or Sheet ID.');
      return false;
    }

    CS.saveSettings({
      oauthClientId: clientId,
      sheetId: sheetRes.sheetId
    });
    $('setSheetUrl').value = sheetRes.sheetId;
    return true;
  }

  async function runInteractiveSync(fnName, closeOnSuccess) {
    const res = await SYNC[fnName]();
    if (res.ok) {
      refreshSnapshotAndRender();
      showToast('Synced ' + res.clientCount + ' clients · ' + res.entryCount + ' entries', 'success');
      if (closeOnSuccess) closeModal('modalSettings');
    } else if (!res.skipped) {
      showError('setError', res.error || 'Sync failed.');
      showToast(res.error || 'Sync failed.', 'error');
    }
  }

  function triggerSilentSync() {
    SYNC.tryBackgroundSync().then(function (res) {
      if (res && res.ok) {
        refreshSnapshotAndRender();
      } else {
        renderSyncUI();
      }
    });
  }

  function bindEvents() {
    SYNC.onStatusChange(function (evt) {
      renderSyncUI(evt.state);
    });

    window.addEventListener('online', function () {
      renderSyncUI();
      triggerSilentSync();
    });
    window.addEventListener('offline', function () {
      renderSyncUI('offline');
    });

    $('btnSettings').addEventListener('click', openSettingsModal);
    $('syncPill').addEventListener('click', function () {
      if (!SYNC.isConfigured()) {
        openSettingsModal();
      } else {
        runInteractiveSync('signInAndSync', false);
      }
    });
    $('unsyncedBanner').addEventListener('click', function () {
      if (!SYNC.isConfigured()) {
        openSettingsModal();
      } else {
        runInteractiveSync('signInAndSync', false);
      }
    });

    document.querySelectorAll('.nav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const target = btn.getAttribute('data-tab');
        if (target === 'add' && state.activeTab === 'add' && state.addSubview !== 'home') {
          setAddSubview('home');
        } else {
          switchTab(target);
        }
      });
    });

    $('btnAddCreditLine').addEventListener('click', function () { setAddSubview('select-customer'); });
    $('btnAddNewCustomer').addEventListener('click', function () { setAddSubview('new-customer'); });

    $('tab-add').addEventListener('click', function (e) {
      const wsBtn = e.target.closest('[data-open-ws], [data-select-ws]');
      if (wsBtn) {
        const cid = wsBtn.getAttribute('data-open-ws') || wsBtn.getAttribute('data-select-ws');
        openClientWorkspace(cid, 'add');
        return;
      }

      const vehChip = e.target.closest('[data-fill-veh]');
      if (vehChip) {
        const split = CE.splitVehiclePlate(vehChip.getAttribute('data-fill-veh'));
        $('vehState').value = split.state || 'KA';
        $('vehRto').value = split.rto;
        $('vehSeries').value = split.series;
        $('vehNumber').value = split.number;
        return;
      }

      const payPill = e.target.closest('[data-pay-mode]');
      if (payPill) {
        state.selectedPayMode = payPill.getAttribute('data-pay-mode');
        renderPaymentModeControls();
        return;
      }

      const lockBtn = e.target.closest('[data-entry-lock]');
      if (lockBtn) {
        openEntryDetailModal(lockBtn.getAttribute('data-entry-lock'));
      }
    });

    $('btnBackFromNewCustomer').addEventListener('click', function () { setAddSubview('home'); });
    $('btnCancelNewCustomer').addEventListener('click', function () { setAddSubview('home'); });
    $('formNewCustomer').addEventListener('submit', handleNewCustomerSubmit);

    $('btnBackFromSelect').addEventListener('click', function () { setAddSubview('home'); });
    $('selSearchName').addEventListener('input', renderSelectSearchResults);
    $('selSearchPhone').addEventListener('input', renderSelectSearchResults);

    $('btnBackFromWorkspace').addEventListener('click', function () { setAddSubview('home'); });
    $('btnWsEditClient').addEventListener('click', openEditClientModal);
    $('wsClientPhoneBtn').addEventListener('click', function () {
      const c = state.snapshot.clientsById[state.wsClientId];
      if (c) dialPhone(c.phone);
    });
    $('wsTabBtnAdd').addEventListener('click', function () { setWorkspaceFolder('add'); });
    $('wsTabBtnLedger').addEventListener('click', function () { setWorkspaceFolder('ledger'); });
    $('btnModeCredit').addEventListener('click', function () { setEntryMode('CREDIT'); });
    $('btnModePayment').addEventListener('click', function () { setEntryMode('PAYMENT'); });
    $('entryAmount').addEventListener('input', updateLivePreview);
    $('btnFillFullBalance').addEventListener('click', function () {
      const c = state.snapshot.clientsById[state.wsClientId];
      if (c && c.balancePaisa > 0) {
        $('entryAmount').value = CE.formatPaisaPlain(c.balancePaisa);
        updateLivePreview();
      }
    });
    $('formEntry').addEventListener('submit', handleEntrySubmit);
    $('btnToggleVoided').addEventListener('click', function () {
      state.wsShowVoided = !state.wsShowVoided;
      renderWorkspaceLedger();
    });
    $('btnWsWriteOff').addEventListener('click', function () {
      openWriteOffModal(state.wsClientId);
    });

    $('tabSearchName').addEventListener('input', renderTabSearchResults);
    $('tabSearchPhone').addEventListener('input', renderTabSearchResults);
    $('tabSearchResults').addEventListener('click', function (e) {
      const item = e.target.closest('[data-open-ro]');
      if (item) {
        state.roClientId = item.getAttribute('data-open-ro');
        setSearchSubview('readonly');
      }
    });
    $('btnBackFromReadonly').addEventListener('click', function () { setSearchSubview('list'); });
    $('roClientPhoneBtn').addEventListener('click', function () {
      const c = state.snapshot.clientsById[state.roClientId];
      if (c) dialPhone(c.phone);
    });
    $('btnRoPrint').addEventListener('click', function () { printClientStatement(state.roClientId); });
    $('btnRoJumpEdit').addEventListener('click', function () { openClientWorkspace(state.roClientId, 'ledger'); });

    $('pendingListContainer').addEventListener('click', function (e) {
      const card = e.target.closest('[data-pending-client]');
      if (card) openPendingActionSheet(card.getAttribute('data-pending-client'));
    });

    $('btnPaViewLedger').addEventListener('click', function () {
      const cid = state.pendingActionClientId;
      closeModal('modalPendingAction');
      openPendingLedgerOverlay(cid);
    });
    $('btnPaCall').addEventListener('click', function () {
      const c = state.snapshot.clientsById[state.pendingActionClientId];
      closeModal('modalPendingAction');
      if (c) dialPhone(c.phone);
    });
    $('btnPaWriteOff').addEventListener('click', function () {
      const cid = state.pendingActionClientId;
      closeModal('modalPendingAction');
      openWriteOffModal(cid);
    });
    $('btnPaClose').addEventListener('click', function () { closeModal('modalPendingAction'); });

    $('btnPlClose').addEventListener('click', function () { closeModal('modalPendingLedger'); });
    $('btnPlBack').addEventListener('click', function () { closeModal('modalPendingLedger'); });
    $('btnPlPrint').addEventListener('click', function () { printClientStatement(state.pendingLedgerClientId); });
    $('btnPlCall').addEventListener('click', function () {
      const c = state.snapshot.clientsById[state.pendingLedgerClientId];
      if (c) dialPhone(c.phone);
    });

    $('btnCeClose').addEventListener('click', function () { closeModal('modalConfirmEntry'); });
    $('btnCeCancel').addEventListener('click', function () { closeModal('modalConfirmEntry'); });
    $('btnCeConfirm').addEventListener('click', function () {
      const fn = state.pendingConfirmCallback;
      state.pendingConfirmCallback = null;
      closeModal('modalConfirmEntry');
      if (typeof fn === 'function') fn();
    });

    $('btnEdClose').addEventListener('click', function () { closeModal('modalEntryDetail'); });
    $('btnEdRequestUnlock').addEventListener('click', unlockEntryForEdit);
    $('btnEdCancelEdit').addEventListener('click', function () { closeModal('modalEntryDetail'); });
    $('edType').addEventListener('change', syncEditFormTypeVisibility);
    $('edEditForm').addEventListener('submit', handleEditEntrySubmit);
    $('btnEdRequestVoid').addEventListener('click', function () {
      $('edTitle').textContent = 'Void Entry';
      $('edLockedView').classList.add('hidden');
      $('edVoidView').classList.remove('hidden');
      $('edVoidReason').value = '';
    });
    $('btnEdCancelVoid').addEventListener('click', function () {
      $('edTitle').textContent = 'Entry Details (Locked)';
      $('edVoidView').classList.add('hidden');
      $('edLockedView').classList.remove('hidden');
    });
    $('btnEdConfirmVoid').addEventListener('click', handleConfirmVoid);

    $('btnEcClose').addEventListener('click', function () { closeModal('modalEditClient'); });
    $('btnEcUnlock').addEventListener('click', unlockClientForEdit);
    $('btnEcCancel').addEventListener('click', function () { closeModal('modalEditClient'); });
    $('ecForm').addEventListener('submit', handleEditClientSubmit);

    $('btnWoClose').addEventListener('click', function () { closeModal('modalWriteOff'); });
    $('btnWoCancel').addEventListener('click', function () { closeModal('modalWriteOff'); });
    $('btnWoConfirm').addEventListener('click', handleConfirmWriteOff);

    $('btnSetClose').addEventListener('click', function () { closeModal('modalSettings'); });
    $('btnSetSaveAndSync').addEventListener('click', function () {
      if (saveSettingsFromModal()) runInteractiveSync('signInAndSync', true);
    });
    $('btnSetRefresh').addEventListener('click', function () {
      if (saveSettingsFromModal()) runInteractiveSync('refreshFromDrive', true);
    });
    $('btnSetPush').addEventListener('click', function () {
      if (saveSettingsFromModal()) runInteractiveSync('pushLocalToDrive', true);
    });
    $('btnSetSignOut').addEventListener('click', function () {
      SYNC.signOut();
      renderSyncUI();
      showToast('Signed out from Google', '');
      openSettingsModal();
    });
    $('btnInstallPwa').addEventListener('click', async function () {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $('btnInstallPwa').classList.add('hidden');
    });

    document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) {
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    bindDigitsOnly($('ncPhone'), 12);
    bindDigitsOnly($('selSearchPhone'), 12);
    bindDigitsOnly($('tabSearchPhone'), 12);
    bindDigitsOnly($('ecPhone'), 12);
    bindDecimalOnly($('ncOpeningAmt'));
    bindDecimalOnly($('entryAmount'));
    bindDecimalOnly($('edAmount'));
    bindPlateInputs($('vehRto'), $('vehSeries'), $('vehNumber'));
    bindPlateInputs($('edVehRto'), $('edVehSeries'), $('edVehNumber'));
  }

  function registerPwa() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function (err) {
          console.warn('[PWA] SW registration skipped:', err);
        });
      });
    }
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      const btn = $('btnInstallPwa');
      if (btn) btn.classList.remove('hidden');
    });
  }

  function init() {
    populateStateSelect($('vehState'));
    populateStateSelect($('edVehState'));
    renderPaymentModeControls();
    setDateInputConstraints($('ncOpeningDate'), true);
    setDateInputConstraints($('entryDate'), true);
    bindEvents();
    registerPwa();
    refreshSnapshotAndRender();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
