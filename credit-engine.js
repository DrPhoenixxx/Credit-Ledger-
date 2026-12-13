/* ==========================================================================
   Credit Ledger v1.0 — Core Arithmetic, Aging & Sync Merge Engine
   100% pure integer-paisa math (zero floating-point drift, zero DOM deps)
   ========================================================================== */
(function (global) {
  'use strict';

  const MAX_AMOUNT_PAISA = 99999999999; // ₹99,99,99,999.99 safety cap
  const AGING_GREEN_MAX = 15;
  const AGING_AMBER_MAX = 30;
  const WRITEOFF_MIN_DAYS = 180;

  // Priority-ordered Indian RTO codes: KA default, Southern/Bordering next, then A-Z
  const INDIAN_STATE_CODES = Object.freeze([
    { code: 'KA', name: 'Karnataka' },
    { code: 'AP', name: 'Andhra Pradesh' },
    { code: 'TS', name: 'Telangana (TS)' },
    { code: 'TG', name: 'Telangana (TG)' },
    { code: 'TN', name: 'Tamil Nadu' },
    { code: 'KL', name: 'Kerala' },
    { code: 'MH', name: 'Maharashtra' },
    { code: 'GA', name: 'Goa' },
    { code: 'PY', name: 'Puducherry' },
    { code: 'AN', name: 'Andaman & Nicobar' },
    { code: 'AR', name: 'Arunachal Pradesh' },
    { code: 'AS', name: 'Assam' },
    { code: 'BR', name: 'Bihar' },
    { code: 'CG', name: 'Chhattisgarh' },
    { code: 'CH', name: 'Chandigarh' },
    { code: 'DD', name: 'Daman & Diu / DNH' },
    { code: 'DL', name: 'Delhi' },
    { code: 'DN', name: 'Dadra & Nagar Haveli' },
    { code: 'GJ', name: 'Gujarat' },
    { code: 'HP', name: 'Himachal Pradesh' },
    { code: 'HR', name: 'Haryana' },
    { code: 'JH', name: 'Jharkhand' },
    { code: 'JK', name: 'Jammu & Kashmir' },
    { code: 'LA', name: 'Ladakh' },
    { code: 'LD', name: 'Lakshadweep' },
    { code: 'ML', name: 'Meghalaya' },
    { code: 'MN', name: 'Manipur' },
    { code: 'MP', name: 'Madhya Pradesh' },
    { code: 'MZ', name: 'Mizoram' },
    { code: 'NL', name: 'Nagaland' },
    { code: 'OD', name: 'Odisha' },
    { code: 'PB', name: 'Punjab' },
    { code: 'RJ', name: 'Rajasthan' },
    { code: 'SK', name: 'Sikkim' },
    { code: 'TR', name: 'Tripura' },
    { code: 'UK', name: 'Uttarakhand' },
    { code: 'UP', name: 'Uttar Pradesh' },
    { code: 'WB', name: 'West Bengal' },
    { code: 'BH', name: 'Bharat Series' }
  ]);

  const PAYMENT_MODES = Object.freeze([
    { value: 'Cash', label: 'Cash', slug: 'cash' },
    { value: 'PhonePe', label: 'PhonePe', slug: 'phonepe' },
    { value: 'Paytm', label: 'Paytm', slug: 'paytm' },
    { value: 'GPay', label: 'GPay', slug: 'gpay' },
    { value: 'UPI', label: 'UPI', slug: 'upi' },
    { value: 'Bank Transfer', label: 'Bank Transfer', slug: 'bank' },
    { value: 'Cheque', label: 'Cheque', slug: 'cheque' },
    { value: 'DD', label: 'DD', slug: 'dd' },
    { value: 'BPCL Fleet', label: 'BPCL Fleet', slug: 'bpcl' },
    { value: 'Card/POS', label: 'Card / POS', slug: 'card' }
  ]);

  const VALID_TYPES = Object.freeze({
    OPENING: 'OPENING',
    CREDIT: 'CREDIT',
    PAYMENT: 'PAYMENT',
    WRITEOFF: 'WRITEOFF'
  });

  const TYPE_SORT_RANK = Object.freeze({
    OPENING: 0,
    CREDIT: 1,
    PAYMENT: 2,
    WRITEOFF: 3
  });

  const MONTH_SHORT = Object.freeze([
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ]);

  const INR_INT_FORMATTER = new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 0
  });

  // Monotonic counter so rapid same-second entries preserve exact creation order
  let _idSeq = 0;

  /* ------------------------------------------------------------------------
     1. Fixed-Point Integer Paisa Arithmetic
     ------------------------------------------------------------------------ */

  function parseRupeesToPaisa(raw, opts) {
    const allowZero = Boolean(opts && opts.allowZero);
    if (raw === null || raw === undefined) {
      return { ok: false, paisa: 0, error: 'Enter an amount.' };
    }
    const cleaned = String(raw).replace(/[₹,\s]/g, '').trim();
    if (!cleaned) {
      return { ok: false, paisa: 0, error: 'Enter an amount.' };
    }
    if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
      return { ok: false, paisa: 0, error: 'Use numbers only (up to 2 decimals).' };
    }
    const parts = cleaned.split('.');
    const rupeesPart = parts[0];
    const paisePart = (parts[1] || '').padEnd(2, '0');
    const paisa = parseInt(rupeesPart + paisePart, 10);

    if (!Number.isSafeInteger(paisa)) {
      return { ok: false, paisa: 0, error: 'Amount is too large.' };
    }
    if (!allowZero && paisa <= 0) {
      return { ok: false, paisa: 0, error: 'Amount must be greater than ₹0.' };
    }
    if (paisa > MAX_AMOUNT_PAISA) {
      return { ok: false, paisa: 0, error: 'Amount exceeds maximum limit.' };
    }
    return { ok: true, paisa: paisa };
  }

  function sheetValueToPaisa(val) {
    if (val === null || val === undefined || val === '') return 0;
    let str = typeof val === 'number'
      ? (Number.isFinite(val) ? val.toFixed(6) : '0')
      : String(val).replace(/[₹,\s]/g, '').trim();

    if (!str || str === '-') return 0;
    if (str.startsWith('-')) str = str.slice(1);
    if (!/^\d+(\.\d+)?$/.test(str)) return 0;

    const parts = str.split('.');
    const rupeesStr = parts[0] || '0';
    const frac = parts[1] || '';
    const d1 = frac[0] || '0';
    const d2 = frac[1] || '0';
    const d3 = frac[2] ? parseInt(frac[2], 10) : 0;

    let paisa = parseInt(rupeesStr + d1 + d2, 10);
    if (!Number.isSafeInteger(paisa)) return 0;
    if (d3 >= 5) paisa += 1; // exact integer half-up rounding
    return Math.min(paisa, MAX_AMOUNT_PAISA);
  }

  function formatPaisaPlain(paisa) {
    const safe = Math.trunc(Number(paisa) || 0);
    const sign = safe < 0 ? '-' : '';
    const abs = Math.abs(safe);
    const rupees = Math.trunc(abs / 100);
    const rem = String(abs % 100).padStart(2, '0');
    return sign + rupees + '.' + rem;
  }

  function formatPaisaIN(paisa, opts) {
    const options = opts || {};
    const safe = Math.trunc(Number(paisa) || 0);
    const abs = Math.abs(safe);
    const rupees = Math.trunc(abs / 100);
    const rem = abs % 100;
    const rupeeText = INR_INT_FORMATTER.format(rupees);
    const decText = (options.omitZeroDecimals && rem === 0)
      ? ''
      : '.' + String(rem).padStart(2, '0');

    let prefix = '';
    if (safe < 0) {
      prefix = '-';
    } else if (options.showSign && safe > 0) {
      prefix = '+';
    }
    const sym = options.symbol === false ? '' : '₹';
    return prefix + sym + rupeeText + decText;
  }

  function paisaToSheetNumber(paisa) {
    return Number(formatPaisaPlain(Math.abs(Math.trunc(Number(paisa) || 0))));
  }

  /* ------------------------------------------------------------------------
     2. Timezone-Safe Calendar & Date Utilities (Local Calendar Strings Only)
     ------------------------------------------------------------------------ */

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function getTodayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function getNowIsoLocal() {
    const d = new Date();
    return (
      d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) +
      '.' + String(d.getMilliseconds()).padStart(3, '0')
    );
  }

  function isValidDateStr(str) {
    if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
    const y = parseInt(str.slice(0, 4), 10);
    const m = parseInt(str.slice(5, 7), 10);
    const d = parseInt(str.slice(8, 10), 10);
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    );
  }

  function dateToDayIndex(str) {
    if (!isValidDateStr(str)) return 0;
    const y = parseInt(str.slice(0, 4), 10);
    const m = parseInt(str.slice(5, 7), 10);
    const d = parseInt(str.slice(8, 10), 10);
    return Math.trunc(Date.UTC(y, m - 1, d) / 86400000);
  }

  function daysBetween(startStr, endStr) {
    if (!isValidDateStr(startStr) || !isValidDateStr(endStr)) return 0;
    return Math.max(0, dateToDayIndex(endStr) - dateToDayIndex(startStr));
  }

  function formatDisplayDate(str) {
    if (!isValidDateStr(str)) return str || '';
    const y = str.slice(0, 4);
    const m = parseInt(str.slice(5, 7), 10) - 1;
    const d = str.slice(8, 10);
    return d + ' ' + MONTH_SHORT[m] + ' ' + y;
  }

  function formatShortDate(str) {
    if (!isValidDateStr(str)) return str || '';
    const m = parseInt(str.slice(5, 7), 10) - 1;
    const d = str.slice(8, 10);
    return d + ' ' + MONTH_SHORT[m];
  }

  function normalizeSheetDate(val) {
    if (typeof val === 'string') {
      const trimmed = val.trim().slice(0, 10);
      if (isValidDateStr(trimmed)) return trimmed;
    }
    if (typeof val === 'number' && Number.isFinite(val) && val > 25000 && val < 90000) {
      const utcMs = Date.UTC(1899, 11, 30) + Math.round(val) * 86400000;
      const dt = new Date(utcMs);
      return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
    }
    return getTodayStr();
  }

  /* ------------------------------------------------------------------------
     3. ID Generation, Phone & Vehicle Plate Normalization
     ------------------------------------------------------------------------ */

  function makeStamp() {
    const d = new Date();
    _idSeq = (_idSeq + 1) % 1000;
    const stamp =
      String(d.getFullYear()) +
      pad2(d.getMonth() + 1) +
      pad2(d.getDate()) +
      pad2(d.getHours()) +
      pad2(d.getMinutes()) +
      pad2(d.getSeconds());
    const seqStr = String(_idSeq).padStart(3, '0');
    const rand = Math.floor(Math.random() * 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
    return stamp + seqStr + '-' + rand;
  }

  function generateClientId() {
    return 'C-' + makeStamp();
  }

  function generateEntryId() {
    return 'E-' + makeStamp();
  }

  function normalizePhone(raw) {
    if (raw === null || raw === undefined) return '';
    let digits = String(raw).replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) {
      digits = digits.slice(2);
    } else if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    return digits;
  }

  function validatePhone(raw) {
    const cleaned = normalizePhone(raw);
    if (!cleaned) return { ok: true, value: '' };
    if (cleaned.length !== 10) {
      return { ok: false, value: cleaned, error: 'Phone number must be 10 digits (or leave blank).' };
    }
    return { ok: true, value: cleaned };
  }

  function validateVehicleParts(stateCode, rtoDigits, seriesLetters, numberDigits) {
    const st = String(stateCode || 'KA').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
    const rto = String(rtoDigits || '').replace(/\D/g, '').slice(0, 2);
    const ser = String(seriesLetters || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
    const num = String(numberDigits || '').replace(/\D/g, '').slice(0, 4);

    if (!rto && !ser && !num) {
      return { ok: true, value: '' };
    }
    if (st.length !== 2) {
      return { ok: false, value: '', error: 'Select a valid 2-letter State code.' };
    }
    if (rto.length !== 2) {
      return { ok: false, value: '', error: 'Enter 2-digit RTO code (e.g., 16).' };
    }
    if (num.length < 1 || num.length > 4) {
      return { ok: false, value: '', error: 'Enter vehicle number (1–4 digits).' };
    }
    const parts = [st, rto];
    if (ser) parts.push(ser);
    parts.push(num);
    return { ok: true, value: parts.join(' ') };
  }

  function normalizeVehicleString(raw) {
    if (!raw) return '';
    const compact = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!compact) return '';
    const m = compact.match(/^([A-Z]{2})(\d{2})([A-Z]{0,3})(\d{1,4})$/);
    if (!m) {
      return String(raw).toUpperCase().replace(/\s+/g, ' ').trim();
    }
    const parts = [m[1], m[2]];
    if (m[3]) parts.push(m[3]);
    parts.push(m[4]);
    return parts.join(' ');
  }

  function splitVehiclePlate(plate) {
    const empty = { state: 'KA', rto: '', series: '', number: '' };
    if (!plate) return empty;
    const compact = String(plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const m = compact.match(/^([A-Z]{2})(\d{2})([A-Z]{0,3})(\d{1,4})$/);
    if (!m) return empty;
    return { state: m[1], rto: m[2], series: m[3], number: m[4] };
  }

  function getPaymentModeInfo(modeStr) {
    const needle = String(modeStr || '').trim().toLowerCase();
    for (let i = 0; i < PAYMENT_MODES.length; i++) {
      const m = PAYMENT_MODES[i];
      if (m.value.toLowerCase() === needle || m.slug === needle) return m;
    }
    if (needle === 'bank') return PAYMENT_MODES[5];
    if (needle === 'phonepe' || needle === 'phone pe') return PAYMENT_MODES[1];
    if (needle === 'google pay' || needle === 'gpay') return PAYMENT_MODES[3];
    if (needle === 'card' || needle === 'pos') return PAYMENT_MODES[9];
    return { value: modeStr || 'Cash', label: modeStr || 'Cash', slug: 'cash' };
  }

  /* ------------------------------------------------------------------------
     4. Input Validators & Duplicate / Overpayment Safeguards
     ------------------------------------------------------------------------ */

  function validateCustomerInput(input) {
    const name = String((input && input.name) || '').replace(/\s+/g, ' ').trim();
    if (!name) {
      return { ok: false, error: 'Customer / Transport name is required.' };
    }
    const phoneRes = validatePhone(input.phone);
    if (!phoneRes.ok) {
      return { ok: false, error: phoneRes.error };
    }
    const village = String((input && input.village) || '').replace(/\s+/g, ' ').trim();
    const note = String((input && input.note) || '').replace(/\s+/g, ' ').trim();

    let openingPaisa = 0;
    let openingDate = getTodayStr();
    const rawOpening = String((input && input.openingAmount) || '').trim();
    if (rawOpening) {
      const amtRes = parseRupeesToPaisa(rawOpening);
      if (!amtRes.ok) {
        return { ok: false, error: 'Old Book Balance: ' + amtRes.error };
      }
      openingPaisa = amtRes.paisa;
      openingDate = String((input && input.openingDate) || getTodayStr()).trim();
      const today = getTodayStr();
      if (!isValidDateStr(openingDate)) {
        return { ok: false, error: 'Enter a valid Old Book Balance date.' };
      }
      if (openingDate > today) {
        return { ok: false, error: 'Old Book Balance date cannot be in the future.' };
      }
    }

    return {
      ok: true,
      data: {
        name: name,
        phone: phoneRes.value,
        village: village,
        note: note,
        openingPaisa: openingPaisa,
        openingDate: openingDate
      }
    };
  }

  function findDuplicateCustomer(clients, candidate, excludeClientId) {
    const nameLower = String(candidate.name || '').trim().toLowerCase();
    const villageLower = String(candidate.village || '').trim().toLowerCase();
    const phone = normalizePhone(candidate.phone);

    for (let i = 0; i < clients.length; i++) {
      const c = clients[i];
      if (excludeClientId && c.clientId === excludeClientId) continue;
      if (phone && c.phone && normalizePhone(c.phone) === phone) {
        return { type: 'phone', match: c, message: 'Phone number already belongs to "' + c.name + '".' };
      }
      if (
        nameLower &&
        String(c.name || '').trim().toLowerCase() === nameLower &&
        String(c.village || '').trim().toLowerCase() === villageLower
      ) {
        return { type: 'name', match: c, message: 'A customer named "' + c.name + '"' + (c.village ? ' (' + c.village + ')' : '') + ' already exists.' };
      }
    }
    return null;
  }

  function validateEntryInput(input, todayStr) {
    const today = todayStr || getTodayStr();
    const type = String((input && input.type) || '').toUpperCase();
    if (!VALID_TYPES[type]) {
      return { ok: false, error: 'Invalid transaction type.' };
    }

    const date = String((input && input.date) || '').trim();
    if (!isValidDateStr(date)) {
      return { ok: false, error: 'Select a valid date.' };
    }
    if (date > today) {
      return { ok: false, error: 'Future dates are not allowed.' };
    }

    const amtRes = parseRupeesToPaisa(input.amount);
    if (!amtRes.ok) {
      return { ok: false, error: amtRes.error };
    }

    let vehicleNo = '';
    let payMode = '';

    if (type === VALID_TYPES.CREDIT || type === VALID_TYPES.OPENING) {
      if (input.vehicleParts) {
        const vp = validateVehicleParts(
          input.vehicleParts.state,
          input.vehicleParts.rto,
          input.vehicleParts.series,
          input.vehicleParts.number
        );
        if (!vp.ok) return { ok: false, error: vp.error };
        vehicleNo = vp.value;
      } else if (input.vehicleNo) {
        vehicleNo = normalizeVehicleString(input.vehicleNo);
      }
    } else if (type === VALID_TYPES.PAYMENT) {
      payMode = getPaymentModeInfo(input.payMode || 'Cash').value;
    }

    const note = String((input && input.note) || '').replace(/\s+/g, ' ').trim();

    return {
      ok: true,
      data: {
        clientId: String(input.clientId || ''),
        date: date,
        type: type,
        amountPaisa: amtRes.paisa,
        vehicleNo: vehicleNo,
        payMode: payMode,
        note: note
      }
    };
  }

  function findDuplicateEntry(entries, candidate, excludeEntryId) {
    const candVehicle = normalizeVehicleString(candidate.vehicleNo || '');
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.status === 'VOID') continue;
      if (excludeEntryId && e.entryId === excludeEntryId) continue;
      if (
        e.clientId === candidate.clientId &&
        e.date === candidate.date &&
        e.type === candidate.type &&
        e.amountPaisa === candidate.amountPaisa &&
        normalizeVehicleString(e.vehicleNo || '') === candVehicle
      ) {
        return e;
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------------
     5. Core Single-Snapshot Accounting Engine (Drives All 4 Tabs)
     ------------------------------------------------------------------------ */

  function signedImpactPaisa(entry) {
    if (!entry || entry.status === 'VOID') return 0;
    const amt = Math.abs(Math.trunc(Number(entry.amountPaisa) || 0));
    if (entry.type === VALID_TYPES.OPENING || entry.type === VALID_TYPES.CREDIT) {
      return amt;
    }
    if (entry.type === VALID_TYPES.PAYMENT || entry.type === VALID_TYPES.WRITEOFF) {
      return -amt;
    }
    return 0;
  }

  function compareEntriesChronological(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const ra = TYPE_SORT_RANK[a.type] !== undefined ? TYPE_SORT_RANK[a.type] : 9;
    const rb = TYPE_SORT_RANK[b.type] !== undefined ? TYPE_SORT_RANK[b.type] : 9;
    if (ra !== rb) return ra - rb;
    if (a.entryId !== b.entryId) return a.entryId < b.entryId ? -1 : 1;
    return 0;
  }

  function computeLedgerSnapshot(rawClients, rawEntries, todayOverride) {
    const todayStr = (todayOverride && isValidDateStr(todayOverride))
      ? todayOverride
      : getTodayStr();

    const clients = Array.isArray(rawClients) ? rawClients : [];
    const entries = Array.isArray(rawEntries) ? rawEntries : [];

    const clientMap = Object.create(null);
    for (let i = 0; i < clients.length; i++) {
      const c = clients[i];
      if (!c || !c.clientId) continue;
      clientMap[c.clientId] = {
        clientId: String(c.clientId),
        name: String(c.name || 'Unnamed Client').trim(),
        village: String(c.village || '').trim(),
        phone: normalizePhone(c.phone || ''),
        note: String(c.note || '').trim(),
        status: String(c.status || 'ACTIVE').toUpperCase(),
        updatedAt: String(c.updatedAt || ''),
        rows: [],
        voidedRows: [],
        savedVehicles: [],
        totalCreditPaisa: 0,
        totalPaidPaisa: 0,
        totalWriteOffPaisa: 0,
        balancePaisa: 0,
        activeEntryCount: 0,
        lastEntryDate: '',
        lastEntryId: '',
        lastPaymentDate: '',
        agingDays: 0,
        agingZone: 'settled',
        agingLabel: 'Settled',
        canWriteOff: false
      };
    }

    const activeEntriesAll = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e || !e.entryId || !e.clientId) continue;

      if (!clientMap[e.clientId]) {
        clientMap[e.clientId] = {
          clientId: String(e.clientId),
          name: String(e.clientName || 'Unknown Client').trim(),
          village: '',
          phone: '',
          note: '',
          status: 'ACTIVE',
          updatedAt: String(e.updatedAt || ''),
          rows: [],
          voidedRows: [],
          savedVehicles: [],
          totalCreditPaisa: 0,
          totalPaidPaisa: 0,
          totalWriteOffPaisa: 0,
          balancePaisa: 0,
          activeEntryCount: 0,
          lastEntryDate: '',
          lastEntryId: '',
          lastPaymentDate: '',
          agingDays: 0,
          agingZone: 'settled',
          agingLabel: 'Settled',
          canWriteOff: false
        };
      }

      const normEntry = {
        entryId: String(e.entryId),
        clientId: String(e.clientId),
        clientName: clientMap[e.clientId].name,
        date: isValidDateStr(e.date) ? e.date : normalizeSheetDate(e.date),
        type: VALID_TYPES[String(e.type || '').toUpperCase()] || VALID_TYPES.CREDIT,
        amountPaisa: Math.abs(Math.trunc(Number(e.amountPaisa) || 0)),
        vehicleNo: normalizeVehicleString(e.vehicleNo || ''),
        payMode: e.payMode ? getPaymentModeInfo(e.payMode).value : '',
        note: String(e.note || '').trim(),
        status: String(e.status || 'ACTIVE').toUpperCase() === 'VOID' ? 'VOID' : 'ACTIVE',
        updatedAt: String(e.updatedAt || ''),
        runningPaisa: 0,
        settledZero: false
      };

      if (normEntry.status === 'VOID') {
        clientMap[e.clientId].voidedRows.push(normEntry);
      } else {
        clientMap[e.clientId].rows.push(normEntry);
        activeEntriesAll.push(normEntry);
      }
    }

    const clientList = [];
    const pendingList = [];

    let grandPendingPaisa = 0;
    let pendingClientCount = 0;
    let grandAdvancePaisa = 0;
    let advanceClientCount = 0;
    let grandCreditPaisa = 0;
    let creditClientCount = 0;
    let grandPaidPaisa = 0;
    let paidClientCount = 0;
    let grandWriteOffPaisa = 0;
    let writeOffClientCount = 0;

    const zones = {
      green: { count: 0, paisa: 0 },
      amber: { count: 0, paisa: 0 },
      red: { count: 0, paisa: 0 }
    };

    const clientIds = Object.keys(clientMap);
    for (let i = 0; i < clientIds.length; i++) {
      const c = clientMap[clientIds[i]];
      c.rows.sort(compareEntriesChronological);
      c.voidedRows.sort(compareEntriesChronological);

      const vehicleFreq = Object.create(null);
      let running = 0;
      let lastZeroIdx = -1;

      for (let j = 0; j < c.rows.length; j++) {
        const row = c.rows[j];
        const prevRunning = running;
        const delta = signedImpactPaisa(row);
        running += delta;
        row.runningPaisa = running;
        row.settledZero = (prevRunning !== 0 && running === 0);

        if (row.type === VALID_TYPES.OPENING || row.type === VALID_TYPES.CREDIT) {
          c.totalCreditPaisa += row.amountPaisa;
        } else if (row.type === VALID_TYPES.PAYMENT) {
          c.totalPaidPaisa += row.amountPaisa;
          c.lastPaymentDate = row.date;
        } else if (row.type === VALID_TYPES.WRITEOFF) {
          c.totalWriteOffPaisa += row.amountPaisa;
        }

        if (row.vehicleNo) {
          vehicleFreq[row.vehicleNo] = (vehicleFreq[row.vehicleNo] || 0) + 1;
        }
        if (running <= 0) {
          lastZeroIdx = j;
        }
      }

      c.balancePaisa = running;
      c.activeEntryCount = c.rows.length;
      if (c.rows.length > 0) {
        const lastRow = c.rows[c.rows.length - 1];
        c.lastEntryDate = lastRow.date;
        c.lastEntryId = lastRow.entryId;
      }

      c.savedVehicles = Object.keys(vehicleFreq).sort(function (a, b) {
        if (vehicleFreq[b] !== vehicleFreq[a]) return vehicleFreq[b] - vehicleFreq[a];
        return a < b ? -1 : 1;
      });

      if (c.balancePaisa > 0) {
        const cycleRows = c.rows.slice(lastZeroIdx + 1);
        let cycleLastPayDate = '';
        let cycleStartDate = cycleRows.length > 0 ? cycleRows[0].date : todayStr;

        for (let k = 0; k < cycleRows.length; k++) {
          if (cycleRows[k].type === VALID_TYPES.PAYMENT) {
            cycleLastPayDate = cycleRows[k].date;
          }
        }

        const anchorDate = cycleLastPayDate || cycleStartDate;
        const days = daysBetween(anchorDate, todayStr);
        c.agingDays = days;

        if (cycleLastPayDate) {
          c.agingLabel = days === 0 ? 'Paid today' : ('Last paid ' + days + 'd ago');
        } else {
          c.agingLabel = days === 0 ? 'Added today' : ('Pending ' + days + 'd');
        }

        if (days <= AGING_GREEN_MAX) {
          c.agingZone = 'green';
          zones.green.count += 1;
          zones.green.paisa += c.balancePaisa;
        } else if (days <= AGING_AMBER_MAX) {
          c.agingZone = 'amber';
          zones.amber.count += 1;
          zones.amber.paisa += c.balancePaisa;
        } else {
          c.agingZone = 'red';
          zones.red.count += 1;
          zones.red.paisa += c.balancePaisa;
        }

        c.canWriteOff = (days >= WRITEOFF_MIN_DAYS);

        grandPendingPaisa += c.balancePaisa;
        pendingClientCount += 1;
        pendingList.push(c);
      } else if (c.balancePaisa < 0) {
        c.agingZone = 'advance';
        c.agingDays = 0;
        c.agingLabel = 'Advance balance';
        grandAdvancePaisa += Math.abs(c.balancePaisa);
        advanceClientCount += 1;
      } else {
        c.agingZone = 'settled';
        c.agingDays = 0;
        c.agingLabel = c.activeEntryCount > 0 ? 'Settled ₹0' : 'New account';
      }

      if (c.totalCreditPaisa > 0) {
        grandCreditPaisa += c.totalCreditPaisa;
        creditClientCount += 1;
      }
      if (c.totalPaidPaisa > 0) {
        grandPaidPaisa += c.totalPaidPaisa;
        paidClientCount += 1;
      }
      if (c.totalWriteOffPaisa > 0) {
        grandWriteOffPaisa += c.totalWriteOffPaisa;
        writeOffClientCount += 1;
      }

      clientList.push(c);
    }

    pendingList.sort(function (a, b) {
      if (b.balancePaisa !== a.balancePaisa) return b.balancePaisa - a.balancePaisa;
      if (b.agingDays !== a.agingDays) return b.agingDays - a.agingDays;
      return a.name.localeCompare(b.name);
    });

    clientList.sort(function (a, b) {
      return a.name.localeCompare(b.name);
    });

    const recentEntries = activeEntriesAll.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date > b.date ? -1 : 1;
      if (a.entryId !== b.entryId) return a.entryId > b.entryId ? -1 : 1;
      return 0;
    }).slice(0, 10);

    const mostUsedClients = clientList
      .filter(function (c) { return c.activeEntryCount > 0; })
      .sort(function (a, b) {
        if (b.activeEntryCount !== a.activeEntryCount) return b.activeEntryCount - a.activeEntryCount;
        if (b.lastEntryDate !== a.lastEntryDate) return b.lastEntryDate > a.lastEntryDate ? 1 : -1;
        return b.balancePaisa - a.balancePaisa;
      })
      .slice(0, 8);

    let recoveryPct = 0;
    if (grandCreditPaisa > 0) {
      recoveryPct = Math.min(100, Math.round((grandPaidPaisa * 100) / grandCreditPaisa));
    }

    const summary = {
      grandPendingPaisa: grandPendingPaisa,
      pendingClientCount: pendingClientCount,
      grandAdvancePaisa: grandAdvancePaisa,
      advanceClientCount: advanceClientCount,
      grandCreditPaisa: grandCreditPaisa,
      creditClientCount: creditClientCount,
      grandPaidPaisa: grandPaidPaisa,
      paidClientCount: paidClientCount,
      grandWriteOffPaisa: grandWriteOffPaisa,
      writeOffClientCount: writeOffClientCount,
      totalClients: clientList.length,
      totalActiveEntries: activeEntriesAll.length,
      recoveryPct: recoveryPct,
      zones: zones
    };

    const snapshot = {
      todayStr: todayStr,
      clientsById: clientMap,
      clients: clientList,
      pendingList: pendingList,
      recentEntries: recentEntries,
      mostUsedClients: mostUsedClients,
      summary: summary,
      invariantsOk: true
    };

    snapshot.invariantsOk = verifyInvariants(snapshot);
    return snapshot;
  }

  function verifyInvariants(snapshot) {
    const s = snapshot.summary;
    const lhs = s.grandPendingPaisa - s.grandAdvancePaisa;
    const rhs = s.grandCreditPaisa - s.grandPaidPaisa - s.grandWriteOffPaisa;
    const zonePaisaSum = s.zones.green.paisa + s.zones.amber.paisa + s.zones.red.paisa;
    const zoneCountSum = s.zones.green.count + s.zones.amber.count + s.zones.red.count;

    return (
      lhs === rhs &&
      zonePaisaSum === s.grandPendingPaisa &&
      zoneCountSum === s.pendingClientCount
    );
  }

  /* ------------------------------------------------------------------------
     6. Deterministic Zero-Conflict Two-Phone Merge Engine
     ------------------------------------------------------------------------ */

  function pickNewerRecord(a, b) {
    const ta = String((a && a.updatedAt) || '');
    const tb = String((b && b.updatedAt) || '');
    if (tb > ta) return b;
    return a;
  }

  function mergeClients(localClients, remoteClients) {
    const map = Object.create(null);
    const local = Array.isArray(localClients) ? localClients : [];
    const remote = Array.isArray(remoteClients) ? remoteClients : [];

    for (let i = 0; i < remote.length; i++) {
      const r = remote[i];
      if (r && r.clientId) map[r.clientId] = Object.assign({}, r);
    }
    for (let i = 0; i < local.length; i++) {
      const l = local[i];
      if (!l || !l.clientId) continue;
      if (!map[l.clientId]) {
        map[l.clientId] = Object.assign({}, l);
      } else {
        map[l.clientId] = Object.assign({}, pickNewerRecord(map[l.clientId], l));
      }
    }

    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
      return a.clientId < b.clientId ? -1 : 1;
    });
  }

  function mergeEntries(localEntries, remoteEntries) {
    const map = Object.create(null);
    const local = Array.isArray(localEntries) ? localEntries : [];
    const remote = Array.isArray(remoteEntries) ? remoteEntries : [];

    for (let i = 0; i < remote.length; i++) {
      const r = remote[i];
      if (r && r.entryId) map[r.entryId] = Object.assign({}, r);
    }
    for (let i = 0; i < local.length; i++) {
      const l = local[i];
      if (!l || !l.entryId) continue;
      if (!map[l.entryId]) {
        map[l.entryId] = Object.assign({}, l);
      } else {
        map[l.entryId] = Object.assign({}, pickNewerRecord(map[l.entryId], l));
      }
    }

    return Object.keys(map).map(function (k) { return map[k]; }).sort(compareEntriesChronological);
  }

  const CreditEngine = Object.freeze({
    MAX_AMOUNT_PAISA: MAX_AMOUNT_PAISA,
    AGING_GREEN_MAX: AGING_GREEN_MAX,
    AGING_AMBER_MAX: AGING_AMBER_MAX,
    WRITEOFF_MIN_DAYS: WRITEOFF_MIN_DAYS,
    INDIAN_STATE_CODES: INDIAN_STATE_CODES,
    PAYMENT_MODES: PAYMENT_MODES,
    VALID_TYPES: VALID_TYPES,

    parseRupeesToPaisa: parseRupeesToPaisa,
    sheetValueToPaisa: sheetValueToPaisa,
    formatPaisaPlain: formatPaisaPlain,
    formatPaisaIN: formatPaisaIN,
    paisaToSheetNumber: paisaToSheetNumber,

    getTodayStr: getTodayStr,
    getNowIsoLocal: getNowIsoLocal,
    isValidDateStr: isValidDateStr,
    dateToDayIndex: dateToDayIndex,
    daysBetween: daysBetween,
    formatDisplayDate: formatDisplayDate,
    formatShortDate: formatShortDate,
    normalizeSheetDate: normalizeSheetDate,

    generateClientId: generateClientId,
    generateEntryId: generateEntryId,
    normalizePhone: normalizePhone,
    validatePhone: validatePhone,
    validateVehicleParts: validateVehicleParts,
    normalizeVehicleString: normalizeVehicleString,
    splitVehiclePlate: splitVehiclePlate,
    getPaymentModeInfo: getPaymentModeInfo,

    validateCustomerInput: validateCustomerInput,
    findDuplicateCustomer: findDuplicateCustomer,
    validateEntryInput: validateEntryInput,
    findDuplicateEntry: findDuplicateEntry,
    signedImpactPaisa: signedImpactPaisa,

    computeLedgerSnapshot: computeLedgerSnapshot,
    verifyInvariants: verifyInvariants,
    mergeClients: mergeClients,
    mergeEntries: mergeEntries
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CreditEngine;
  } else {
    global.CreditEngine = CreditEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
