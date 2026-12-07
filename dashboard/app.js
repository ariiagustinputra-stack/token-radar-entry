// Token Radar — Institutional Dark Dashboard
// Reads window.RADAR (written beside dashboard/ by main.ts) and renders:
// - Pre-Token Board (ranked by implied value)
// - Sector Comps (live-token calibrated multiples)
// - Live Tokens (already trading)
// - Filtered Out (wrapped, CEX, versioned duplicates)
// With: KPI summary, interactive sector chart, model calibration sandbox, search/category/chain filters, sortable table, detail modal.

(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;

  var app = document.getElementById('board');
  var state = {
    q: '',
    category: 'all',
    chain: 'all',
    tab: 'pre-token',
    sort: 'implied',
    dir: -1,
    selected: null,
    sandbox: {
      global_prior_weight: DATA.model.global_prior_weight,
      winsorize_lower: DATA.model.winsorize_lower,
      winsorize_upper: DATA.model.winsorize_upper,
      momentum_weight: DATA.model.momentum_weight,
      momentum_floor: DATA.model.momentum_floor,
      momentum_cap: DATA.model.momentum_cap,
      maturity_floor: DATA.model.maturity_floor,
      maturity_range: DATA.model.maturity_range,
      maturity_days: DATA.model.maturity_days,
      chain_bonus_per_chain: DATA.model.chain_bonus_per_chain,
      chain_bonus_max_chains: DATA.model.chain_bonus_max_chains,
    }
  };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtRatio(n) {
    if (!isFinite(n)) return 'n/a';
    return n.toFixed(4) + 'x';
  }

  // Element factory
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // Model recomputation for detail view
  function impliedOf(row, model) {
    var sectorMult = row.sector_multiple || model.base_multiple || 0.25;
    var growth = Math.min(model.momentum_cap, Math.max(model.momentum_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * model.momentum_weight;
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var chainCount = Math.min(row.chains?.length || 1, model.chain_bonus_max_chains);
    var chainMult = 1 + Math.max(0, chainCount - 1) * model.chain_bonus_per_chain;
    return Math.max(1, Math.round(row.tvl_usd * sectorMult * growthMult * maturity * chainMult));
  }

  // Hash routing
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('tab')) state.tab = params.get('tab');
    if (params.get('p')) state.selected = params.get('p');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  // Row filtering
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.tab === 'pre-token' && r.token_status !== 'pre-token') return false;
      if (state.tab === 'live' && r.token_status !== 'live') return false;
      if (state.tab === 'filtered' && r.token_status !== 'filtered') return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && !(r.chains || []).includes(state.chain)) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  // Sorting
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'category') { av = (a.category || '').toLowerCase(); bv = (b.category || '').toLowerCase(); }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  // Sort header
  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { class: 'sort-icon', 'aria-hidden': 'true', text: state.dir < 0 ? ' ▼' : ' ▲' }) : el('span', { class: 'sort-icon', 'aria-hidden': 'true', text: ' ⥮' })
      )
    );
  }

  // Categories & Chains for filters
  function getCategories() {
    var cats = new Set();
    DATA.rows.forEach(function (r) { if (r.category) cats.add(r.category); });
    return Array.from(cats).sort();
  }
  function getChains() {
    var chains = new Set();
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chains.add(c); }); });
    return Array.from(chains).sort();
  }

  // Header
  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama Protocol Index' }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  // Hero / KPI Section
  function hero() {
    var liveTvl = DATA.live.reduce(function (sum, r) { return sum + r.tvl_usd; }, 0);
    var liveMcap = DATA.live.reduce(function (sum, r) { return sum + (r.mcap_usd || 0); }, 0);
    var preTvl = DATA.rows.filter(function (r) { return r.token_status === 'pre-token'; }).reduce(function (sum, r) { return sum + r.tvl_usd; }, 0);
    var filteredTvl = DATA.filtered.reduce(function (sum, r) { return sum + r.tvl_usd; }, 0);
    
    return el('section', { class: 'hero' },
      el('div', { class: 'hero-content' },
        el('h1', { text: DATA.watchlist_size + ' Watchlist Protocols, Ranked by Implied Value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with ≥$' + Math.round(DATA.floor_usd / 1e6) + 'M TVL and no token on record. The early radar adds ' + DATA.early_size + ' pre-token protocols below that floor. Implied value is an Empirical Bayes model calibrated on live-token comparables, not a promise.' })
      ),
      el('div', { class: 'kpi-grid' },
        el('div', { class: 'kpi-card' }, el('div', { class: 'kpi-label', text: 'Pre-Token Protocols' }), el('div', { class: 'kpi-value accent', text: String(DATA.rows.filter(function (r) { return r.token_status === 'pre-token'; }).length) }), el('div', { class: 'kpi-sub', text: 'TVL: ' + fmtUsd(preTvl) })),
        el('div', { class: 'kpi-card' }, el('div', { class: 'kpi-label', text: 'Live Tokens' }), el('div', { class: 'kpi-value', text: String(DATA.live_size) }), el('div', { class: 'kpi-sub', text: 'TVL: ' + fmtUsd(liveTvl) + ' • MCAP: ' + fmtUsd(liveMcap) })),
        el('div', { class: 'kpi-card' }, el('div', { class: 'kpi-label', text: 'Filtered Out' }), el('div', { class: 'kpi-value', text: String(DATA.filtered_size) }), el('div', { class: 'kpi-sub', text: 'TVL: ' + fmtUsd(filteredTvl) + ' • CEX, wrapped, versioned' })),
        el('div', { class: 'kpi-card' }, el('div', { class: 'kpi-label', text: 'Global Median MCAP/TVL' }), el('div', { class: 'kpi-value accent', text: fmtRatio(DATA.global_median_multiple) }), el('div', { class: 'kpi-sub', text: 'Empirical Bayes prior across ' + DATA.live.length + ' live tokens' }))
      )
    );
  }

  // Controls
  function controls() {
    var categories = getCategories();
    var chains = getChains();
    
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category, chain…', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    
    var catSelect = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All Categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    catSelect.addEventListener('change', function () { state.category = catSelect.value; writeHash(); render(); });
    
    var chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All Chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c, selected: c === state.chain ? 'selected' : null }); })
    );
    chainSelect.addEventListener('change', function () { state.chain = chainSelect.value; writeHash(); render(); });
    
    var tabPre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-Token Board', onclick: function () { state.tab = 'pre-token'; state.selected = null; writeHash(); render(); } });
    var tabSector = el('button', { type: 'button', 'aria-pressed': state.tab === 'sector' ? 'true' : 'false', text: 'Sector Comps', onclick: function () { state.tab = 'sector'; state.selected = null; writeHash(); render(); } });
    var tabLive = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live Tokens', onclick: function () { state.tab = 'live'; state.selected = null; writeHash(); render(); } });
    var tabFiltered = el('button', { type: 'button', 'aria-pressed': state.tab === 'filtered' ? 'true' : 'false', text: 'Filtered Out', onclick: function () { state.tab = 'filtered'; state.selected = null; writeHash(); render(); } });
    
    var list = filteredRows();
    var countText = state.tab === 'pre-token' ? list.length + ' pre-token protocols' :
                    state.tab === 'live' ? DATA.live.length + ' live tokens' :
                    state.tab === 'filtered' ? DATA.filtered.length + ' filtered' :
                    'Sector comparison';
    
    return el('div', { class: 'controls-bar' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), catSelect),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSelect),
      el('div', { class: 'tabs view-tabs' }, tabPre, tabSector, tabLive, tabFiltered),
      el('span', { class: 'count-badge', text: countText })
    );
  }

  // Pre-Token Board Table
  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty-state' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category/chain to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; writeHash(); render(); } })
      ));
    }
    var max = list[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var chainsDisplay = (r.chains || []).slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '');
      var tr = el('tr', {
        'aria-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name-cell' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied-cell' },
          el('div', { class: 'implied-bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'implied-value', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('span', { class: 'status-badge pre-token', text: 'pre-token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d %'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied Value'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  // Sector Comps View
  function sectorTable() {
    var sectors = Object.entries(DATA.sector_multiples)
      .filter(function (_) { return _[1].n > 0; })
      .sort(function (a, b) { return b[1].multiple - a[1].multiple; });
    
    if (sectors.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty-state' },
        el('h2', { text: 'No sector data available' })
      ));
    }
    
    var tbody = el('tbody');
    sectors.forEach(function (_) {
      var cat = _[0];
      var data = _[1];
      var liveInSector = DATA.live.filter(function (r) { return r.category === cat; }).length;
      var preInSector = DATA.rows.filter(function (r) { return r.category === cat && r.token_status === 'pre-token'; }).length;
      var tr = el('tr', { onclick: function () { state.category = cat; state.tab = 'pre-token'; writeHash(); render(); }, style: 'cursor:pointer;' },
        el('td', null, el('b', { text: cat }), el('span', { class: 'sub', text: liveInSector + ' live, ' + preInSector + ' pre-token' })),
        el('td', { class: 'num', text: fmtRatio(data.multiple) }),
        el('td', { class: 'num', text: fmtRatio(data.median) }),
        el('td', { class: 'num', text: data.shrunk ? 'Yes (' + Math.round((1 - data.multiple / data.median) * 100) + '%)' : 'No' }),
        el('td', { class: 'num', text: String(data.n) }),
        el('td', { class: 'num', text: String(liveInSector) }),
        el('td', { class: 'num', text: String(preInSector) })
      );
      tbody.appendChild(tr);
    });
    
    // Chart data
    var chartData = sectors.slice(0, 12).map(function (_) { return { cat: _[0], multiple: _[1].multiple }; });
    var maxMult = chartData.length ? Math.max.apply(Math, chartData.map(function (d) { return d.multiple; })) : 1;
    
    return el('div', { class: 'panel' },
      el('div', { class: 'sector-chart-panel' },
        el('div', { class: 'chart-header' },
          el('h3', { text: 'Sector MCAP/TVL Multiples (Shrunk)' }),
          el('span', { class: 'sub', text: 'Bars show Empirical Bayes shrunk multiples. Hover for value. Click a row to filter.' })
        ),
        el('div', { class: 'chart-container' },
          el('div', { class: 'chart-bars', role: 'img', 'aria-label': 'Sector multiples chart' },
            chartData.map(function (d) {
              var h = Math.max(8, Math.round((d.multiple / maxMult) * 240));
              return el('div', { class: 'chart-bar-group' },
                el('div', { class: 'chart-bar', 'data-value': fmtRatio(d.multiple), style: 'height:' + h + 'px', title: d.cat + ': ' + fmtRatio(d.multiple) }),
                el('span', { class: 'chart-bar-label', text: d.cat })
              );
            })
          )
        )
      ),
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Sector multiples derived from live-token comparables. Shrunk toward global median (' + fmtRatio(DATA.global_median_multiple) + ') via Empirical Bayes.' }),
          el('thead', null, el('tr', null,
            sortHeader('category', 'Sector'),
            sortHeader('implied', 'Shrunk Multiple'),
            sortHeader('tvl', 'Raw Median'),
            el('th', { scope: 'col', text: 'Shrunk' }),
            el('th', { scope: 'col', text: 'Live Protocols (n)' }),
            el('th', { scope: 'col', text: 'Live Count' }),
            el('th', { scope: 'col', text: 'Pre-Token Count' })
          )),
          tbody
        )
      )
    );
  }

  // Live Tokens Table
  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var chainsDisplay = (r.chains || []).slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '');
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name-cell' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' • ' + chainsDisplay })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtRatio(r.mcap_tvl_ratio) }),
        el('td', null, el('span', { class: 'status-badge live', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d %'),
            sortHeader('implied', 'Market Cap'),
            sortHeader('implied', 'MCAP/TVL'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  // Filtered Out Table
  function filteredTable() {
    var tbody = el('tbody');
    DATA.filtered.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var chainsDisplay = (r.chains || []).slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '');
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'filtered' }),
        el('td', null, el('div', { class: 'name-cell' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' • ' + chainsDisplay })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: r.mcap_usd ? fmtUsd(r.mcap_usd) : 'n/a' }),
        el('td', { class: 'sub', style: 'color:var(--danger); font-family:var(--font-mono);', text: r.filter_reason })
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Filtered out: wrapped/bridged products, CEXes, versioned duplicates, and inherently wrapped categories (Liquid Staking, Canonical Bridge, Restaked BTC).' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d %'),
            sortHeader('implied', 'Market Cap'),
            el('th', { scope: 'col', text: 'Filter Reason' })
          )),
          tbody
        )
      )
    );
  }

  // Model Panel with Sandbox
  function modelPanel() {
    var m = DATA.model;
    return el('section', { class: 'model-panel' },
      el('h2', { text: 'How Implied Value Is Computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased. The model uses Empirical Bayes shrinkage of sector MCAP/TVL multiples toward the global median, adjusted for 7d TVL momentum, protocol maturity, and multi-chain breadth.' }),
      el('div', { class: 'formula' },
        'implied = round( TVL × SectorMultiple × Momentum × Maturity × Chains )\n' +
        '  SectorMultiple  = shrink( sector_median, global_median, weight=' + m.global_prior_weight + ' )\n' +
        '  Momentum        = 1 + clamp(change_7d, ' + m.momentum_floor + ', ' + m.momentum_cap + ') / 100 × ' + m.momentum_weight + '\n' +
        '  Maturity        = ' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' × ' + m.maturity_range + '\n' +
        '  Chains          = 1 + max(0, chains - 1) × ' + m.chain_bonus_per_chain + '\n' +
        '  Global Median   = ' + fmtRatio(DATA.global_median_multiple) + ' (from ' + DATA.live.length + ' live tokens)'
      ),
      el('div', { class: 'sandbox-panel' },
        el('h3', { text: 'Model Calibration Sandbox' }),
        el('p', { class: 'sub', text: 'Adjust parameters to see how they affect the ranking. Changes are local to this session.' }),
        el('div', { class: 'sandbox-grid' },
          el('div', { class: 'slider-field' },
            el('label', null, 'Shrinkage Weight', el('span', { class: 'slider-value', id: 'sb-weight', text: state.sandbox.global_prior_weight.toFixed(2) })),
            el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: state.sandbox.global_prior_weight, oninput: function (e) { state.sandbox.global_prior_weight = parseFloat(e.target.value); document.getElementById('sb-weight').textContent = state.sandbox.global_prior_weight.toFixed(2); } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Momentum Weight', el('span', { class: 'slider-value', id: 'sb-mom', text: state.sandbox.momentum_weight.toFixed(2) })),
            el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: state.sandbox.momentum_weight, oninput: function (e) { state.sandbox.momentum_weight = parseFloat(e.target.value); document.getElementById('sb-mom').textContent = state.sandbox.momentum_weight.toFixed(2); } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Momentum Floor (%)', el('span', { class: 'slider-value', id: 'sb-mom-fl', text: state.sandbox.momentum_floor })),
            el('input', { type: 'range', min: '-100', max: '0', step: '10', value: state.sandbox.momentum_floor, oninput: function (e) { state.sandbox.momentum_floor = parseInt(e.target.value); document.getElementById('sb-mom-fl').textContent = state.sandbox.momentum_floor; } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Momentum Cap (%)', el('span', { class: 'slider-value', id: 'sb-mom-cp', text: state.sandbox.momentum_cap })),
            el('input', { type: 'range', min: '50', max: '200', step: '10', value: state.sandbox.momentum_cap, oninput: function (e) { state.sandbox.momentum_cap = parseInt(e.target.value); document.getElementById('sb-mom-cp').textContent = state.sandbox.momentum_cap; } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Maturity Floor', el('span', { class: 'slider-value', id: 'sb-mat-fl', text: state.sandbox.maturity_floor.toFixed(2) })),
            el('input', { type: 'range', min: '0.3', max: '0.9', step: '0.05', value: state.sandbox.maturity_floor, oninput: function (e) { state.sandbox.maturity_floor = parseFloat(e.target.value); document.getElementById('sb-mat-fl').textContent = state.sandbox.maturity_floor.toFixed(2); } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Maturity Range', el('span', { class: 'slider-value', id: 'sb-mat-rg', text: state.sandbox.maturity_range.toFixed(2) })),
            el('input', { type: 'range', min: '0.1', max: '0.6', step: '0.05', value: state.sandbox.maturity_range, oninput: function (e) { state.sandbox.maturity_range = parseFloat(e.target.value); document.getElementById('sb-mat-rg').textContent = state.sandbox.maturity_range.toFixed(2); } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Maturity Days', el('span', { class: 'slider-value', id: 'sb-mat-dy', text: state.sandbox.maturity_days })),
            el('input', { type: 'range', min: '180', max: '1460', step: '30', value: state.sandbox.maturity_days, oninput: function (e) { state.sandbox.maturity_days = parseInt(e.target.value); document.getElementById('sb-mat-dy').textContent = state.sandbox.maturity_days; } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Chain Bonus / Chain', el('span', { class: 'slider-value', id: 'sb-ch-bn', text: state.sandbox.chain_bonus_per_chain.toFixed(3) })),
            el('input', { type: 'range', min: '0', max: '0.15', step: '0.01', value: state.sandbox.chain_bonus_per_chain, oninput: function (e) { state.sandbox.chain_bonus_per_chain = parseFloat(e.target.value); document.getElementById('sb-ch-bn').textContent = state.sandbox.chain_bonus_per_chain.toFixed(3); } })
          ),
          el('div', { class: 'slider-field' },
            el('label', null, 'Max Chains for Bonus', el('span', { class: 'slider-value', id: 'sb-ch-mx', text: state.sandbox.chain_bonus_max_chains })),
            el('input', { type: 'range', min: '1', max: '10', step: '1', value: state.sandbox.chain_bonus_max_chains, oninput: function (e) { state.sandbox.chain_bonus_max_chains = parseInt(e.target.value); document.getElementById('sb-ch-mx').textContent = state.sandbox.chain_bonus_max_chains; } })
          ),
          el('div', { class: 'slider-field', style: 'grid-column:1/-1; text-align:center;' },
            el('button', { class: 'button primary', type: 'button', text: 'Reset to Defaults', onclick: function () {
              state.sandbox = {
                global_prior_weight: DATA.model.global_prior_weight,
                winsorize_lower: DATA.model.winsorize_lower,
                winsorize_upper: DATA.model.winsorize_upper,
                momentum_weight: DATA.model.momentum_weight,
                momentum_floor: DATA.model.momentum_floor,
                momentum_cap: DATA.model.momentum_cap,
                maturity_floor: DATA.model.maturity_floor,
                maturity_range: DATA.model.maturity_range,
                maturity_days: DATA.model.maturity_days,
                chain_bonus_per_chain: DATA.model.chain_bonus_per_chain,
                chain_bonus_max_chains: DATA.model.chain_bonus_max_chains,
              };
              render();
            } })
          )
        )
      )
    );
  }

  // Detail Modal
  var dialog = el('dialog', { class: 'detail-modal', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    
    var modelMatch = impliedOf(row, DATA.model);
    var matches = modelMatch === row.implied_value_usd;
    
    var compsHtml = (row.live_comparables || []).length ? 
      el('div', { class: 'live-comps' },
        el('h4', { style: 'font-size:var(--text-sm); margin:0 0 var(--space-3); color:var(--ink-muted);', text: 'Live Comparables in ' + (row.category || 'this sector') }),
        (row.live_comparables || []).map(function (c) {
          return el('div', { class: 'live-comp' },
            el('span', { class: 'comp-name', text: c.name + ' (' + c.slug + ')' }),
            el('span', { class: 'comp-ratio', text: fmtRatio(c.mcap_tvl_ratio) })
          );
        })
      ) : null;
    
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'rank-badge', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'detail-close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Valuation Equation' }),
      el('div', { class: 'equation-grid' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'highlight', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Sector Multiple (shrunk)' }), el('b', { class: 'highlight', text: fmtRatio(row.sector_multiple || 0) })),
        el('div', null, el('span', { text: 'Global Median Multiple' }), el('b', { text: fmtRatio(row.global_median_multiple || 0) })),
        el('div', null, el('span', { text: 'Shrinkage Factor' }), el('b', { text: (row.shrinkage_factor || 0).toFixed(2) })),
        el('div', null, el('span', { text: '7d Momentum Multiplier' }), el('b', { class: 'highlight', text: (row.momentum_multiplier || 1).toFixed(4) })),
        el('div', null, el('span', { text: 'Maturity Multiplier' }), el('b', { class: 'highlight', text: (row.maturity_multiplier || 1).toFixed(4) })),
        el('div', null, el('span', { text: 'Multi-Chain Multiplier' }), el('b', { class: 'highlight', text: (row.chain_multiplier || 1).toFixed(4) })),
        el('div', null, el('span', { text: 'Age (days)' }), el('b', { text: row.age_days !== null ? String(row.age_days) : 'unknown' })),
        el('div', { style: 'border-color:var(--accent-strong); background:var(--accent-soft);' }, el('span', { text: 'Implied Value' }), el('b', { class: 'highlight', text: fmtUsd(row.implied_value_usd) }))
      ),
      compsHtml,
      el('p', { class: 'model-match ' + (matches ? 'match' : 'mismatch'), text: 'Model ' + DATA.model_version + ': the page recomputes this row as ' + fmtUsd(modelMatch) + (matches ? ', matching board.json ✓' : ', DIFFERING from board.json — data may be stale ✗') + '. This is an estimate, not a price.' })
    ));
    
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm Plan (4 Steps)' }),
      el('ol', { class: 'steps-list' }, row.farm_steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        var cost = '', time = '';
        var costAt = tail.indexOf('. Time: ');
        if (costAt >= 0) {
          cost = tail.slice(0, costAt).replace('Cost: ', '');
          time = tail.slice(costAt + 1).replace('Time: ', '').replace('.', '');
        } else {
          cost = tail;
        }
        return el('li', null,
          el('b', { text: action }),
          el('div', { class: 'step-meta' },
            el('span', { html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z"/><path d="M12 6v6l4 2"/></svg> ' + cost }),
            el('span', { html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg> ' + time })
          )
        );
      }))
    ));
    
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  // Main render
  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(hero());
    shell.appendChild(controls());
    
    if (state.tab === 'pre-token') {
      shell.appendChild(boardTable());
      shell.appendChild(modelPanel());
    } else if (state.tab === 'sector') {
      shell.appendChild(sectorTable());
    } else if (state.tab === 'live') {
      shell.appendChild(liveTable());
    } else if (state.tab === 'filtered') {
      shell.appendChild(filteredTable());
    }
    
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  // Keyboard close
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });

  readHash();
  render();
})();