/* ==========================================================================
   LME Metals Desk — Application Logic & Pure SVG Data Visualization Engine
   Fetches ./data/lme-prices.json at runtime. Zero synthetic/mock prices.
   ========================================================================== */

(function () {
  'use strict';

  const DATA_URL = './data/lme-prices.json';
  const STORAGE_THEME = 'lme-desk-theme-v2';
  const STORAGE_UNIT = 'lme-desk-unit';
  const STORAGE_CCY = 'lme-desk-currency';
  const FX_URL = 'https://api.frankfurter.dev/v1/latest?from=USD&to=INR';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Exact weight conversion factors
  const CONV = {
    metricTon: { t: 1, lb: 2204.62262, kg: 1000 },
    shortTon: { t: 1, lb: 2000, kg: 907.18474 },
  };

  const state = {
    data: null,
    metalsById: new Map(),
    group: 'all',
    search: '',
    unit: readStorage(STORAGE_UNIT) === 'lb' || readStorage(STORAGE_UNIT) === 'kg'
      ? readStorage(STORAGE_UNIT)
      : 't',
    currency: readStorage(STORAGE_CCY) === 'USD' ? 'USD' : 'INR',
    fxRate: null,
    fxDate: null,
    fxSource: null,
    sortKey: 'default',
    sortDir: 'asc',
    selectedId: null,
    timeframe: 'ALL',
    showThreeMonth: true,
    showStockBars: true,
    showCurveRange: true,
    compareId: '',
    theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
    activeChartCtx: null,
    activePointIndex: -1,
  };

  const dom = {};

  function cacheDom() {
    dom.fxStrip = document.getElementById('fx-strip');
    dom.metaTradeDate = document.getElementById('meta-trade-date');
    dom.metaFetchedIst = document.getElementById('meta-fetched-ist');
    dom.metaFetchedUtc = document.getElementById('meta-fetched-utc');
    dom.themeToggle = document.getElementById('theme-toggle');
    dom.themeToggleLabel = document.getElementById('theme-toggle-label');
    dom.liveRegion = document.getElementById('live-region');
    dom.appError = document.getElementById('app-error');
    dom.appErrorMessage = document.getElementById('app-error-message');
    dom.retryFetchBtn = document.getElementById('retry-fetch-btn');
    dom.kpiBand = document.getElementById('kpi-band');
    dom.groupTabs = document.getElementById('group-tabs');
    dom.countAll = document.getElementById('count-all');
    dom.countNonFerrous = document.getElementById('count-non-ferrous');
    dom.countFerrous = document.getElementById('count-ferrous');
    dom.searchInput = document.getElementById('search-input');
    dom.searchClear = document.getElementById('search-clear');
    dom.unitToggle = document.getElementById('unit-toggle');
    dom.tableStatus = document.getElementById('table-status');
    dom.resetSortBtn = document.getElementById('reset-sort-btn');
    dom.metalsThead = document.getElementById('metals-thead');
    dom.metalsTbody = document.getElementById('metals-tbody');
    dom.emptyFilterState = document.getElementById('empty-filter-state');
    dom.clearFiltersBtn = document.getElementById('clear-filters-btn');
    dom.unitFootnote = document.getElementById('unit-footnote');
    dom.detailPanel = document.getElementById('detail-panel');
    dom.footerSources = document.getElementById('footer-sources');
    dom.footerUpdated = document.getElementById('footer-updated');
  }

  /* --------------------------------------------------------------------------
     Utilities (Storage, Escaping, Dates, Units, Formatting)
     -------------------------------------------------------------------------- */

  function readStorage(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStorage(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch {
      /* ignore quota/private-mode errors */
    }
  }

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url) {
    if (!url || typeof url !== 'string') return '#';
    try {
      const parsed = new URL(url, window.location.href);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch {
      return '#';
    }
    return '#';
  }

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function announce(msg) {
    if (!dom.liveRegion) return;
    dom.liveRegion.textContent = '';
    window.setTimeout(() => {
      dom.liveRegion.textContent = msg;
    }, 30);
  }

  function parseIsoDate(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return null;
    const parts = dateStr.slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
    return { y: parts[0], m: parts[1], d: parts[2] };
  }

  function isoToEpochDay(dateStr) {
    const p = parseIsoDate(dateStr);
    if (!p) return 0;
    return Math.floor(Date.UTC(p.y, p.m - 1, p.d) / 86400000);
  }

  function fmtDateShort(dateStr) {
    const p = parseIsoDate(dateStr);
    if (!p) return dateStr || '—';
    return `${p.d} ${MONTHS[p.m - 1]} ${p.y}`;
  }

  function fmtDateCompact(dateStr) {
    const p = parseIsoDate(dateStr);
    if (!p) return dateStr || '—';
    return `${p.d} ${MONTHS[p.m - 1]}`;
  }

  function fmtUtcStamp(isoStr) {
    if (!isoStr || typeof isoStr !== 'string') return '—';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    const day = d.getUTCDate();
    const mon = MONTHS[d.getUTCMonth()];
    const yr = d.getUTCFullYear();
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${day} ${mon} ${yr} ${hh}:${mm} UTC`;
  }


  function isInr() {
    return state.currency === 'INR' && isNum(state.fxRate) && state.fxRate > 0;
  }

  function currencyRate() {
    return isInr() ? state.fxRate : 1;
  }

  function ccySymbol() {
    return isInr() ? '\u20b9' : '$';
  }

  function ccyLocale() {
    return isInr() ? 'en-IN' : 'en-US';
  }

  function ccyCode() {
    return isInr() ? 'INR' : 'USD';
  }

  function getUnitMeta(metal, unit = state.unit) {
    const isShortTon = metal && metal.convertibleWeight === false;
    if (unit === 'lb') {
      return {
        divisor: isShortTon ? CONV.shortTon.lb : CONV.metricTon.lb,
        short: ccySymbol() + '/lb',
        full: ccyCode() + '/lb',
        decimals: 4,
        isNativeFallback: false,
      };
    }
    if (unit === 'kg') {
      return {
        divisor: isShortTon ? CONV.shortTon.kg : CONV.metricTon.kg,
        short: ccySymbol() + '/kg',
        full: ccyCode() + '/kg',
        decimals: 3,
        isNativeFallback: false,
      };
    }
    return {
      divisor: 1,
      short: ccySymbol() + (isShortTon ? '/st' : '/t'),
      full: ccyCode() + (isShortTon ? '/st' : '/t'),
      decimals: 2,
      isNativeFallback: Boolean(isShortTon),
    };
  }

  function convertVal(val, metal, unit = state.unit) {
    if (!isNum(val)) return null;
    const meta = getUnitMeta(metal, unit);
    return (val / meta.divisor) * currencyRate();
  }

  function fmtPrice(val, metal, options = {}) {
    if (!isNum(val)) return '—';
    const unit = options.unit || state.unit;
    const meta = getUnitMeta(metal, unit);
    const converted = (val / meta.divisor) * currencyRate();
    const dec = options.decimals !== undefined ? options.decimals : meta.decimals;
    const formatted = converted.toLocaleString(ccyLocale(), {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
    });
    return options.symbol === false ? formatted : `${ccySymbol()}${formatted}`;
  }

  function fmtSignedPrice(val, metal, options = {}) {
    if (!isNum(val)) return '—';
    const unit = options.unit || state.unit;
    const meta = getUnitMeta(metal, unit);
    const converted = (val / meta.divisor) * currencyRate();
    const dec = options.decimals !== undefined ? options.decimals : meta.decimals;
    const roundedZero = Math.abs(converted) < Math.pow(10, -(dec + 1)) ? 0 : converted;
    const sign = roundedZero > 0 ? '+' : roundedZero < 0 ? '−' : '';
    const absStr = Math.abs(roundedZero).toLocaleString(ccyLocale(), {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
    });
    if (options.symbol === false) return `${sign}${absStr}`;
    return `${sign}${ccySymbol()}${absStr}`;
  }

  function fmtPct(val, includePlus = true) {
    if (!isNum(val)) return '—';
    const sign = val > 0 && includePlus ? '+' : val < 0 ? '−' : '';
    return `${sign}${Math.abs(val).toFixed(2)}%`;
  }

  function fmtStock(val) {
    if (!isNum(val)) return '—';
    return Math.round(val).toLocaleString('en-US');
  }

  function fmtSignedStock(val) {
    if (!isNum(val)) return '—';
    const sign = val > 0 ? '+' : val < 0 ? '−' : '';
    return `${sign}${Math.abs(Math.round(val)).toLocaleString('en-US')}`;
  }

  function signClass(val) {
    if (!isNum(val) || val === 0) return 'is-flat';
    return val > 0 ? 'is-pos' : 'is-neg';
  }

  function structureKey(metal) {
    const s = String(metal?.structure || '').toLowerCase();
    if (s === 'contango') return 'contango';
    if (s === 'backwardation') return 'backwardation';
    if (s === 'flat') return 'flat';
    if (isNum(metal?.spread)) {
      if (metal.spread > 0) return 'contango';
      if (metal.spread < 0) return 'backwardation';
    }
    return 'flat';
  }

  function structureLabel(metal) {
    const k = structureKey(metal);
    return k === 'contango' ? 'Contango' : k === 'backwardation' ? 'Backwardation' : 'Flat';
  }

  function getSortedHistory(metal) {
    if (!metal || !Array.isArray(metal.history)) return [];
    return [...metal.history]
      .filter((pt) => pt && pt.date && (isNum(pt.cash) || isNum(pt.threeMonth)))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  function getSortedCurve(metal) {
    if (!metal || !Array.isArray(metal.forwardCurve)) return [];
    return [...metal.forwardCurve]
      .filter((pt) => pt && isNum(pt.price))
      .sort((a, b) => String(a.expiration || a.label || '').localeCompare(String(b.expiration || b.label || '')));
  }

  function hasHistory(metal) {
    return Boolean(metal && metal.historyAvailable && getSortedHistory(metal).length >= 2);
  }

  function hasCurve(metal) {
    return Boolean(metal && !hasHistory(metal) && getSortedCurve(metal).length >= 2);
  }

  function filterHistoryByTimeframe(history, tf) {
    if (!history.length || tf === 'ALL') return history;
    const lastDay = isoToEpochDay(history[history.length - 1].date);
    const windowDays = tf === '1M' ? 31 : tf === '3M' ? 92 : 99999;
    const sliced = history.filter((pt) => (lastDay - isoToEpochDay(pt.date)) <= windowDays);
    return sliced.length >= 2 ? sliced : history;
  }

  function svgEl(tag, attrs = {}, parent = null) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined) el.setAttribute(k, String(v));
    }
    if (parent) parent.appendChild(el);
    return el;
  }

  function externalIconSvg(size = 12) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7"></path><path d="M8 7h9v9"></path></svg>`;
  }

  /* --------------------------------------------------------------------------
     Theme Management
     -------------------------------------------------------------------------- */

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    writeStorage(STORAGE_THEME, state.theme);
    const isDark = state.theme === 'dark';
    dom.themeToggle.setAttribute('aria-pressed', String(isDark));
    dom.themeToggle.setAttribute('aria-label', isDark ? 'Switch to editorial light theme' : 'Switch to dark terminal theme');
    dom.themeToggleLabel.textContent = isDark ? 'Editorial Light' : 'Desk Dark';
  }

  /* --------------------------------------------------------------------------
     Data Loading
     -------------------------------------------------------------------------- */

  async function loadData(opts = {}) {
    const silent = !!opts.silent;
    dom.appError.hidden = true;
    try {
      const res = await fetch(DATA_URL + '?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${res.statusText})`);
      }
      const json = await res.json();
      if (!json || !Array.isArray(json.metals) || json.metals.length === 0) {
        throw new Error('Dataset contains no metal contracts.');
      }

      state.data = json;
      state.metalsById = new Map(json.metals.map((m) => [m.id, m]));
      applyIntraday(json);
      if (json.fx && isNum(json.fx.usd_inr) && !state.fxLive) {
        state.fxRate = json.fx.usd_inr;
        state.fxDate = json.fx.date || null;
        state.fxSource = json.fx.source || null;
        state.fxUrl = json.fx.sourceUrl || null;
      }
      if (state.currency === 'INR' && !isNum(state.fxRate)) state.currency = 'USD';

      // Default selection: Copper if present, otherwise first contract
      if (!state.selectedId || !state.metalsById.has(state.selectedId)) {
        state.selectedId = state.metalsById.has('copper') ? 'copper' : json.metals[0].id;
      }

      // Sync default unit UI
      syncUnitButtons();
      renderAll();
      return true;
    } catch (err) {
      if (silent && state.data) {
        return false;
      }
      dom.appError.hidden = false;
      dom.appErrorMessage.innerHTML = `Could not fetch <code>${esc(DATA_URL)}</code> (${esc(err.message)}). If opening locally, serve this directory with a local HTTP server (e.g., <code>python3 -m http.server</code>) and ensure <code>./data/lme-prices.json</code> is present.`;
      dom.kpiBand.innerHTML = '';
      dom.metalsTbody.innerHTML = '';
      dom.tableStatus.textContent = 'Dataset unavailable';
      dom.detailPanel.innerHTML = '<div class="settlement-note">Waiting for verified LME dataset. Click <strong>Retry Load</strong> above once available.</div>';
    }
  }

  function syncCurrencyUi() {
    const code = ccyCode();
    document.querySelectorAll('#unit-toggle .unit-btn').forEach((btn) => {
      btn.textContent = code + '/' + btn.dataset.unit;
    });
    const ct = document.getElementById('currency-toggle');
    if (ct) {
      ct.querySelectorAll('.unit-btn').forEach((btn) => {
        const active = btn.dataset.currency === state.currency;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    const pill = document.getElementById('fx-pill');
    if (pill) {
      if (isNum(state.fxRate)) {
        pill.innerHTML = '1 USD = \u20b9' + state.fxRate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + '<span class="fx-pill__meta">' + esc(state.fxSource || '') + (state.fxDate ? ' \u00b7 ' + esc(state.fxDate) : '') + '</span>';
        if (state.fxUrl) pill.href = state.fxUrl;
      } else {
        pill.textContent = 'USD/INR unavailable';
      }
    }
  }

  function syncUnitButtons() {
    syncCurrencyUi();
    const buttons = dom.unitToggle.querySelectorAll('.unit-btn');
    buttons.forEach((btn) => {
      const active = btn.dataset.unit === state.unit;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  /* --------------------------------------------------------------------------
     Master Render Cycle
     -------------------------------------------------------------------------- */

  function renderAll() {
    renderAllCore();
    injectIntraday();
  }

  function renderAllCore() {
    if (!state.data) return;
    renderHeaderMeta();
    renderCounts();
    renderKpiBand();
    renderTable();
    renderDetailPanel(false);
    renderFooter();
  }

  function renderHeaderMeta() {
    const { fx, latestOfficialTradeDate, fetchedAtIst, fetchedAtUtc } = state.data;

    // G4 FX strip
    const order = ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCNY'];
    const labels = { EURUSD: 'EUR/USD', GBPUSD: 'GBP/USD', USDJPY: 'USD/JPY', USDCNY: 'USD/CNY' };
    const isPair = (k) => fx[k] && typeof fx[k] === 'object' && isNum(fx[k].last);
    const fxKeys = fx ? order.filter(isPair).concat(Object.keys(fx).filter((k) => !order.includes(k) && isPair(k))) : [];

    if (fxKeys.length) {
      const items = fxKeys.map((key) => {
        const q = fx[key];
        const dec = key.includes('JPY') ? 2 : 4;
        const rateStr = isNum(q.last) ? q.last.toFixed(dec) : '—';
        const chgStr = isNum(q.changePct) ? fmtPct(q.changePct) : '—';
        const cls = signClass(q.changePct);
        const bidAsk = isNum(q.bid) && isNum(q.ask)
          ? `Bid ${q.bid.toFixed(dec)} / Ask ${q.ask.toFixed(dec)}`
          : '';
        return `<span class="fx-pair" title="${esc(labels[key] || key)} ${esc(bidAsk)}">
          <span class="fx-pair__code">${esc(labels[key] || key)}</span>
          <span class="fx-pair__rate">${esc(rateStr)}</span>
          <span class="fx-pair__chg ${cls}">${esc(chgStr)}</span>
        </span>`;
      }).join('');
      dom.fxStrip.innerHTML = `<span class="fx-strip__label">G4 FX</span>${items}`;
    } else {
      dom.fxStrip.innerHTML = '<span class="fx-strip__label">G4 FX</span><span class="fx-skeleton">Unavailable</span>';
    }

    dom.metaTradeDate.textContent = fmtDateShort(latestOfficialTradeDate);
    dom.metaFetchedIst.textContent = fetchedAtIst || '—';
    dom.metaFetchedUtc.textContent = fmtUtcStamp(fetchedAtUtc);
    dom.footerUpdated.textContent = `${fetchedAtIst || '—'}  ·  ${fmtUtcStamp(fetchedAtUtc)}`;
  }

  function renderCounts() {
    const metals = state.data.metals;
    const nf = metals.filter((m) => m.group === 'non-ferrous').length;
    const fe = metals.filter((m) => m.group === 'ferrous').length;
    dom.countAll.textContent = metals.length;
    dom.countNonFerrous.textContent = nf;
    dom.countFerrous.textContent = fe;

    dom.groupTabs.querySelectorAll('.group-tab').forEach((tab) => {
      const active = tab.dataset.group === state.group;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });
  }

  /* --------------------------------------------------------------------------
     Executive KPI Summary Band
     -------------------------------------------------------------------------- */

  function renderKpiBand() {
    const metals = state.data.metals;
    const copper = state.metalsById.get('copper') || metals.find((m) => m.group === 'non-ferrous');
    const scrap = state.metalsById.get('steel-scrap-turkey') || metals.find((m) => m.group === 'ferrous');

    // Market structure breadth across all contracts
    let contango = 0;
    let backwardation = 0;
    let flat = 0;
    metals.forEach((m) => {
      const k = structureKey(m);
      if (k === 'contango') contango += 1;
      else if (k === 'backwardation') backwardation += 1;
      else flat += 1;
    });
    const total = metals.length || 1;
    const cPct = (contango / total) * 100;
    const bPct = (backwardation / total) * 100;
    const fPct = (flat / total) * 100;

    // Warehouse stocks aggregation across metals with numeric stocks
    const stockMetals = metals.filter((m) => isNum(m.stock));
    const totalStock = stockMetals.reduce((acc, m) => acc + m.stock, 0);
    const totalStockChg = stockMetals.reduce((acc, m) => acc + (isNum(m.stockChange) ? m.stockChange : 0), 0);
    const nfCount = metals.filter((m) => m.group === 'non-ferrous').length;
    const feCount = metals.filter((m) => m.group === 'ferrous').length;

    const benchTile = (title, m, roleHint) => {
      if (!m) return '';
      const u = getUnitMeta(m);
      const sKey = structureKey(m);
      const chgCls = isNum(m.change) ? signClass(m.changePct) : 'is-flat';
      const chgLabel = isNum(m.change) ? fmtPct(m.changePct) : '—';
      return `<button type="button" class="kpi-card" data-select-metal="${esc(m.id)}" title="Inspect ${esc(m.name)} (${esc(roleHint)})">
        <span class="kpi-card__eyebrow">
          <span>${esc(title)}</span>
          <span class="kpi-card__code">${esc(m.symbol)} · ${esc(m.lmeCode)}</span>
        </span>
        <span class="kpi-card__main">
          <span class="kpi-card__value">${esc(fmtPrice(m.cash, m))}<span class="kpi-card__unit">${esc(u.short)}</span></span>
          <span class="kpi-card__delta ${chgCls}">${esc(chgLabel)}</span>
        </span>
        <span class="kpi-card__sub">
          <span>${esc(m.name)} · 3M <span class="kpi-card__sub-meta">${esc(fmtPrice(m.threeMonth, m))}</span></span>
          <span class="struct-pill struct-pill--${sKey}">${esc(structureLabel(m))}</span>
        </span>
      </button>`;
    };

    dom.kpiBand.innerHTML = [
      benchTile('Non-Ferrous Benchmark', copper, 'Cash official settlement'),
      benchTile('Ferrous Benchmark', scrap, 'Front-month cash-settled'),
      `<div class="kpi-card">
        <div class="kpi-card__eyebrow">
          <span>Market Structure Breadth</span>
          <span class="kpi-card__code">${metals.length} contracts</span>
        </div>
        <div class="kpi-card__main">
          <span class="kpi-card__value">${contango}<span class="kpi-card__unit">Contango</span>&nbsp;/&nbsp;${backwardation}<span class="kpi-card__unit">Back.</span></span>
        </div>
        <div class="breadth-bar" role="img" aria-label="${contango} Contango, ${backwardation} Backwardation, ${flat} Flat across ${metals.length} contracts">
          <span class="breadth-bar__seg--contango" style="width:${cPct.toFixed(2)}%"></span>
          <span class="breadth-bar__seg--backwardation" style="width:${bPct.toFixed(2)}%"></span>
          <span class="breadth-bar__seg--flat" style="width:${fPct.toFixed(2)}%"></span>
        </div>
        <div class="breadth-legend">
          <span class="breadth-legend__item"><span class="dot-swatch dot-swatch--contango"></span>Contango <span class="mono">${contango}</span></span>
          <span class="breadth-legend__item"><span class="dot-swatch dot-swatch--backwardation"></span>Backwardation <span class="mono">${backwardation}</span></span>
          <span class="breadth-legend__item"><span class="dot-swatch dot-swatch--flat"></span>Flat <span class="mono">${flat}</span></span>
        </div>
      </div>`,
      `<div class="kpi-card">
        <div class="kpi-card__eyebrow">
          <span>LME Base Warehouse Stocks</span>
          <span class="kpi-card__code">${stockMetals.length} base metals</span>
        </div>
        <div class="kpi-card__main">
          <span class="kpi-card__value">${esc(fmtStock(totalStock))}<span class="kpi-card__unit">t</span></span>
          <span class="kpi-card__delta ${signClass(totalStockChg)}">${esc(fmtSignedStock(totalStockChg))} t</span>
        </div>
        <div class="kpi-card__sub">
          <span>Tracked: <span class="mono">${metals.length}</span> (${nfCount} Non-Ferrous &middot; ${feCount} Ferrous)</span>
        </div>
      </div>`,
    ].join('');

    dom.kpiBand.querySelectorAll('[data-select-metal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectMetal(btn.dataset.selectMetal, window.innerWidth <= 960);
      });
    });
  }

  /* --------------------------------------------------------------------------
     Filtering, Sorting & Main Market Table
     -------------------------------------------------------------------------- */

  function getFilteredMetals() {
    const q = state.search.trim().toLowerCase();
    let list = state.data.metals.filter((m) => {
      if (state.group !== 'all' && m.group !== state.group) return false;
      if (!q) return true;
      const hay = `${m.name} ${m.symbol} ${m.lmeCode} ${m.subgroup} ${m.group}`.toLowerCase();
      return hay.includes(q);
    });

    if (state.sortKey !== 'default') {
      const dir = state.sortDir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        if (state.sortKey === 'name') {
          return a.name.localeCompare(b.name) * dir;
        }
        const av = sortMetric(a, state.sortKey);
        const bv = sortMetric(b, state.sortKey);
        const aNull = !isNum(av);
        const bNull = !isNum(bv);
        if (aNull && bNull) return 0;
        if (aNull) return 1; // push nulls to bottom regardless of direction
        if (bNull) return -1;
        return (av - bv) * dir;
      });
    }

    return list;
  }

  function sortMetric(m, key) {
    if (key === 'cash') return convertVal(m.cash, m);
    if (key === 'threeMonth') return convertVal(m.threeMonth, m);
    if (key === 'spread') return convertVal(m.spread, m);
    if (key === 'changePct') return isNum(m.change) ? m.changePct : null;
    if (key === 'stock') return m.stock;
    return null;
  }

  function renderTable() {
    const list = getFilteredMetals();

    // Update ARIA sort indicators
    dom.metalsThead.querySelectorAll('th[aria-sort]').forEach((th) => {
      const btn = th.querySelector('.sort-btn');
      if (btn && btn.dataset.sort === state.sortKey) {
        th.setAttribute('aria-sort', state.sortDir === 'asc' ? 'ascending' : 'descending');
      } else {
        th.setAttribute('aria-sort', 'none');
      }
    });

    dom.resetSortBtn.hidden = state.sortKey === 'default';

    // Status copy
    const total = state.data.metals.length;
    const unitLabel = state.unit === 't' ? `${ccyCode()}/t (metric tonne)` : state.unit === 'lb' ? `${ccyCode()}/lb` : `${ccyCode()}/kg`;
    dom.tableStatus.textContent = `Showing ${list.length} of ${total} contracts · ${unitLabel}`;

    const hasShortTon = list.some((m) => m.convertibleWeight === false);
    if (state.unit === 't') {
      dom.unitFootnote.innerHTML = hasShortTon
        ? `Metric tonne basis (<span class="mono">${ccyCode()}/t</span>). <strong>*HU (Steel HRC N. America)</strong> is quoted per short ton (<span class="mono">${ccyCode()}/st</span>).`
        : `Metric tonne basis (<span class="mono">${ccyCode()}/t</span>). Click any row to inspect daily history or forward curve.`;
    } else if (state.unit === 'lb') {
      dom.unitFootnote.innerHTML = `Converted to <span class="mono">${ccyCode()}/lb</span> (<span class="mono">2,204.62262 lb/t</span>${hasShortTon ? '; <span class="mono">2,000 lb/st</span> for HU' : ''}). Stocks remain in metric tonnes.`;
    } else {
      dom.unitFootnote.innerHTML = `Converted to <span class="mono">${ccyCode()}/kg</span> (<span class="mono">1,000 kg/t</span>${hasShortTon ? '; <span class="mono">907.18474 kg/st</span> for HU' : ''}). Stocks remain in metric tonnes.`;
    }

    if (!list.length) {
      dom.metalsTbody.innerHTML = '';
      dom.emptyFilterState.hidden = false;
      return;
    }
    dom.emptyFilterState.hidden = true;

    const showGroupDividers = state.group === 'all' && state.sortKey === 'default' && !state.search.trim();
    let prevGroup = null;
    const rowsHtml = [];

    list.forEach((m) => {
      if (showGroupDividers && m.group !== prevGroup) {
        prevGroup = m.group;
        const gLabel = m.group === 'non-ferrous' ? 'Non-Ferrous Contracts' : 'Ferrous Contracts (Cash-Settled Futures)';
        const gCount = list.filter((x) => x.group === m.group).length;
        const gNote = m.group === 'non-ferrous' ? 'Official LME Cash & 3M / Battery Futures' : 'Platts & Argus Benchmarks';
        rowsHtml.push(`<tr class="group-divider-row" aria-hidden="true">
          <td colspan="8">
            <div class="group-divider-row__inner">
              <span>${esc(gLabel)} &middot; ${gCount}</span>
              <span>${esc(gNote)}</span>
            </div>
          </td>
        </tr>`);
      }

      const isSelected = m.id === state.selectedId;
      const u = getUnitMeta(m);
      const sKey = structureKey(m);
      const symCls = m.group === 'ferrous' ? 'metal-sym metal-sym--ferrous' : 'metal-sym';
      const showUnitTag = u.isNativeFallback || state.unit !== 't';
      const unitTagHtml = showUnitTag
        ? `<span class="unit-tag ${u.isNativeFallback ? 'unit-tag--st' : ''}">${esc(u.isNativeFallback ? ccyCode() + '/st*' : u.short)}</span>`
        : '';

      // Daily Change formatting (distinguish verified 0 vs null prior delta)
      let chgHtml = '<span class="dash-muted" title="Prior daily delta unavailable in public feed">&mdash;</span>';
      if (isNum(m.change)) {
        const cls = signClass(m.changePct);
        chgHtml = `<span class="chg-val ${cls}">${esc(fmtSignedPrice(m.change, m))}</span><span class="chg-pct ${cls}">${esc(fmtPct(m.changePct))}</span>`;
      }

      // Spread & structure pill
      let spreadHtml = '<span class="dash-muted">&mdash;</span>';
      if (isNum(m.spread)) {
        spreadHtml = `<span class="spread-val">${esc(fmtSignedPrice(m.spread, m))}</span><span class="struct-pill struct-pill--${sKey}">${esc(structureLabel(m))}</span>`;
      }

      // Warehouse Stock
      let stockHtml = '<span class="dash-muted" title="Non-warehouse / cash-settled contract">&mdash;</span>';
      if (isNum(m.stock)) {
        const scCls = signClass(m.stockChange);
        const scTxt = isNum(m.stockChange) ? `${fmtSignedStock(m.stockChange)}` : '—';
        stockHtml = `<span class="stock-main">${esc(fmtStock(m.stock))}</span><span class="stock-chg ${scCls}">${esc(scTxt)}</span>`;
      }

      rowsHtml.push(`<tr class="metal-row ${isSelected ? 'is-selected' : ''}" data-id="${esc(m.id)}" tabindex="0" aria-selected="${isSelected ? 'true' : 'false'}">
        <td class="cell-metal">
          <div class="metal-cell">
            <span class="${symCls}" aria-hidden="true">${esc(m.symbol)}</span>
            <div class="metal-info">
              <span class="metal-name" title="${esc(m.name)}">${esc(m.name)}</span>
              <span class="metal-sub"><span class="metal-code">${esc(m.lmeCode)}</span>&middot;<span>${esc(m.subgroup)}</span></span>
            </div>
          </div>
        </td>
        <td class="cell-num">
          <span class="price-primary">${esc(fmtPrice(m.cash, m))}</span>
          ${unitTagHtml}
        </td>
        <td class="cell-num">
          <span class="price-secondary">${esc(fmtPrice(m.threeMonth, m))}</span>
        </td>
        <td class="cell-num">${chgHtml}</td>
        <td class="cell-num">${spreadHtml}</td>
        <td class="cell-num">${stockHtml}</td>
        <td class="cell-spark">${buildSparklineHtml(m)}</td>
        <td class="cell-src">
          <a class="src-link" href="${esc(safeUrl(m.sourceUrl))}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(m.name)} source (${esc(m.sourceName)})" title="${esc(m.sourceName)}">${externalIconSvg(12)}</a>
        </td>
      </tr>`);
    });

    dom.metalsTbody.innerHTML = rowsHtml.join('');

    dom.metalsTbody.querySelectorAll('.metal-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        selectMetal(row.dataset.id, window.innerWidth <= 960);
      });
      row.addEventListener('keydown', (e) => {
        if (e.target.closest('a')) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectMetal(row.dataset.id, window.innerWidth <= 960);
        }
      });
    });
  }

  function buildSparklineHtml(m) {
    const W = 76;
    const H = 22;
    const padX = 2.5;
    const padY = 3;

    if (hasHistory(m)) {
      const hist = getSortedHistory(m).slice(-60);
      const vals = hist.map((d) => d.cash).filter(isNum);
      if (vals.length < 2) return '<span class="spark-na"><span class="spark-na__rule"></span>No series</span>';
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const span = max - min || 1;
      const pts = vals.map((v, i) => {
        const x = padX + (i / (vals.length - 1)) * (W - padX * 2);
        const y = max === min ? H / 2 : padY + (1 - (v - min) / span) * (H - padY * 2);
        return [x, y];
      });
      const poly = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      const firstY = pts[0][1].toFixed(1);
      const last = pts[pts.length - 1];
      const delta = vals[vals.length - 1] - vals[0];
      const color = delta > 0 ? 'var(--pos)' : delta < 0 ? 'var(--neg)' : 'var(--ink-muted)';

      return `<span class="spark-wrap" title="${esc(m.name)} cash history (${hist.length} sessions: ${esc(fmtDateCompact(hist[0].date))} – ${esc(fmtDateCompact(hist[hist.length - 1].date))})">
        <svg class="spark-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">
          <line x1="${padX}" y1="${firstY}" x2="${W - padX}" y2="${firstY}" stroke="var(--border-strong)" stroke-width="0.9" stroke-dasharray="2 2"></line>
          <polyline fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" points="${poly}"></polyline>
          <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2" fill="${color}"></circle>
        </svg>
        <span class="spark-tag">${hist.length}D spot</span>
      </span>`;
    }

    if (hasCurve(m)) {
      const curve = getSortedCurve(m);
      const vals = curve.map((c) => c.price);
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const span = max - min || 1;
      const pts = vals.map((v, i) => {
        const x = padX + (i / (vals.length - 1)) * (W - padX * 2);
        const y = max === min ? H / 2 : padY + (1 - (v - min) / span) * (H - padY * 2);
        return [x, y];
      });
      const poly = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      const first = pts[0];
      const last = pts[pts.length - 1];
      const sKey = structureKey(m);
      const color = sKey === 'contango' ? 'var(--contango)' : sKey === 'backwardation' ? 'var(--backwardation)' : 'var(--ink-muted)';

      return `<span class="spark-wrap" title="${esc(m.name)} forward curve (${curve.length} contracts: ${esc(curve[0].label)} – ${esc(curve[curve.length - 1].label)})">
        <svg class="spark-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">
          <line x1="${padX}" y1="${first[1].toFixed(1)}" x2="${W - padX}" y2="${first[1].toFixed(1)}" stroke="var(--border-strong)" stroke-width="0.9" stroke-dasharray="2 2"></line>
          <polyline fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" points="${poly}"></polyline>
          <circle cx="${first[0].toFixed(1)}" cy="${first[1].toFixed(1)}" r="2" fill="${color}"></circle>
          <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2" fill="var(--surface)" stroke="${color}" stroke-width="1.3"></circle>
        </svg>
        <span class="spark-tag">${curve.length}M curve</span>
      </span>`;
    }

    return `<span class="spark-na" title="Latest official Cash & 3M settlement verified; no public daily series"><span class="spark-na__rule"></span>No series</span>`;
  }

  /* --------------------------------------------------------------------------
     Selection & Detail Panel
     -------------------------------------------------------------------------- */

  function selectMetal(id, shouldScrollMobile = false) {
    if (!state.metalsById.has(id)) return;
    state.selectedId = id;
    if (state.compareId === id) {
      state.compareId = '';
    }
    state.activePointIndex = -1;

    // Update row selection styling directly without losing table scroll
    dom.metalsTbody.querySelectorAll('.metal-row').forEach((row) => {
      const sel = row.dataset.id === id;
      row.classList.toggle('is-selected', sel);
      row.setAttribute('aria-selected', String(sel));
    });

    const m = state.metalsById.get(id);
    renderDetailPanel(true);
    announce(`Selected ${m.name}, ${fmtPrice(m.cash, m)} ${getUnitMeta(m).full}, ${structureLabel(m)}.`);

    if (shouldScrollMobile && dom.detailPanel) {
      dom.detailPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderDetailPanel(animate = false) {
    const m = state.metalsById.get(state.selectedId);
    if (!m) return;

    const u = getUnitMeta(m);
    const sKey = structureKey(m);
    const symCls = m.group === 'ferrous' ? 'detail-sym detail-sym--ferrous' : 'detail-sym';
    const mHasHist = hasHistory(m);
    const mHasCurve = hasCurve(m);
    const compareMetal = state.compareId ? state.metalsById.get(state.compareId) : null;

    // Determine chart mode cleanly
    let chartMode = 'settlement-only';
    if (mHasHist && compareMetal && hasHistory(compareMetal)) {
      chartMode = 'history-compare';
    } else if (mHasHist) {
      chartMode = 'history-single';
    } else if (mHasCurve && compareMetal && hasCurve(compareMetal)) {
      chartMode = 'forward-compare';
    } else if (mHasCurve) {
      chartMode = 'forward-single';
    }

    const modeBadge = mHasCurve
      ? '<span class="curve-badge">Cash-Settled Forward Curve</span>'
      : (!mHasHist ? '<span class="curve-badge curve-badge--settlement">Settlement Only</span>' : '');

    // Readout secondary labels
    const cashSub = isNum(m.change)
      ? `<span class="${signClass(m.changePct)}">${esc(fmtSignedPrice(m.change, m))} (${esc(fmtPct(m.changePct))})</span>`
      : '<span class="is-flat">Prior Δ unavailable</span>';

    const threeSub = isNum(m.threeMonthChange)
      ? `<span class="${signClass(m.threeMonthChangePct)}">${esc(fmtSignedPrice(m.threeMonthChange, m))} (${esc(fmtPct(m.threeMonthChangePct))})</span>`
      : '<span class="is-flat">Official 3M quote</span>';

    const cashLabel = mHasCurve ? 'Front Contract' : 'Official Cash';
    const threeLabel = mHasCurve ? '3M Forward' : 'Official 3-Month';

    // Performance & Inventory Pills
    const perfItems = [];
    if (isNum(m.change30dPct)) {
      perfItems.push(`<span class="perf-pill"><span class="perf-pill__label">30D</span><span class="perf-pill__val ${signClass(m.change30dPct)}">${esc(fmtPct(m.change30dPct))}</span></span>`);
    }
    if (isNum(m.change90dPct)) {
      perfItems.push(`<span class="perf-pill"><span class="perf-pill__label">90D</span><span class="perf-pill__val ${signClass(m.change90dPct)}">${esc(fmtPct(m.change90dPct))}</span></span>`);
    }
    if (isNum(m.stock)) {
      perfItems.push(`<span class="perf-pill"><span class="perf-pill__label">LME Stock</span><span class="perf-pill__val">${esc(fmtStock(m.stock))} t</span><span class="perf-pill__val ${signClass(m.stockChange)}">${esc(fmtSignedStock(m.stockChange))}</span></span>`);
    } else if (mHasCurve) {
      const curve = getSortedCurve(m);
      const first = curve[0];
      const last = curve[curve.length - 1];
      const slope = last.price - first.price;
      perfItems.push(`<span class="perf-pill"><span class="perf-pill__label">Front</span><span class="perf-pill__val">${esc(first.code)} · ${esc(first.label)}</span></span>`);
      perfItems.push(`<span class="perf-pill"><span class="perf-pill__label">${esc(first.label)}&rarr;${esc(last.label)}</span><span class="perf-pill__val ${slope > 0 ? 'is-contango-txt' : ''}">${esc(fmtSignedPrice(slope, m))}</span></span>`);
    }

    // Compare dropdown options
    const compareOptions = state.data.metals
      .filter((other) => other.id !== m.id)
      .map((other) => {
        const tag = hasHistory(other) ? 'History' : hasCurve(other) ? 'Curve' : 'Spot';
        return `<option value="${esc(other.id)}" ${other.id === state.compareId ? 'selected' : ''}>${esc(other.name)} (${esc(other.lmeCode)} · ${tag})</option>`;
      })
      .join('');

    // Chart Toolbar HTML
    let toolbarHtml = '';
    if (chartMode === 'history-single' || chartMode === 'history-compare') {
      const hist = getSortedHistory(m);
      const tfBtns = ['1M', '3M', 'ALL'].map((tf) => {
        const label = tf === 'ALL' ? '6M / ALL' : tf;
        return `<button type="button" class="seg-mini__btn ${state.timeframe === tf ? 'is-active' : ''}" data-tf="${tf}" aria-pressed="${state.timeframe === tf}">${label}</button>`;
      }).join('');
      const toggles = chartMode === 'history-single'
        ? `<button type="button" class="chip-toggle ${state.showThreeMonth ? 'is-active' : ''}" id="toggle-3m" aria-pressed="${state.showThreeMonth}"><span class="chip-swatch chip-swatch--3m"></span>3M</button>
           ${hist.some((d) => isNum(d.stock)) ? `<button type="button" class="chip-toggle ${state.showStockBars ? 'is-active' : ''}" id="toggle-stock" aria-pressed="${state.showStockBars}"><span class="chip-swatch chip-swatch--stock"></span>Stocks</button>` : ''}`
        : '';
      toolbarHtml = `<div class="chart-toolbar">
        <div class="chart-toolbar__left"><div class="seg-mini" role="group" aria-label="Chart timeframe">${tfBtns}</div></div>
        <div class="chart-toolbar__right">${toggles}</div>
      </div>`;
    } else if (chartMode === 'forward-single') {
      const curve = getSortedCurve(m);
      const hasRange = curve.some((c) => isNum(c.high) && isNum(c.low) && c.high > c.low);
      toolbarHtml = `<div class="chart-toolbar">
        <div class="chart-toolbar__left">
          <span class="curve-badge">Forward Curve &middot; ${curve.length} maturities</span>
        </div>
        <div class="chart-toolbar__right">
          ${hasRange ? `<button type="button" class="chip-toggle ${state.showCurveRange ? 'is-active' : ''}" id="toggle-range" aria-pressed="${state.showCurveRange}">Session H/L</button>` : ''}
        </div>
      </div>`;
    } else if (chartMode === 'forward-compare') {
      toolbarHtml = `<div class="chart-toolbar">
        <div class="chart-toolbar__left">
          <span class="curve-badge">Normalized Forward Curve (% vs Front)</span>
        </div>
      </div>`;
    }

    // Legend & Caption Row
    let captionHtml = '';
    if (chartMode === 'history-single') {
      const span = filterHistoryByTimeframe(getSortedHistory(m), state.timeframe);
      captionHtml = `<div class="chart-caption-row">
        <div class="chart-legend">
          <span class="chart-legend__item"><span class="chip-swatch chip-swatch--cash"></span>Cash (${esc(u.short)})</span>
          ${state.showThreeMonth ? '<span class="chart-legend__item"><span class="chip-swatch chip-swatch--3m"></span>3-Month</span>' : ''}
          ${state.showStockBars && span.some((d) => isNum(d.stock)) ? '<span class="chart-legend__item"><span class="chip-swatch chip-swatch--stock"></span>Stock (t, right)</span>' : ''}
        </div>
        <span class="mono">${span.length} sessions · ${esc(fmtDateCompact(span[0].date))}–${esc(fmtDateCompact(span[span.length - 1].date))}</span>
      </div>`;
    } else if (chartMode === 'history-compare') {
      captionHtml = `<div class="chart-caption-row">
        <div class="chart-legend">
          <span class="chart-legend__item"><span class="chip-swatch chip-swatch--cash"></span>${esc(m.name)} (%)</span>
          <span class="chart-legend__item"><span class="chip-swatch chip-swatch--compare"></span>${esc(compareMetal.name)} (%)</span>
        </div>
        <span class="mono">Normalized return</span>
      </div>`;
    } else if (chartMode === 'forward-single') {
      const curve = getSortedCurve(m);
      captionHtml = `<div class="chart-caption-row">
        <div class="chart-legend">
          <span class="chart-legend__item"><span class="chip-swatch chip-swatch--cash"></span>Settlement Curve (${esc(u.short)})</span>
        </div>
        <span class="mono">${esc(curve[0].label)} – ${esc(curve[curve.length - 1].label)}</span>
      </div>`;
    } else if (chartMode === 'forward-compare') {
      captionHtml = `<div class="chart-caption-row">
        <div class="chart-legend">
          <span class="chart-legend__item"><span class="chip-swatch chip-swatch--cash"></span>${esc(m.name)}</span>
          <span class="chart-legend__item"><span class="chip-swatch chip-swatch--compare"></span>${esc(compareMetal.name)}</span>
        </div>
        <span class="mono">% vs Front month</span>
      </div>`;
    }

    // Breakdown Table (Forward Curve contracts OR recent daily sessions)
    const breakdownHtml = buildBreakdownHtml(m, mHasHist, mHasCurve);

    // Side-by-side comparison matrix
    const compareMatrixHtml = compareMetal ? buildCompareMatrixHtml(m, compareMetal, chartMode) : '';

    // Honest settlement-only callout
    const settlementNoteHtml = (!mHasHist && !mHasCurve)
      ? `<div class="settlement-note">Official LME Cash &amp; 3M Settlement &middot; Public daily series unavailable. ${esc(m.historyNote || '')}</div>`
      : (mHasCurve && m.historyNote
        ? `<div class="settlement-note">${esc(m.historyNote)}</div>`
        : '');

    const animCls = animate ? 'detail-animate' : '';

    dom.detailPanel.innerHTML = `<div class="${animCls}" style="display:flex;flex-direction:column;gap:14px;">
      <header class="detail-header">
        <div class="detail-title-group">
          <span class="${symCls}" aria-hidden="true">${esc(m.symbol)}</span>
          <div class="detail-heading-wrap">
            <div class="detail-kicker">
              <span class="mono">${esc(m.lmeCode)}</span>
              <span>&middot;</span>
              <span>${esc(m.subgroup)}</span>
              <span>&middot;</span>
              <span>${m.group === 'non-ferrous' ? 'Non-Ferrous' : 'Ferrous'}</span>
              ${modeBadge}
            </div>
            <h2 class="detail-name">${esc(m.name)}</h2>
            <p class="detail-pricetype">${esc(m.priceType)} &middot; <span class="mono">${esc(fmtDateShort(m.tradeDate))}</span></p>
          </div>
        </div>
        <a class="detail-source-link" href="${esc(safeUrl(m.sourceUrl))}" target="_blank" rel="noopener noreferrer">Source ${externalIconSvg(11)}</a>
      </header>

      <div class="readout-grid">
        <div class="readout-box">
          <p class="readout-box__label">${esc(cashLabel)}</p>
          <p class="readout-box__val">${esc(fmtPrice(m.cash, m))}<span class="readout-box__unit">${esc(u.short)}</span></p>
          <p class="readout-box__sub">${cashSub}</p>
        </div>
        <div class="readout-box">
          <p class="readout-box__label">${esc(threeLabel)}</p>
          <p class="readout-box__val">${esc(fmtPrice(m.threeMonth, m))}<span class="readout-box__unit">${esc(u.short)}</span></p>
          <p class="readout-box__sub">${threeSub}</p>
        </div>
        <div class="readout-box readout-box--spread">
          <p class="readout-box__label">Cash&ndash;3M Spread</p>
          <p class="readout-box__val">${esc(fmtSignedPrice(m.spread, m))}<span class="readout-box__unit">${esc(u.short)}</span></p>
          <p class="readout-box__sub"><span class="struct-pill struct-pill--${sKey}">${esc(structureLabel(m))}</span></p>
        </div>
      </div>

      ${perfItems.length ? `<div class="perf-strip">${perfItems.join('')}</div>` : ''}

      <section class="chart-section" aria-label="Interactive price chart">
        ${toolbarHtml}
        <div class="compare-bar">
          <label class="compare-label" for="compare-select">Compare</label>
          <div style="display:flex;align-items:center;gap:6px;">
            <select id="compare-select" class="compare-select">
              <option value="">None (single contract)</option>
              ${compareOptions}
            </select>
            ${compareMetal ? '<button type="button" class="btn-link" id="clear-compare-btn">Clear</button>' : ''}
          </div>
        </div>
        ${captionHtml}
        <div class="chart-frame" id="chart-frame" tabindex="0" role="img" aria-label="${esc(m.name)} chart. Use arrow keys to inspect data points.">
          <svg class="chart-svg ${chartMode === 'settlement-only' ? 'chart-svg--gauge' : ''}" id="detail-chart-svg" aria-hidden="true"></svg>
          <div class="chart-tooltip" id="chart-tooltip" hidden></div>
        </div>
      </section>

      ${settlementNoteHtml}
      ${compareMatrixHtml}
      ${breakdownHtml}

      <dl class="spec-grid">
        <div class="spec-item"><dt>LME Code / Symbol</dt><dd class="mono">${esc(m.lmeCode)} / ${esc(m.symbol)}</dd></div>
        <div class="spec-item"><dt>Native Unit</dt><dd class="mono">${esc(m.unit)}${m.convertibleWeight === false ? ' (short ton)' : ' (metric tonne)'}</dd></div>
        <div class="spec-item"><dt>Trade Date</dt><dd class="mono">${esc(fmtDateShort(m.tradeDate))}</dd></div>
        <div class="spec-item"><dt>Group / Subgroup</dt><dd>${m.group === 'non-ferrous' ? 'Non-Ferrous' : 'Ferrous'} &middot; ${esc(m.subgroup)}</dd></div>
        <div class="spec-item spec-item--full"><dt>Primary Source</dt><dd><a href="${esc(safeUrl(m.sourceUrl))}" target="_blank" rel="noopener noreferrer">${esc(m.sourceName)} ${externalIconSvg(11)}</a></dd></div>
      </dl>
    </div>`;

    bindDetailEvents();
    drawDetailChart(m, compareMetal, chartMode);
  }

  function buildCompareMatrixHtml(m, other, chartMode) {
    const canOverlay = chartMode === 'history-compare' || chartMode === 'forward-compare';
    const overlayNote = canOverlay
      ? 'Series overlaid above as normalized percentage return.'
      : 'Price series have incompatible feeds (daily history vs curve/spot); side-by-side settlement metrics shown below.';

    const row = (label, a, b) => `<tr><td>${esc(label)}</td><td class="num">${a}</td><td class="num">${b}</td></tr>`;
    const uA = getUnitMeta(m).short;
    const uB = getUnitMeta(other).short;

    return `<section class="compare-matrix" aria-label="Contract comparison metrics">
      <div class="compare-matrix__head">
        <span>Comparison</span>
        <span class="mono">${esc(m.symbol)} vs ${esc(other.symbol)}</span>
      </div>
      <div class="compare-matrix__note">${esc(overlayNote)}</div>
      <div class="mini-table-wrap">
        <table class="mini-table">
          <thead>
            <tr>
              <th>Metric</th>
              <th class="num">${esc(m.name)}</th>
              <th class="num">${esc(other.name)}</th>
            </tr>
          </thead>
          <tbody>
            ${row('Cash / Front', `${esc(fmtPrice(m.cash, m))} ${esc(uA)}`, `${esc(fmtPrice(other.cash, other))} ${esc(uB)}`)}
            ${row('3-Month', `${esc(fmtPrice(m.threeMonth, m))} ${esc(uA)}`, `${esc(fmtPrice(other.threeMonth, other))} ${esc(uB)}`)}
            ${row('Spread', `${esc(fmtSignedPrice(m.spread, m))} ${esc(uA)}`, `${esc(fmtSignedPrice(other.spread, other))} ${esc(uB)}`)}
            ${row('Structure', `<span class="struct-pill struct-pill--${structureKey(m)}">${esc(structureLabel(m))}</span>`, `<span class="struct-pill struct-pill--${structureKey(other)}">${esc(structureLabel(other))}</span>`)}
            ${row('1D Change', isNum(m.change) ? `<span class="${signClass(m.changePct)}">${esc(fmtPct(m.changePct))}</span>` : '—', isNum(other.change) ? `<span class="${signClass(other.changePct)}">${esc(fmtPct(other.changePct))}</span>` : '—')}
            ${row('30D Change', isNum(m.change30dPct) ? `<span class="${signClass(m.change30dPct)}">${esc(fmtPct(m.change30dPct))}</span>` : '—', isNum(other.change30dPct) ? `<span class="${signClass(other.change30dPct)}">${esc(fmtPct(other.change30dPct))}</span>` : '—')}
            ${row('LME Stock (t)', isNum(m.stock) ? esc(fmtStock(m.stock)) : '—', isNum(other.stock) ? esc(fmtStock(other.stock)) : '—')}
          </tbody>
        </table>
      </div>
    </section>`;
  }

  function buildBreakdownHtml(m, mHasHist, mHasCurve) {
    const u = getUnitMeta(m);
    if (mHasCurve) {
      const curve = getSortedCurve(m);
      const frontPrice = curve[0].price;
      const rows = curve.map((c, idx) => {
        const vsFront = idx === 0 ? null : c.price - frontPrice;
        return `<tr>
          <td><span class="mono">${esc(c.code)}</span></td>
          <td>${esc(c.label)}</td>
          <td class="mono">${esc(fmtDateCompact(c.expiration))}</td>
          <td class="num"><strong>${esc(fmtPrice(c.price, m))}</strong></td>
          <td class="num ${signClass(c.changePct)}">${isNum(c.changePct) ? esc(fmtPct(c.changePct)) : '—'}</td>
          <td class="num ${isNum(vsFront) ? (vsFront > 0 ? 'is-pos' : vsFront < 0 ? 'is-neg' : 'is-flat') : 'is-flat'}">${idx === 0 ? 'Front' : esc(fmtSignedPrice(vsFront, m))}</td>
        </tr>`;
      }).join('');

      return `<section class="breakdown-block" aria-label="Forward curve contract ladder">
        <div class="breakdown-block__head">
          <span>Forward Curve Ladder</span>
          <span class="breakdown-block__sub">${curve.length} contracts &middot; ${esc(u.short)}</span>
        </div>
        <div class="mini-table-wrap">
          <table class="mini-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Month</th>
                <th>Expiry</th>
                <th class="num">Price</th>
                <th class="num">1D %</th>
                <th class="num">vs Front</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>`;
    }

    if (mHasHist) {
      const hist = getSortedHistory(m).slice(-5).reverse();
      const rows = hist.map((d) => {
        const sp = isNum(d.cash) && isNum(d.threeMonth) ? d.threeMonth - d.cash : null;
        return `<tr>
          <td class="mono"><span class="date-full">${esc(fmtDateShort(d.date))}</span><span class="date-short">${esc(fmtDateCompact(d.date))}</span></td>
          <td class="num"><strong>${esc(fmtPrice(d.cash, m))}</strong></td>
          <td class="num">${esc(fmtPrice(d.threeMonth, m))}</td>
          <td class="num">${isNum(sp) ? esc(fmtSignedPrice(sp, m)) : '—'}</td>
          <td class="num">${isNum(d.stock) ? esc(fmtStock(d.stock)) : '—'}</td>
        </tr>`;
      }).join('');

      return `<section class="breakdown-block" aria-label="Recent official settlement sessions">
        <div class="breakdown-block__head">
          <span>Recent Official Sessions</span>
          <span class="breakdown-block__sub">Last ${hist.length} &middot; ${esc(u.short)}</span>
        </div>
        <div class="mini-table-wrap">
          <table class="mini-table">
            <thead>
              <tr>
                <th>Date</th>
                <th class="num">Cash</th>
                <th class="num">3-Month</th>
                <th class="num">Spread</th>
                <th class="num">Stock (t)</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>`;
    }

    return '';
  }

  function bindDetailEvents() {
    dom.detailPanel.querySelectorAll('[data-tf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.timeframe = btn.dataset.tf;
        state.activePointIndex = -1;
        renderDetailPanel(false);
      });
    });

    const toggle3m = document.getElementById('toggle-3m');
    if (toggle3m) {
      toggle3m.addEventListener('click', () => {
        state.showThreeMonth = !state.showThreeMonth;
        renderDetailPanel(false);
      });
    }

    const toggleStock = document.getElementById('toggle-stock');
    if (toggleStock) {
      toggleStock.addEventListener('click', () => {
        state.showStockBars = !state.showStockBars;
        renderDetailPanel(false);
      });
    }

    const toggleRange = document.getElementById('toggle-range');
    if (toggleRange) {
      toggleRange.addEventListener('click', () => {
        state.showCurveRange = !state.showCurveRange;
        renderDetailPanel(false);
      });
    }

    const compareSelect = document.getElementById('compare-select');
    if (compareSelect) {
      compareSelect.addEventListener('change', () => {
        state.compareId = compareSelect.value;
        state.activePointIndex = -1;
        renderDetailPanel(false);
      });
    }

    const clearCompare = document.getElementById('clear-compare-btn');
    if (clearCompare) {
      clearCompare.addEventListener('click', () => {
        state.compareId = '';
        renderDetailPanel(false);
      });
    }
  }

  /* --------------------------------------------------------------------------
     Pure Custom SVG Interactive Chart Engine
     -------------------------------------------------------------------------- */

  function niceTicks(minVal, maxVal, count = 4) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return [0, 1];
    if (minVal === maxVal) {
      const pad = Math.abs(minVal) * 0.01 || 1;
      minVal -= pad;
      maxVal += pad;
    }
    const rawStep = (maxVal - minVal) / count;
    const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const mult = rawStep / pow;
    const niceMult = mult <= 1.2 ? 1 : mult <= 2.4 ? 2 : mult <= 3.5 ? 2.5 : mult <= 6 ? 5 : 10;
    const step = niceMult * pow;
    const start = Math.floor(minVal / step) * step;
    const end = Math.ceil(maxVal / step) * step;
    const ticks = [];
    for (let v = start; v <= end + step * 0.001; v += step) {
      ticks.push(v);
    }
    return ticks;
  }

  function fmtAxisPrice(v, decimals) {
    if (window.innerWidth <= 768 && isInr() && Math.abs(v) >= 1000) {
      const a = Math.abs(v);
      const sign = v < 0 ? '\u2212' : '';
      const trim = (x) => String(Math.round(x * 100) / 100);
      if (a >= 1e7) return sign + '\u20b9' + trim(a / 1e7) + 'Cr';
      if (a >= 1e5) return sign + '\u20b9' + trim(a / 1e5) + 'L';
      return sign + '\u20b9' + trim(a / 1e3) + 'K';
    }
    if (Math.abs(v) >= 1000 && decimals <= 2) {
      return v.toLocaleString(ccyLocale(), { maximumFractionDigits: decimals === 2 ? 0 : decimals });
    }
    return v.toLocaleString(ccyLocale(), {
      minimumFractionDigits: Math.min(decimals, 2),
      maximumFractionDigits: decimals,
    });
  }

  function fmtAxisStock(v) {
    if (v >= 1000) return `${(v / 1000).toFixed(v >= 100000 ? 0 : 1)}k`;
    return Math.round(v).toString();
  }

  function drawDetailChart(m, compareMetal, chartMode) {
    const frame = document.getElementById('chart-frame');
    const svg = document.getElementById('detail-chart-svg');
    const tooltip = document.getElementById('chart-tooltip');
    if (!frame || !svg || !tooltip) return;

    const width = Math.max(300, Math.round(frame.clientWidth || 460));
    const isGauge = chartMode === 'settlement-only';
    const height = isGauge ? 112 : (window.innerWidth <= 680 ? 245 : 270);

    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.innerHTML = '';
    tooltip.hidden = true;
    state.activeChartCtx = null;

    if (chartMode === 'settlement-only') {
      drawSettlementGauge(svg, width, height, m);
      return;
    }

    if (chartMode === 'history-single') {
      drawHistoryChart(frame, svg, tooltip, width, height, m);
    } else if (chartMode === 'history-compare') {
      drawHistoryCompareChart(frame, svg, tooltip, width, height, m, compareMetal);
    } else if (chartMode === 'forward-single') {
      drawForwardCurveChart(frame, svg, tooltip, width, height, m);
    } else if (chartMode === 'forward-compare') {
      drawForwardCompareChart(frame, svg, tooltip, width, height, m, compareMetal);
    }
  }

  function drawSettlementGauge(svg, width, height, m) {
    const padX = 28;
    const midY = 56;
    const cash = m.cash;
    const threeM = m.threeMonth;
    const u = getUnitMeta(m);
    const sKey = structureKey(m);

    svgEl('line', {
      x1: padX, y1: midY, x2: width - padX, y2: midY,
      stroke: 'var(--chart-grid)', 'stroke-width': 2,
    }, svg);

    const lblTop = svgEl('text', {
      x: padX, y: 20, fill: 'var(--ink-muted)',
      'font-family': 'var(--font-sans)', 'font-size': 10, 'font-weight': 700,
      'letter-spacing': '0.06em',
    }, svg);
    lblTop.textContent = `OFFICIAL SETTLEMENT SNAPSHOT (${u.full})`;

    if (cash === threeM) {
      const cx = width / 2;
      svgEl('circle', { cx, cy: midY, r: 7, fill: 'var(--chart-cash)', stroke: 'var(--surface)', 'stroke-width': 2 }, svg);
      const t = svgEl('text', {
        x: cx, y: midY - 15, 'text-anchor': 'middle',
        fill: 'var(--ink)', 'font-family': 'var(--font-mono)', 'font-size': 12.5, 'font-weight': 600,
      }, svg);
      t.textContent = `Cash = 3M: ${fmtPrice(cash, m)}`;
      const s = svgEl('text', {
        x: cx, y: midY + 24, 'text-anchor': 'middle',
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-sans)', 'font-size': 10.5,
      }, svg);
      s.textContent = 'Flat spread (0.00)';
      return;
    }

    const minV = Math.min(cash, threeM);
    const maxV = Math.max(cash, threeM);
    const x1 = padX + (width - padX * 2) * 0.24;
    const x2 = padX + (width - padX * 2) * 0.76;
    const cashX = cash === minV ? x1 : x2;
    const threeX = threeM === minV ? x1 : x2;
    const color = sKey === 'contango' ? 'var(--contango)' : 'var(--backwardation)';

    svgEl('line', { x1: cashX, y1: midY, x2: threeX, y2: midY, stroke: color, 'stroke-width': 4, 'stroke-linecap': 'round' }, svg);
    svgEl('circle', { cx: cashX, cy: midY, r: 6.5, fill: 'var(--chart-cash)', stroke: 'var(--surface)', 'stroke-width': 2 }, svg);
    svgEl('circle', { cx: threeX, cy: midY, r: 6.5, fill: 'var(--surface)', stroke: 'var(--chart-3m)', 'stroke-width': 2.5 }, svg);

    const cLbl = svgEl('text', { x: cashX, y: midY - 14, 'text-anchor': 'middle', fill: 'var(--ink)', 'font-family': 'var(--font-mono)', 'font-size': 11.5, 'font-weight': 600 }, svg);
    cLbl.textContent = fmtPrice(cash, m);
    const cSub = svgEl('text', { x: cashX, y: midY + 22, 'text-anchor': 'middle', fill: 'var(--ink-muted)', 'font-family': 'var(--font-sans)', 'font-size': 10, 'font-weight': 600 }, svg);
    cSub.textContent = 'CASH';

    const tLbl = svgEl('text', { x: threeX, y: midY - 14, 'text-anchor': 'middle', fill: 'var(--ink)', 'font-family': 'var(--font-mono)', 'font-size': 11.5, 'font-weight': 600 }, svg);
    tLbl.textContent = fmtPrice(threeM, m);
    const tSub = svgEl('text', { x: threeX, y: midY + 22, 'text-anchor': 'middle', fill: 'var(--ink-muted)', 'font-family': 'var(--font-sans)', 'font-size': 10, 'font-weight': 600 }, svg);
    tSub.textContent = '3-MONTH';

    const spLbl = svgEl('text', { x: (x1 + x2) / 2, y: midY - 26, 'text-anchor': 'middle', fill: color, 'font-family': 'var(--font-mono)', 'font-size': 10.5, 'font-weight': 600 }, svg);
    spLbl.textContent = `${fmtSignedPrice(m.spread, m)} (${structureLabel(m)})`;
  }

  function drawHistoryChart(frame, svg, tooltip, width, height, m) {
    const data = filterHistoryByTimeframe(getSortedHistory(m), state.timeframe);
    if (data.length < 2) return;

    const u = getUnitMeta(m);
    const hasStock = state.showStockBars && data.some((d) => isNum(d.stock));
    const has3m = state.showThreeMonth && data.some((d) => isNum(d.threeMonth));

    const pad = { top: 18, right: hasStock ? 46 : 16, bottom: 30, left: u.decimals >= 3 ? 58 : 56 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const priceVals = [];
    data.forEach((d) => {
      if (isNum(d.cash)) priceVals.push(d.cash / u.divisor * currencyRate());
      if (has3m && isNum(d.threeMonth)) priceVals.push(d.threeMonth / u.divisor * currencyRate());
    });
    const minP = Math.min(...priceVals);
    const maxP = Math.max(...priceVals);
    const spanP = maxP - minP || (Math.abs(maxP) * 0.02 || 1);
    const yTicks = niceTicks(minP - spanP * 0.14, maxP + spanP * 0.1, 4);
    const yMin = yTicks[0];
    const yMax = yTicks[yTicks.length - 1];

    const xOf = (i) => pad.left + (i / (data.length - 1)) * plotW;
    const yOf = (v) => pad.top + (1 - (v - yMin) / (yMax - yMin || 1)) * plotH;

    // Horizontal grid + Left Y axis labels
    yTicks.forEach((tick) => {
      const y = yOf(tick);
      svgEl('line', { x1: pad.left, y1: y, x2: pad.left + plotW, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }, svg);
      const t = svgEl('text', {
        x: pad.left - 7, y: y + 3.5, 'text-anchor': 'end',
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-mono)', 'font-size': 10,
      }, svg);
      t.textContent = fmtAxisPrice(tick, u.decimals);
    });

    // Optional Warehouse Stock Histogram (lower 38% of plot, honest right-axis ticks)
    const barEls = [];
    if (hasStock) {
      const sVals = data.map((d) => d.stock).filter(isNum);
      const sMin = Math.min(...sVals);
      const sMax = Math.max(...sVals);
      const sLo = Math.max(0, sMin - (sMax - sMin || sMax * 0.05) * 0.35);
      const sHi = sMax + (sMax - sMin || sMax * 0.05) * 0.1;
      const maxBarH = plotH * 0.38;
      const bw = Math.max(2, Math.min(28, (plotW / data.length) * 0.62));

      data.forEach((d, i) => {
        if (!isNum(d.stock)) return;
        const frac = (d.stock - sLo) / (sHi - sLo || 1);
        const bh = Math.max(2, frac * maxBarH);
        const rect = svgEl('rect', {
          x: (xOf(i) - bw / 2).toFixed(1),
          y: (pad.top + plotH - bh).toFixed(1),
          width: bw.toFixed(1),
          height: bh.toFixed(1),
          fill: 'var(--chart-stock-bar)',
          rx: 1,
        }, svg);
        barEls.push({ i, rect });
      });

      // Right axis ticks (top & bottom of stock band)
      const stTop = svgEl('text', {
        x: pad.left + plotW + 6, y: pad.top + plotH - maxBarH + 4,
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-mono)', 'font-size': 9.5,
      }, svg);
      stTop.textContent = fmtAxisStock(sMax);
      const stBot = svgEl('text', {
        x: pad.left + plotW + 6, y: pad.top + plotH,
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-mono)', 'font-size': 9.5,
      }, svg);
      stBot.textContent = fmtAxisStock(sLo);
    }

    // X-axis baseline & smart date ticks
    svgEl('line', { x1: pad.left, y1: pad.top + plotH, x2: pad.left + plotW, y2: pad.top + plotH, stroke: 'var(--chart-axis)', 'stroke-width': 1 }, svg);
    drawXDateTicks(svg, data.map((d) => fmtDateCompact(d.date)), xOf, pad.top + plotH, plotW);

    // Subtle Cash Area Wash
    const cashPts = data.map((d, i) => (isNum(d.cash) ? [xOf(i), yOf(d.cash / u.divisor * currencyRate())] : null)).filter(Boolean);
    if (cashPts.length >= 2) {
      const areaD = `M ${cashPts[0][0].toFixed(1)},${(pad.top + plotH).toFixed(1)} L ${cashPts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' L ')} L ${cashPts[cashPts.length - 1][0].toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;
      svgEl('path', { d: areaD, fill: 'var(--chart-cash-fill)' }, svg);
    }

    // 3M Dashed Series
    if (has3m) {
      const p3 = data.map((d, i) => (isNum(d.threeMonth) ? `${xOf(i).toFixed(1)},${yOf(d.threeMonth / u.divisor * currencyRate()).toFixed(1)}` : null)).filter(Boolean).join(' ');
      svgEl('polyline', {
        fill: 'none', stroke: 'var(--chart-3m)', 'stroke-width': 1.6,
        'stroke-dasharray': '4 3', 'stroke-linejoin': 'round', points: p3,
      }, svg);
    }

    // Cash Solid Series
    if (cashPts.length >= 2) {
      svgEl('polyline', {
        fill: 'none', stroke: 'var(--chart-cash)', 'stroke-width': 2.1,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
        points: cashPts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '),
      }, svg);
      const lastPt = cashPts[cashPts.length - 1];
      svgEl('circle', { cx: lastPt[0], cy: lastPt[1], r: 3.2, fill: 'var(--chart-cash)', stroke: 'var(--surface)', 'stroke-width': 1.5 }, svg);
    }

    // Interactive Crosshair Elements
    const crossLine = svgEl('line', { x1: 0, y1: pad.top, x2: 0, y2: pad.top + plotH, stroke: 'var(--ink-muted)', 'stroke-width': 1, 'stroke-dasharray': '2 2', opacity: 0 }, svg);
    const dotCash = svgEl('circle', { r: 4.5, fill: 'var(--chart-cash)', stroke: 'var(--surface)', 'stroke-width': 2, opacity: 0 }, svg);
    const dot3m = svgEl('circle', { r: 4, fill: 'var(--chart-3m)', stroke: 'var(--surface)', 'stroke-width': 1.8, opacity: 0 }, svg);

    const updateHover = (idx) => {
      if (idx < 0 || idx >= data.length) {
        crossLine.setAttribute('opacity', 0);
        dotCash.setAttribute('opacity', 0);
        dot3m.setAttribute('opacity', 0);
        barEls.forEach((b) => b.rect.setAttribute('fill', 'var(--chart-stock-bar)'));
        tooltip.hidden = true;
        return;
      }
      const d = data[idx];
      const cx = xOf(idx);
      crossLine.setAttribute('x1', cx);
      crossLine.setAttribute('x2', cx);
      crossLine.setAttribute('opacity', 1);

      if (isNum(d.cash)) {
        dotCash.setAttribute('cx', cx);
        dotCash.setAttribute('cy', yOf(d.cash / u.divisor * currencyRate()));
        dotCash.setAttribute('opacity', 1);
      } else {
        dotCash.setAttribute('opacity', 0);
      }

      if (has3m && isNum(d.threeMonth)) {
        dot3m.setAttribute('cx', cx);
        dot3m.setAttribute('cy', yOf(d.threeMonth / u.divisor * currencyRate()));
        dot3m.setAttribute('opacity', 1);
      } else {
        dot3m.setAttribute('opacity', 0);
      }

      barEls.forEach((b) => b.rect.setAttribute('fill', b.i === idx ? 'var(--chart-stock-bar-active)' : 'var(--chart-stock-bar)'));

      const sp = isNum(d.cash) && isNum(d.threeMonth) ? d.threeMonth - d.cash : null;
      tooltip.innerHTML = `<div class="tt-head"><span>${esc(fmtDateShort(d.date))}</span><span class="tt-code">${esc(m.lmeCode)}</span></div>
        <div class="tt-row"><span class="tt-label"><span class="chip-swatch chip-swatch--cash"></span>Cash</span><span class="tt-val">${esc(fmtPrice(d.cash, m))}</span></div>
        ${isNum(d.threeMonth) ? `<div class="tt-row"><span class="tt-label"><span class="chip-swatch chip-swatch--3m"></span>3-Month</span><span class="tt-val">${esc(fmtPrice(d.threeMonth, m))}</span></div>` : ''}
        ${isNum(sp) ? `<div class="tt-row"><span class="tt-label">Spread</span><span class="tt-val">${esc(fmtSignedPrice(sp, m))}</span></div>` : ''}
        ${isNum(d.stock) ? `<div class="tt-foot">Stock: ${esc(fmtStock(d.stock))} t</div>` : ''}`;

      positionTooltip(tooltip, cx, isNum(d.cash) ? yOf(d.cash / u.divisor * currencyRate()) : pad.top + 30, width, height);
    };

    attachPointerOverlay(frame, svg, pad, plotW, plotH, data.length, xOf, updateHover);
  }

  function drawHistoryCompareChart(frame, svg, tooltip, width, height, m, other) {
    const hA = filterHistoryByTimeframe(getSortedHistory(m), state.timeframe);
    const hB = getSortedHistory(other);
    const mapB = new Map(hB.map((d) => [d.date, d]));
    const common = hA
      .filter((d) => mapB.has(d.date) && isNum(d.cash) && isNum(mapB.get(d.date).cash))
      .map((d) => ({ date: d.date, aRaw: d.cash, bRaw: mapB.get(d.date).cash }));

    if (common.length < 2) {
      const msg = svgEl('text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', fill: 'var(--ink-muted)', 'font-size': 12 }, svg);
      msg.textContent = 'Insufficient overlapping session dates to overlay.';
      return;
    }

    const baseA = common[0].aRaw;
    const baseB = common[0].bRaw;
    const series = common.map((d) => ({
      ...d,
      aPct: ((d.aRaw / baseA) - 1) * 100,
      bPct: ((d.bRaw / baseB) - 1) * 100,
    }));

    const pad = { top: 18, right: 18, bottom: 30, left: 52 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const allPct = series.flatMap((d) => [d.aPct, d.bPct]);
    const minP = Math.min(0, ...allPct);
    const maxP = Math.max(0, ...allPct);
    const span = maxP - minP || 2;
    const yTicks = niceTicks(minP - span * 0.12, maxP + span * 0.12, 4);
    const yMin = yTicks[0];
    const yMax = yTicks[yTicks.length - 1];

    const xOf = (i) => pad.left + (i / (series.length - 1)) * plotW;
    const yOf = (v) => pad.top + (1 - (v - yMin) / (yMax - yMin || 1)) * plotH;

    yTicks.forEach((tick) => {
      const y = yOf(tick);
      svgEl('line', {
        x1: pad.left, y1: y, x2: pad.left + plotW, y2: y,
        stroke: tick === 0 ? 'var(--chart-ref)' : 'var(--chart-grid)',
        'stroke-width': 1,
        'stroke-dasharray': tick === 0 ? '3 3' : null,
      }, svg);
      const t = svgEl('text', {
        x: pad.left - 7, y: y + 3.5, 'text-anchor': 'end',
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-mono)', 'font-size': 10,
      }, svg);
      t.textContent = `${tick > 0 ? '+' : tick < 0 ? '−' : ''}${Math.abs(tick).toFixed(1)}%`;
    });

    svgEl('line', { x1: pad.left, y1: pad.top + plotH, x2: pad.left + plotW, y2: pad.top + plotH, stroke: 'var(--chart-axis)', 'stroke-width': 1 }, svg);
    drawXDateTicks(svg, series.map((d) => fmtDateCompact(d.date)), xOf, pad.top + plotH, plotW);

    const ptsA = series.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.aPct).toFixed(1)}`).join(' ');
    const ptsB = series.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.bPct).toFixed(1)}`).join(' ');

    svgEl('polyline', { fill: 'none', stroke: 'var(--chart-compare)', 'stroke-width': 1.8, 'stroke-dasharray': '5 3', 'stroke-linejoin': 'round', points: ptsB }, svg);
    svgEl('polyline', { fill: 'none', stroke: 'var(--chart-cash)', 'stroke-width': 2.1, 'stroke-linejoin': 'round', points: ptsA }, svg);

    const crossLine = svgEl('line', { x1: 0, y1: pad.top, x2: 0, y2: pad.top + plotH, stroke: 'var(--ink-muted)', 'stroke-width': 1, 'stroke-dasharray': '2 2', opacity: 0 }, svg);
    const dotA = svgEl('circle', { r: 4.5, fill: 'var(--chart-cash)', stroke: 'var(--surface)', 'stroke-width': 2, opacity: 0 }, svg);
    const dotB = svgEl('circle', { r: 4, fill: 'var(--chart-compare)', stroke: 'var(--surface)', 'stroke-width': 2, opacity: 0 }, svg);

    const updateHover = (idx) => {
      if (idx < 0 || idx >= series.length) {
        crossLine.setAttribute('opacity', 0);
        dotA.setAttribute('opacity', 0);
        dotB.setAttribute('opacity', 0);
        tooltip.hidden = true;
        return;
      }
      const d = series[idx];
      const cx = xOf(idx);
      crossLine.setAttribute('x1', cx);
      crossLine.setAttribute('x2', cx);
      crossLine.setAttribute('opacity', 1);
      dotA.setAttribute('cx', cx);
      dotA.setAttribute('cy', yOf(d.aPct));
      dotA.setAttribute('opacity', 1);
      dotB.setAttribute('cx', cx);
      dotB.setAttribute('cy', yOf(d.bPct));
      dotB.setAttribute('opacity', 1);

      tooltip.innerHTML = `<div class="tt-head"><span>${esc(fmtDateShort(d.date))}</span><span class="tt-code">Base = 0%</span></div>
        <div class="tt-row"><span class="tt-label"><span class="chip-swatch chip-swatch--cash"></span>${esc(m.symbol)}</span><span class="tt-val ${signClass(d.aPct)}">${esc(fmtPct(d.aPct))}</span></div>
        <div class="tt-row"><span class="tt-label"><span class="chip-swatch chip-swatch--compare"></span>${esc(other.symbol)}</span><span class="tt-val ${signClass(d.bPct)}">${esc(fmtPct(d.bPct))}</span></div>
        <div class="tt-foot">${esc(m.symbol)}: ${esc(fmtPrice(d.aRaw, m))} · ${esc(other.symbol)}: ${esc(fmtPrice(d.bRaw, other))}</div>`;

      positionTooltip(tooltip, cx, yOf(d.aPct), width, height);
    };

    attachPointerOverlay(frame, svg, pad, plotW, plotH, series.length, xOf, updateHover);
  }

  function drawForwardCurveChart(frame, svg, tooltip, width, height, m) {
    const curve = getSortedCurve(m);
    if (curve.length < 2) return;

    const u = getUnitMeta(m);
    const sKey = structureKey(m);
    const showRange = state.showCurveRange && curve.some((c) => isNum(c.high) && isNum(c.low) && c.high > c.low);
    const pad = { top: 20, right: 20, bottom: 32, left: u.decimals >= 3 ? 58 : 54 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const allVals = [];
    curve.forEach((c) => {
      allVals.push(c.price / u.divisor * currencyRate());
      if (showRange && isNum(c.high)) allVals.push(c.high / u.divisor * currencyRate());
      if (showRange && isNum(c.low)) allVals.push(c.low / u.divisor * currencyRate());
    });
    const minP = Math.min(...allVals);
    const maxP = Math.max(...allVals);
    const span = maxP - minP || (Math.abs(maxP) * 0.015 || 1);
    const yTicks = niceTicks(minP - span * 0.22, maxP + span * 0.22, 4);
    const yMin = yTicks[0];
    const yMax = yTicks[yTicks.length - 1];

    const xOf = (i) => pad.left + (i / (curve.length - 1)) * plotW;
    const yOf = (v) => pad.top + (1 - (v - yMin) / (yMax - yMin || 1)) * plotH;

    // Horizontal grid + labels
    yTicks.forEach((tick) => {
      const y = yOf(tick);
      svgEl('line', { x1: pad.left, y1: y, x2: pad.left + plotW, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }, svg);
      const t = svgEl('text', {
        x: pad.left - 7, y: y + 3.5, 'text-anchor': 'end',
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-mono)', 'font-size': 10,
      }, svg);
      t.textContent = fmtAxisPrice(tick, u.decimals);
    });

    const frontY = yOf(curve[0].price / u.divisor * currencyRate());
    const curveColor = sKey === 'contango' ? 'var(--contango)' : sKey === 'backwardation' ? 'var(--backwardation)' : 'var(--chart-cash)';
    const fillColor = sKey === 'contango' ? 'var(--chart-contango-fill)' : sKey === 'backwardation' ? 'var(--chart-back-fill)' : 'transparent';

    // Shaded delta area between curve and front-month reference level
    const pts = curve.map((c, i) => [xOf(i), yOf(c.price / u.divisor * currencyRate())]);
    const polyPts = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' L ');
    const areaD = `M ${pts[0][0].toFixed(1)},${frontY.toFixed(1)} L ${polyPts} L ${pts[pts.length - 1][0].toFixed(1)},${frontY.toFixed(1)} Z`;
    svgEl('path', { d: areaD, fill: fillColor }, svg);

    // Reference dashed horizontal line at front price
    svgEl('line', { x1: pad.left, y1: frontY, x2: pad.left + plotW, y2: frontY, stroke: 'var(--chart-ref)', 'stroke-width': 1, 'stroke-dasharray': '3 3' }, svg);

    // X baseline & month labels
    svgEl('line', { x1: pad.left, y1: pad.top + plotH, x2: pad.left + plotW, y2: pad.top + plotH, stroke: 'var(--chart-axis)', 'stroke-width': 1 }, svg);
    drawXDateTicks(svg, curve.map((c) => c.label.replace(' 20', " '")), xOf, pad.top + plotH, plotW);

    // Optional High / Low range whiskers
    if (showRange) {
      curve.forEach((c, i) => {
        if (isNum(c.high) && isNum(c.low) && c.high > c.low) {
          const cx = xOf(i);
          const yh = yOf(c.high / u.divisor * currencyRate());
          const yl = yOf(c.low / u.divisor * currencyRate());
          svgEl('line', { x1: cx, y1: yh, x2: cx, y2: yl, stroke: 'var(--chart-whisker)', 'stroke-width': 1.4 }, svg);
          svgEl('line', { x1: cx - 3.5, y1: yh, x2: cx + 3.5, y2: yh, stroke: 'var(--chart-whisker)', 'stroke-width': 1.4 }, svg);
          svgEl('line', { x1: cx - 3.5, y1: yl, x2: cx + 3.5, y2: yl, stroke: 'var(--chart-whisker)', 'stroke-width': 1.4 }, svg);
        }
      });
    }

    // Forward Curve Line
    svgEl('polyline', {
      fill: 'none', stroke: curveColor, 'stroke-width': 2.2,
      'stroke-linejoin': 'round', points: pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '),
    }, svg);

    // Nodes
    const nodeEls = pts.map((p, i) => svgEl('circle', {
      cx: p[0], cy: p[1], r: i === 0 ? 4.4 : 3.8,
      fill: i === 0 ? curveColor : 'var(--surface)',
      stroke: curveColor, 'stroke-width': 2,
    }, svg));

    // Crosshair
    const crossLine = svgEl('line', { x1: 0, y1: pad.top, x2: 0, y2: pad.top + plotH, stroke: 'var(--ink-muted)', 'stroke-width': 1, 'stroke-dasharray': '2 2', opacity: 0 }, svg);

    const updateHover = (idx) => {
      nodeEls.forEach((n, i) => n.setAttribute('r', i === idx ? '6' : (i === 0 ? '4.4' : '3.8')));
      if (idx < 0 || idx >= curve.length) {
        crossLine.setAttribute('opacity', 0);
        tooltip.hidden = true;
        return;
      }
      const c = curve[idx];
      const cx = xOf(idx);
      const cy = yOf(c.price / u.divisor * currencyRate());
      crossLine.setAttribute('x1', cx);
      crossLine.setAttribute('x2', cx);
      crossLine.setAttribute('opacity', 1);

      const vsFront = idx === 0 ? null : c.price - curve[0].price;
      const hlStr = (isNum(c.high) && isNum(c.low) && c.high > c.low)
        ? ` · H/L: ${fmtPrice(c.high, m)} / ${fmtPrice(c.low, m)}`
        : '';

      tooltip.innerHTML = `<div class="tt-head"><span>${esc(c.label)}</span><span class="tt-code">${esc(c.code)}</span></div>
        <div class="tt-row"><span class="tt-label">Settlement</span><span class="tt-val">${esc(fmtPrice(c.price, m))} ${esc(u.short)}</span></div>
        <div class="tt-row"><span class="tt-label">1D Change</span><span class="tt-val ${signClass(c.changePct)}">${esc(fmtSignedPrice(c.change, m))} (${esc(fmtPct(c.changePct))})</span></div>
        ${idx > 0 ? `<div class="tt-row"><span class="tt-label">vs Front</span><span class="tt-val">${esc(fmtSignedPrice(vsFront, m))}</span></div>` : ''}
        <div class="tt-foot">Exp ${esc(fmtDateShort(c.expiration))}${esc(hlStr)}</div>`;

      positionTooltip(tooltip, cx, cy, width, height);
    };

    attachPointerOverlay(frame, svg, pad, plotW, plotH, curve.length, xOf, updateHover);
  }

  function drawForwardCompareChart(frame, svg, tooltip, width, height, m, other) {
    const cA = getSortedCurve(m);
    const cB = getSortedCurve(other);
    const mapB = new Map(cB.map((c) => [c.label, c]));
    const common = cA.filter((c) => mapB.has(c.label)).map((c) => ({
      label: c.label,
      aRaw: c.price,
      bRaw: mapB.get(c.label).price,
      aCode: c.code,
      bCode: mapB.get(c.label).code,
    }));

    if (common.length < 2) {
      const msg = svgEl('text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', fill: 'var(--ink-muted)', 'font-size': 12 }, svg);
      msg.textContent = 'Insufficient overlapping maturity months to overlay.';
      return;
    }

    const baseA = common[0].aRaw;
    const baseB = common[0].bRaw;
    const series = common.map((d) => ({
      ...d,
      aPct: ((d.aRaw / baseA) - 1) * 100,
      bPct: ((d.bRaw / baseB) - 1) * 100,
    }));

    const pad = { top: 20, right: 20, bottom: 32, left: 52 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const allPct = series.flatMap((d) => [d.aPct, d.bPct]);
    const minP = Math.min(0, ...allPct);
    const maxP = Math.max(0, ...allPct);
    const span = maxP - minP || 1.2;
    const yTicks = niceTicks(minP - span * 0.2, maxP + span * 0.2, 4);
    const yMin = yTicks[0];
    const yMax = yTicks[yTicks.length - 1];

    const xOf = (i) => pad.left + (i / (series.length - 1)) * plotW;
    const yOf = (v) => pad.top + (1 - (v - yMin) / (yMax - yMin || 1)) * plotH;

    yTicks.forEach((tick) => {
      const y = yOf(tick);
      svgEl('line', {
        x1: pad.left, y1: y, x2: pad.left + plotW, y2: y,
        stroke: tick === 0 ? 'var(--chart-ref)' : 'var(--chart-grid)',
        'stroke-width': 1, 'stroke-dasharray': tick === 0 ? '3 3' : null,
      }, svg);
      const t = svgEl('text', {
        x: pad.left - 7, y: y + 3.5, 'text-anchor': 'end',
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-mono)', 'font-size': 10,
      }, svg);
      t.textContent = `${tick > 0 ? '+' : tick < 0 ? '−' : ''}${Math.abs(tick).toFixed(2)}%`;
    });

    svgEl('line', { x1: pad.left, y1: pad.top + plotH, x2: pad.left + plotW, y2: pad.top + plotH, stroke: 'var(--chart-axis)', 'stroke-width': 1 }, svg);
    drawXDateTicks(svg, series.map((d) => d.label.replace(' 20', " '")), xOf, pad.top + plotH, plotW);

    const ptsA = series.map((d, i) => [xOf(i), yOf(d.aPct)]);
    const ptsB = series.map((d, i) => [xOf(i), yOf(d.bPct)]);

    svgEl('polyline', { fill: 'none', stroke: 'var(--chart-compare)', 'stroke-width': 1.9, 'stroke-dasharray': '5 3', points: ptsB.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') }, svg);
    svgEl('polyline', { fill: 'none', stroke: 'var(--chart-cash)', 'stroke-width': 2.2, points: ptsA.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') }, svg);

    const nodesA = ptsA.map((p) => svgEl('circle', { cx: p[0], cy: p[1], r: 3.5, fill: 'var(--surface)', stroke: 'var(--chart-cash)', 'stroke-width': 2 }, svg));
    const nodesB = ptsB.map((p) => svgEl('circle', { cx: p[0], cy: p[1], r: 3.5, fill: 'var(--surface)', stroke: 'var(--chart-compare)', 'stroke-width': 2 }, svg));
    const crossLine = svgEl('line', { x1: 0, y1: pad.top, x2: 0, y2: pad.top + plotH, stroke: 'var(--ink-muted)', 'stroke-width': 1, 'stroke-dasharray': '2 2', opacity: 0 }, svg);

    const updateHover = (idx) => {
      nodesA.forEach((n, i) => n.setAttribute('r', i === idx ? '5.5' : '3.5'));
      nodesB.forEach((n, i) => n.setAttribute('r', i === idx ? '5.5' : '3.5'));
      if (idx < 0 || idx >= series.length) {
        crossLine.setAttribute('opacity', 0);
        tooltip.hidden = true;
        return;
      }
      const d = series[idx];
      const cx = xOf(idx);
      crossLine.setAttribute('x1', cx);
      crossLine.setAttribute('x2', cx);
      crossLine.setAttribute('opacity', 1);

      tooltip.innerHTML = `<div class="tt-head"><span>${esc(d.label)}</span><span class="tt-code">vs Front</span></div>
        <div class="tt-row"><span class="tt-label"><span class="chip-swatch chip-swatch--cash"></span>${esc(m.symbol)}</span><span class="tt-val">${esc(fmtPct(d.aPct))}</span></div>
        <div class="tt-row"><span class="tt-label"><span class="chip-swatch chip-swatch--compare"></span>${esc(other.symbol)}</span><span class="tt-val">${esc(fmtPct(d.bPct))}</span></div>
        <div class="tt-foot">${esc(m.symbol)}: ${esc(fmtPrice(d.aRaw, m))} · ${esc(other.symbol)}: ${esc(fmtPrice(d.bRaw, other))}</div>`;

      positionTooltip(tooltip, cx, yOf(d.aPct), width, height);
    };

    attachPointerOverlay(frame, svg, pad, plotW, plotH, series.length, xOf, updateHover);
  }

  function drawXDateTicks(svg, labels, xOf, axisY, plotW) {
    const maxLabels = Math.max(2, Math.min(labels.length, Math.floor(plotW / 66)));
    const indices = [];
    if (labels.length <= maxLabels) {
      for (let i = 0; i < labels.length; i += 1) indices.push(i);
    } else {
      for (let k = 0; k < maxLabels; k += 1) {
        indices.push(Math.round((k / (maxLabels - 1)) * (labels.length - 1)));
      }
    }
    indices.forEach((idx, pos) => {
      const anchor = pos === 0 ? 'start' : pos === indices.length - 1 ? 'end' : 'middle';
      const tx = svgEl('text', {
        x: xOf(idx), y: axisY + 17, 'text-anchor': anchor,
        fill: 'var(--ink-muted)', 'font-family': 'var(--font-mono)', 'font-size': 9.8,
      }, svg);
      tx.textContent = labels[idx];
    });
  }

  function positionTooltip(tooltip, anchorX, anchorY, boxW, boxH) {
    tooltip.hidden = false;
    const tw = tooltip.offsetWidth || 180;
    const th = tooltip.offsetHeight || 86;
    const gap = 12;

    let left = anchorX + gap;
    if (left + tw > boxW - 6) {
      left = anchorX - tw - gap;
    }
    left = Math.max(6, Math.min(left, boxW - tw - 6));

    let top = anchorY - th / 2;
    top = Math.max(6, Math.min(top, boxH - th - 6));

    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  }

  function attachPointerOverlay(frame, svg, pad, plotW, plotH, count, xOf, updateHover) {
    state.activeChartCtx = { count, updateHover };

    const hit = svgEl('rect', {
      x: pad.left - 8, y: pad.top - 6,
      width: plotW + 16, height: plotH + 14,
      fill: 'transparent', style: 'cursor:crosshair',
    }, svg);

    const resolveIndex = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const x = clientX - rect.left;
      const frac = (x - pad.left) / (plotW || 1);
      return Math.max(0, Math.min(count - 1, Math.round(frac * (count - 1))));
    };

    hit.addEventListener('pointermove', (e) => {
      const idx = resolveIndex(e.clientX);
      state.activePointIndex = idx;
      updateHover(idx);
    });

    hit.addEventListener('pointerdown', (e) => {
      const idx = resolveIndex(e.clientX);
      state.activePointIndex = idx;
      updateHover(idx);
    });

    hit.addEventListener('pointerleave', () => {
      state.activePointIndex = -1;
      updateHover(-1);
    });

    frame.onkeydown = (e) => {
      if (!state.activeChartCtx) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        state.activePointIndex = Math.min(count - 1, state.activePointIndex < 0 ? 0 : state.activePointIndex + 1);
        updateHover(state.activePointIndex);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        state.activePointIndex = Math.max(0, state.activePointIndex < 0 ? count - 1 : state.activePointIndex - 1);
        updateHover(state.activePointIndex);
      } else if (e.key === 'Escape') {
        state.activePointIndex = -1;
        updateHover(-1);
      }
    };
  }

  /* --------------------------------------------------------------------------
     Footer Sources
     -------------------------------------------------------------------------- */

  function renderFooter() {
    const sources = Array.isArray(state.data.sources) ? state.data.sources : [];
    dom.footerSources.innerHTML = sources.map((src) => `<div class="source-card">
      <a class="source-card__link" href="${esc(safeUrl(src.url))}" target="_blank" rel="noopener noreferrer">
        <span>${esc(src.name)}</span>
        ${externalIconSvg(12)}
      </a>
      <p class="source-card__covers">${esc(src.covers)}</p>
    </div>`).join('');
  }

  /* --------------------------------------------------------------------------
     Global Event Listeners & ResizeObserver
     -------------------------------------------------------------------------- */

  function bindGlobalEvents() {
    dom.themeToggle.addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    dom.retryFetchBtn.addEventListener('click', loadData);

    // Group Filter Tabs
    dom.groupTabs.querySelectorAll('.group-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.group = tab.dataset.group;
        renderCounts();
        renderTable();
        announce(`Filtered to ${tab.textContent.trim()}.`);
      });
    });

    // Search Input
    dom.searchInput.addEventListener('input', () => {
      state.search = dom.searchInput.value;
      dom.searchClear.hidden = !state.search;
      renderTable();
    });

    dom.searchClear.addEventListener('click', () => {
      state.search = '';
      dom.searchInput.value = '';
      dom.searchClear.hidden = true;
      dom.searchInput.focus();
      renderTable();
    });

    dom.clearFiltersBtn.addEventListener('click', () => {
      state.search = '';
      state.group = 'all';
      dom.searchInput.value = '';
      dom.searchClear.hidden = true;
      renderCounts();
      renderTable();
    });

    // Keyboard shortcut '/' to focus search
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      if (e.key === '/' && tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        e.preventDefault();
        dom.searchInput.focus();
      } else if (e.key === 'Escape' && document.activeElement === dom.searchInput && state.search) {
        state.search = '';
        dom.searchInput.value = '';
        dom.searchClear.hidden = true;
        renderTable();
      }
    });

    // Unit Toggle
    dom.unitToggle.querySelectorAll('.unit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextUnit = btn.dataset.unit;
        if (nextUnit === state.unit) return;
        state.unit = nextUnit;
        writeStorage(STORAGE_UNIT, nextUnit);
        syncUnitButtons();
        renderKpiBand();
        renderTable();
        renderDetailPanel(false);
        announce(`Switched display units to USD per ${nextUnit === 't' ? 'metric tonne' : nextUnit === 'lb' ? 'pound' : 'kilogram'}.`);
      });
    });

    // Sortable Column Headers
    dom.metalsThead.querySelectorAll('.sort-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.sort;
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = key === 'name' ? 'asc' : 'desc';
        }
        renderTable();
        announce(`Sorted table by ${key}, ${state.sortDir === 'asc' ? 'ascending' : 'descending'}.`);
      });
    });

    dom.resetSortBtn.addEventListener('click', () => {
      state.sortKey = 'default';
      state.sortDir = 'asc';
      renderTable();
      announce('Reset table to default exchange order.');
    });

    // Responsive SVG chart redraw on resize
    let lastChartW = 0;
    const redrawChart = () => {
      const m = state.metalsById.get(state.selectedId);
      const frame = document.getElementById('chart-frame');
      if (!m || !frame) return;
      const w = Math.round(frame.clientWidth || 0);
      if (w > 0 && Math.abs(w - lastChartW) >= 4) {
        lastChartW = w;
        const compareMetal = state.compareId ? state.metalsById.get(state.compareId) : null;
        let chartMode = 'settlement-only';
        if (hasHistory(m) && compareMetal && hasHistory(compareMetal)) chartMode = 'history-compare';
        else if (hasHistory(m)) chartMode = 'history-single';
        else if (hasCurve(m) && compareMetal && hasCurve(compareMetal)) chartMode = 'forward-compare';
        else if (hasCurve(m)) chartMode = 'forward-single';
        drawDetailChart(m, compareMetal, chartMode);
      }
    };

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(redrawChart);
      ro.observe(dom.detailPanel);
    } else {
      window.addEventListener('resize', redrawChart);
    }
  }

  /* --------------------------------------------------------------------------
     Bootstrap
     -------------------------------------------------------------------------- */

  document.addEventListener('DOMContentLoaded', () => {
    cacheDom();
    applyTheme(state.theme);
    bindGlobalEvents();
    loadData().then(() => refreshNow());
    startAutoRefresh();
  });

  /* --------------------------------------------------------------------------
     Auto-refresh (every 60s) + delayed intraday merge from TradingView LME feed
     TradingView LME quotes are delayed (delayed_streaming_1800). Official
     settlements from lme-prices.json are never overwritten; intraday quotes are
     shown alongside and labelled.
     -------------------------------------------------------------------------- */
  const REFRESH_SECONDS = 60;
  const TV_SCAN_URL = 'https://scanner.tradingview.com/futures/scan';
  const TV_SYMBOLS = [
    ['LME:CA1!', 'copper', '3M'], ['LME:AH1!', 'aluminium', '3M'], ['LME:ZS1!', 'zinc', '3M'],
    ['LME:NI1!', 'nickel', '3M'], ['LME:PB1!', 'lead', '3M'], ['LME:SN1!', 'tin', '3M'],
    ['LME:AA1!', 'aluminium-alloy', '3M'], ['LME:NA1!', 'nasaac', '3M'], ['LME:CO1!', 'cobalt', '3M'],
    ['LME:LH1!', 'lithium-hydroxide', 'Front'],
    ['LME:SC1!', 'steel-scrap-turkey', 'Front'], ['LME:SR1!', 'steel-rebar-turkey', 'Front'],
    ['LME:HC1!', 'steel-hrc-china', 'Front'], ['LME:HN1!', 'steel-hrc-nwe', 'Front'],
    ['LME:SI1!', 'steel-scrap-india', 'Front'], ['LME:ST1!', 'steel-scrap-taiwan', 'Front'],
    ['LME:HU1!', 'steel-hrc-us', 'Front'],
  ];
  const auto = { remaining: REFRESH_SECONDS, paused: false, busy: false, timer: null, lastChecked: null, intraday: null, intradayOk: false, intradayCount: 0 };

  function istClock(d) {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d) + ' IST';
    } catch (e) {
      return d.toISOString().slice(11, 19) + ' UTC';
    }
  }

  async function fetchIntraday() {
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const t = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
      const res = await fetch(TV_SCAN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ symbols: { tickers: TV_SYMBOLS.map((s) => s[0]) }, columns: ['close', 'change', 'change_abs', 'update_mode'] }),
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (t) clearTimeout(t);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      const map = new Map();
      for (const row of (json && json.data) || []) {
        const d = row.d || [];
        if (typeof d[0] === 'number' && isFinite(d[0])) {
          map.set(row.s, { price: d[0], changePct: typeof d[1] === 'number' ? d[1] : null, change: typeof d[2] === 'number' ? d[2] : null, mode: d[3] || '' });
        }
      }
      if (map.size > 0) { auto.intraday = map; auto.intradayOk = true; }
      else { auto.intradayOk = false; }
    } catch (e) {
      auto.intradayOk = false;
    }
  }

  function applyIntraday(json) {
    const map = auto.intraday;
    let count = 0;
    for (const m of json.metals) {
      m.intraday = null;
      if (!map) continue;
      const spec = TV_SYMBOLS.find((s) => s[1] === m.id);
      if (!spec) continue;
      const q = map.get(spec[0]);
      if (!q) continue;
      m.intraday = Object.assign({}, q, { symbol: spec[0], basis: spec[2] });
      count++;
    }
    auto.intradayCount = count;
  }

  function intradayHtml(m, detail) {
    const q = m && m.intraday;
    if (!q) return '';
    const u = getUnitMeta(m, state.unit);
    const price = convertVal(q.price, m, state.unit);
    const chg = isNum(q.changePct) ? q.changePct : null;
    const cls = chg === null || Math.abs(chg) < 0.005 ? '' : chg > 0 ? 'chg-up' : 'chg-down';
    const chgTxt = chg === null ? '' : ' <span class="' + cls + '">' + (chg > 0 ? '+' : chg < 0 ? '\u2212' : '') + Math.abs(chg).toFixed(2) + '%</span>';
    const stale = auto.intradayOk ? '' : ' \u00b7 last good';
    return '<span class="intraday-line' + (detail ? ' intraday-line--detail' : '') + '" title="TradingView ' + esc(q.symbol) + ' continuous ' + esc(q.basis) + ' quote, delayed 30 min. Official settlement is unchanged."><span class="intraday-line__label">Intraday ' + esc(q.basis) + ' \u00b7 30m delayed' + stale + '</span><span class="intraday-line__val mono">' + esc(fmtPrice(q.price, m)) + '</span>' + chgTxt + '</span>';
  }

  function injectIntraday() {
    if (!state.data) return;
    document.querySelectorAll('[data-metal-id], [data-row-id], tr[data-id]').forEach((row) => {
      const id = row.dataset.metalId || row.dataset.rowId || row.dataset.id;
      const m = state.metalsById.get(id);
      if (!m || !m.intraday) return;
      const cell = row.querySelector('.metal-info') || row.querySelector('.metal-cell, td');
      if (!cell || cell.querySelector('.intraday-line')) return;
      const anchor = cell.classList.contains('metal-cell') ? (cell.querySelector('.metal-info') || cell) : cell;
      anchor.insertAdjacentHTML('beforeend', intradayHtml(m, false));
    });
    const sel = state.metalsById.get(state.selectedId);
    const panel = document.getElementById('detail-panel') || document.querySelector('.detail-panel, .contract-detail');
    if (sel && sel.intraday && panel && !panel.querySelector('.intraday-line--detail')) {
      const host = panel.querySelector('.detail-header');
      if (host) host.insertAdjacentHTML('afterend', intradayHtml(sel, true));
      else panel.insertAdjacentHTML('beforeend', intradayHtml(sel, true));
    }
  }

  function updateRefreshUi() {
    const ctl = document.getElementById('refresh-ctl');
    const cd = document.getElementById('refresh-countdown');
    const pause = document.getElementById('refresh-pause');
    if (!ctl || !cd) return;
    ctl.classList.toggle('is-paused', auto.paused);
    ctl.classList.toggle('is-busy', auto.busy);
    cd.textContent = auto.busy ? 'Refreshing\u2026' : auto.paused ? 'Auto-refresh paused' : 'Refresh in ' + auto.remaining + 's';
    if (pause) { pause.textContent = auto.paused ? 'Resume' : 'Pause'; pause.setAttribute('aria-pressed', String(auto.paused)); }
    const lc = document.getElementById('refresh-last-checked');
    if (lc) lc.textContent = auto.lastChecked ? istClock(auto.lastChecked) : '\u2014';
    const note = document.getElementById('refresh-live-note');
    if (note) note.textContent = auto.intradayCount ? '\u00b7 ' + auto.intradayCount + ' intraday quotes (TradingView, 30m delayed)' : '';
  }


  async function fetchFxLive() {
    try {
      const res = await fetch(FX_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      const rate = d && d.rates ? Number(d.rates.INR) : NaN;
      if (isFinite(rate) && rate > 0) {
        state.fxRate = rate;
        state.fxDate = d.date || null;
        state.fxSource = 'Frankfurter (ECB)';
        state.fxUrl = FX_URL;
        state.fxLive = true;
      }
    } catch (e) {
      try {
        const res2 = await fetch('https://open.er-api.com/v6/latest/USD', { cache: 'no-store' });
        const d2 = await res2.json();
        const rate2 = d2 && d2.rates ? Number(d2.rates.INR) : NaN;
        if (isFinite(rate2) && rate2 > 0) {
          state.fxRate = rate2;
          state.fxDate = d2.time_last_update_unix ? new Date(d2.time_last_update_unix * 1000).toISOString().slice(0, 10) : null;
          state.fxSource = 'ExchangeRate-API';
          state.fxUrl = 'https://open.er-api.com/v6/latest/USD';
          state.fxLive = true;
        }
      } catch (e2) { /* keep last verified rate from lme-prices.json */ }
    }
  }

  async function refreshNow() {
    if (auto.busy) return;
    auto.busy = true;
    updateRefreshUi();
    await Promise.all([fetchIntraday(), fetchFxLive()]);
    await loadData({ silent: true });
    auto.lastChecked = new Date();
    auto.busy = false;
    auto.remaining = REFRESH_SECONDS;
    updateRefreshUi();
  }

  function bindCurrencyToggle() {
    const ct = document.getElementById('currency-toggle');
    if (!ct) return;
    ct.addEventListener('click', (e) => {
      const btn = e.target.closest('.unit-btn');
      if (!btn) return;
      const next = btn.dataset.currency === 'USD' ? 'USD' : 'INR';
      if (next === 'INR' && !isNum(state.fxRate)) return;
      if (next === state.currency) return;
      state.currency = next;
      writeStorage(STORAGE_CCY, next);
      renderAll();
      syncUnitButtons();
    });
  }

  function startAutoRefresh() {
    bindCurrencyToggle();
    const pause = document.getElementById('refresh-pause');
    const now = document.getElementById('refresh-now');
    if (pause) pause.addEventListener('click', () => { auto.paused = !auto.paused; if (!auto.paused) auto.remaining = REFRESH_SECONDS; updateRefreshUi(); });
    if (now) now.addEventListener('click', () => { refreshNow(); });
    auto.timer = setInterval(() => {
      if (auto.paused || auto.busy) return;
      auto.remaining -= 1;
      if (auto.remaining <= 0) { refreshNow(); } else { updateRefreshUi(); }
    }, 1000);
    updateRefreshUi();
  }
})();
