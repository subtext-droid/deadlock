/* Kilit: Deadlock istatistikleri. Düz JavaScript, veriler deadlock-api.com'dan tarayıcıda alınır. */
(() => {
  'use strict';

  // ---------- Sabitler ----------
  const API = 'https://api.deadlock-api.com';
  const LANG = 'turkish';
  const DAY = 86400;
  const PFX = 'kilit:v1:';
  const VIEW_EVERY = 5 * 60 * 1000;
  const LIVE_EVERY = 60 * 1000;
  const MAX_IN_FLIGHT = 4;
  const LIVE_PLAYER_CAP = 1000; // /v1/players/rank en çok 1000 hesap kabul eder
  const STEAM_BASE = 76561197960265728n;
  const MODES = {
    normal: { label: 'Normal', q: { game_mode: 'normal', match_mode: 'ranked' }, ppm: 12 },
    street_brawl: { label: 'Street Brawl', q: { game_mode: 'street_brawl', match_mode: 'unranked' }, ppm: 8 },
  };
  const TIERS = [['S+', 0.54], ['S', 0.525], ['A', 0.505], ['B', 0.485], ['C', 0.47], ['D', -Infinity]];
  const HERO_TYPES = { assassin: 'Suikastçı', brawler: 'Dövüşçü', marksman: 'Nişancı', mystic: 'Mistik', healer: 'Şifacı' };
  const REGIONS = [['Europe', 'Avrupa'], ['NAmerica', 'Kuzey Amerika'], ['SAmerica', 'Güney Amerika'], ['Asia', 'Asya'], ['Oceania', 'Okyanusya']];
  const SLOT_NAME = { weapon: 'Silah', vitality: 'Dayanıklılık', spirit: 'Ruh' };
  const OUTCOME = { 1: ['Galibiyet', 'out-win'], 2: ['Mağlubiyet', 'out-lose'] };
  const PATHS = { tier: 'tier', heroes: 'kahramanlar', items: 'esyalar', leaderboard: 'siralama', live: 'canli', ranks: 'rutbeler', builds: 'buildler', patches: 'yamalar', player: 'oyuncu' };
  const NAV_OF = { tier: 'tier', heroes: 'kahramanlar', hero: 'kahramanlar', items: 'esyalar', leaderboard: 'siralama', live: 'canli', ranks: 'rutbeler', builds: 'buildler', patches: 'yamalar', player: 'oyuncu' };
  const URL_HEROES = '/v1/assets/heroes';
  const URL_RANKS = '/v1/assets/ranks';

  // ---------- Biçimlendirme ----------
  const nf = new Intl.NumberFormat('tr-TR');
  const fmtInt = (n) => (n == null || !isFinite(n) ? '—' : nf.format(Math.round(n)));
  const fmtDec = (n, d = 1) => (n == null || !isFinite(n) ? '—' : new Intl.NumberFormat('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d }).format(n));
  const fmtPct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : new Intl.NumberFormat('tr-TR', { style: 'percent', minimumFractionDigits: d, maximumFractionDigits: d }).format(x));
  const dtFmt = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const dateFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
  const hmFmt = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const fmtDur = (s) => {
    s = Math.max(0, Math.floor(s));
    const p = (n) => String(n).padStart(2, '0');
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
  };

  // ---------- Yardımcılar ----------
  const $ = (sel) => document.querySelector(sel);
  const nowSec = () => Math.floor(Date.now() / 1000);
  const bucketNow = () => Math.floor(nowSec() / 600) * 600;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const lower = (s) => String(s || '').toLocaleLowerCase('tr-TR').trim();
  const byKey = (arr, key) => Object.fromEntries((arr || []).map((x) => [x[key], x]));
  const ratio = (a, b) => (Number(b) ? Number(a) / Number(b) : null);

  // Düğüm listesini temizleyip yazar: null/false atlanır, diziler açılır, metin metin düğümü olur.
  const put = (node, ...items) =>
    node.replaceChildren(...items.flat(Infinity)
      .filter((x) => x !== null && x !== undefined && x !== false)
      .map((x) => (x instanceof Node ? x : document.createTextNode(String(x)))));

  // Öğeleri metin olarak kurar. API değerleri asla HTML olarak eklenmez.
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'text') n.textContent = String(v);
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }
  const api = (path, params) => {
    const q = Object.entries(params || {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    return API + path + (q ? '?' + q : '');
  };

  // ---------- Ağ, önbellek, sınırlama ----------
  class HttpError extends Error {
    constructor(kind, status) { super(kind); this.kind = kind; this.status = status; }
  }
  class CacheMiss extends Error {}

  async function request(url, attempt = 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    try {
      const res = await fetch(url, { signal: ctl.signal });
      if (!res.ok) {
        clearTimeout(timer);
        if ([429, 503, 504].includes(res.status) && attempt < 2) {
          await sleep(Math.min(Number(res.headers.get('Retry-After')) || 2, 6) * 1000);
          return request(url, attempt + 1);
        }
        throw new HttpError('http', res.status);
      }
      return await res.json();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(e.name === 'AbortError' ? 'timeout' : 'net', 0);
    } finally {
      clearTimeout(timer);
    }
  }

  let running = 0;
  const queue = [];
  function limit(task) {
    return new Promise((resolve, reject) => {
      const run = () => {
        running += 1;
        task().then(resolve, reject).finally(() => {
          running -= 1;
          const next = queue.shift();
          if (next) next();
        });
      };
      if (running < MAX_IN_FLIGHT) run(); else queue.push(run);
    });
  }

  const memo = new Map();
  const inflight = new Map();
  function remember(url, value) {
    memo.delete(url);
    memo.set(url, value);
    if (memo.size > 200) memo.delete(memo.keys().next().value);
  }
  function fromCache(url) {
    if (memo.has(url)) return memo.get(url);
    try {
      const entry = JSON.parse(localStorage.getItem(PFX + url));
      if (entry && entry.d !== undefined) { remember(url, entry.d); return entry.d; }
    } catch (e) { /* depo kapalı ya da bozuk: ağa dön */ }
    throw new CacheMiss();
  }
  function pruneLS() {
    try {
      const cutoff = Date.now() - DAY * 1000;
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(PFX)) continue;
        let old = true;
        try { old = JSON.parse(localStorage.getItem(k)).t < cutoff; } catch (e) { /* bozuk kayıt */ }
        if (old) localStorage.removeItem(k);
      }
    } catch (e) { /* depo yok */ }
  }
  function saveLS(url, value) {
    const key = PFX + url;
    const entry = JSON.stringify({ t: Date.now(), d: value });
    try { localStorage.setItem(key, entry); } catch (e) {
      pruneLS();
      try { localStorage.setItem(key, entry); } catch (e2) { /* çok büyük: yalnızca bellekte tut */ }
    }
  }
  // Ağdan çeker, dönüştürür (slim) ve önbelleğe yazar.
  function fetchData(url, opt = {}) {
    if (inflight.has(url)) return inflight.get(url);
    const p = limit(() => request(url))
      .then((raw) => {
        const value = opt.slim ? opt.slim(raw) : raw;
        remember(url, value);
        if (opt.persist !== false) saveLS(url, value);
        return value;
      })
      .finally(() => inflight.delete(url));
    inflight.set(url, p);
    return p;
  }

  function errMsg(e) {
    if (e.kind === 'timeout') return 'Veri zamanında gelmedi.';
    if (e.kind === 'net') return 'Bağlantı kurulamadı. İnternet bağlantınızı kontrol edin.';
    if (e.status === 429) return 'Çok fazla istek gönderildi. Biraz sonra tekrar deneyin.';
    if (e.status === 503 || e.status === 504) return 'Veri servisi şu an yoğun. Biraz sonra tekrar deneyin.';
    if (e.status === 400 || e.status === 404) return 'Aradığınız veri bulunamadı.';
    return 'Veriler yüklenemedi.';
  }

  // ---------- Veri dönüşümleri ----------
  const windowOf = (days, prev) => {
    const end = bucketNow(), start = end - days * DAY;
    return prev
      ? { min_unix_timestamp: start - days * DAY, max_unix_timestamp: start }
      : { min_unix_timestamp: start, max_unix_timestamp: end };
  };
  const bandQ = (band) => (band ? { min_average_badge: band * 10, max_average_badge: band * 10 + 9 } : {});
  const heroStatsUrl = (mode, days, band, prev) =>
    api('/v1/analytics/hero-stats', { bucket: 'no_bucket', ...MODES[mode].q, ...windowOf(days, prev), ...bandQ(band) });

  function statsById(rows, mode) {
    const total = rows.reduce((s, r) => s + Number(r.matches), 0) || 1;
    const out = {};
    for (const r of rows) {
      const m = Number(r.matches), w = Number(r.wins);
      out[Number(r.hero_id)] = {
        matches: m, wins: w, wr: ratio(w, m), pick: (m * MODES[mode].ppm) / total,
        k: ratio(r.total_kills, m), d: ratio(r.total_deaths, m), a: ratio(r.total_assists, m),
        net: ratio(r.total_net_worth, m),
      };
    }
    return out;
  }
  const tierOf = (wr) => (wr == null ? null : TIERS.find(([, min]) => wr >= min)[0]);
  const tierRank = (t) => (t ? TIERS.length - TIERS.findIndex(([n]) => n === t) : 0);
  const tierClass = (t) => 'tier-' + t.replace('+', 'plus').toLowerCase();

  const slim = {
    heroes: (a) => a.map((h) => ({
      id: h.id, name: h.name, type: h.hero_type,
      card: h.images && h.images.icon_hero_card, small: h.images && h.images.icon_image_small,
      role: h.description && h.description.role, play: h.description && h.description.playstyle,
    })),
    ranks: (a) => a.map((r) => ({ tier: r.tier, name: r.name, large: r.images && r.images.large })),
    items: (a) => a.map((i) => ({ id: i.id, name: i.name, slot: i.item_slot_type, tier: i.item_tier, cost: i.cost, img: i.shop_image || i.image })),
    tags: (a) => a.map((t) => ({ id: t.id, label: t.label })),
    builds: (a) => a.map((b) => ({
      id: b.hero_build.hero_build_id, hero: b.hero_build.hero_id, name: b.hero_build.name,
      author: b.hero_build.author_account_id, tags: b.hero_build.tags || [], votes: b.num_weekly_favorites,
    })),
    patches: (a) => a.map((p) => ({ source: p.source, title: p.title, date: p.pub_date, link: p.link })),
    board: (r) => r.entries.map((e) => ({ name: e.account_name, ids: e.possible_account_ids || [], rank: e.rank, heroes: e.top_hero_ids || [] })),
    active: (a) => a.map((m) => ({
      id: m.match_id, start: m.start_time, spectators: m.spectators,
      match: m.match_mode_parsed || '', game: m.game_mode_parsed || '',
      nw: [m.net_worth_team_0 || 0, m.net_worth_team_1 || 0],
      players: (m.players || []).map((p) => ({ acc: p.account_id, hero: p.hero_id, team: Number(p.team) === 1 ? 1 : 0 })),
    })),
    rankRows: (a) => a.map((r) => ({ acc: r.account_id, badge: r.badge })),
    info: (i) => ({ perDay: i.fetched_matches_per_day }),
    steam: (a) => {
      const p = a && a[0];
      return p ? { name: p.personaname, avatar: p.avatarfull || p.avatar, url: p.profileurl, last30: p.matches_played_last_30d } : null;
    },
    search: (a) => a.map((p) => ({ id: p.account_id, name: p.personaname, avatar: p.avatar, last30: p.matches_played_last_30d })),
    history: (a) => a.slice().sort((x, y) => y.start_time - x.start_time).slice(0, 20).map((m) => ({
      id: m.match_id, hero: m.hero_id, start: m.start_time, k: m.player_kills, d: m.player_deaths,
      a: m.player_assists, nw: m.net_worth, dur: m.match_duration_s, out: m.player_match_outcome,
    })),
  };

  // ---------- Ortak bileşenler ----------
  const tile = (label, value) => el('div', { class: 'tile' }, el('dt', { text: label }), el('dd', { text: value }));
  const emptyNote = (text) => el('p', { class: 'empty panel', text });
  const notice = (text) => el('div', { class: 'notice', role: 'status' }, el('p', { text }));
  const skeleton = () => el('div', { 'aria-busy': 'true', 'aria-label': 'Yükleniyor' }, Array.from({ length: 6 }, () => el('div', { class: 'skel' })));
  const chip = (t, cls = 'chip') => el('span', { class: cls === 'tier' ? `chip tier ${tierClass(t)}` : cls, text: t });
  const portrait = (h, cls = 'portrait') =>
    h && h.small
      ? el('img', { class: cls, src: h.small, alt: '', title: h.name, width: 44, height: 44, loading: 'lazy', decoding: 'async' })
      : el('span', { class: 'portrait-ph', title: h ? h.name : '' });
  const heroCell = (h, fallback) =>
    h
      ? el('a', { class: 'hero-cell', href: '#kahraman-' + h.id }, portrait(h, 'portrait sm'), el('span', { text: h.name }))
      : el('span', { text: fallback || '—' });
  const itemCell = (it) =>
    el('div', { class: 'item-cell' },
      it.img ? el('img', { class: 'item-img', src: it.img, alt: '', width: 36, height: 36, loading: 'lazy', decoding: 'async' }) : el('span', { class: 'item-img' }),
      el('span', { text: it.name }));
  const heroCard = (h, meta) =>
    el('a', { class: 'hcard', href: '#kahraman-' + h.id },
      h.card ? el('img', { src: h.card, alt: '', width: 240, height: 320, loading: 'lazy', decoding: 'async' }) : null,
      el('span', { class: 'name', text: h.name }),
      el('span', { class: 'meta' }, meta));
  const avatarImg = (src) => (src && /^https:\/\//.test(src) ? el('img', { src, alt: '', width: 36, height: 36, loading: 'lazy' }) : null);
  const safeHttps = (href) => (/^https:\/\//.test(href || '') ? href : null);

  function rankLabel(avg, ranks) {
    if (avg == null) return null;
    const b = Math.round(avg), tier = Math.floor(b / 10), sub = b % 10, r = ranks[tier];
    if (!r) return null;
    return el('span', { class: 'rank-inline' },
      r.large ? el('img', { src: r.large, alt: '', width: 28, height: 28, loading: 'lazy' }) : null,
      el('span', { text: sub ? `${r.name} ${sub}` : r.name }));
  }

  function select(opts, value, onChange, label) {
    return el('label', { class: 'field' }, el('span', { text: label }),
      el('select', { onchange: (e) => onChange(e.target.value) },
        opts.map(([v, t]) => el('option', { value: v, selected: String(v) === String(value) }, t))));
  }
  function search(value, onInput, label, placeholder) {
    return el('label', { class: 'field grow' }, el('span', { text: label }),
      el('input', { type: 'search', value, placeholder, autocomplete: 'off', spellcheck: 'false', oninput: (e) => onInput(e.target.value) }));
  }

  // Tablo: sıralanabilir başlıklar. Sıralama durumu ctx.state.sort içinde tutulur.
  function dataTable(ctx, key, cols, rows, def) {
    const sorts = (ctx.state.sort = ctx.state.sort || {});
    const cur = sorts[key] || def;
    const col = cols.find((c) => c.k === cur.k) || cols[0];
    const sorted = rows.slice().sort((a, b) => {
      const x = col.val(a), y = col.val(b);
      if (x == null || y == null) return (x == null) - (y == null);
      const r = typeof x === 'string' ? x.localeCompare(y, 'tr') : x - y;
      return r * cur.dir;
    });
    const head = el('tr', null, cols.map((c) => {
      const on = c.k === col.k;
      const arrow = on ? (cur.dir > 0 ? ' ▲' : ' ▼') : '';
      return el('th', { scope: 'col', class: c.num ? 'num' : null, 'aria-sort': on ? (cur.dir > 0 ? 'ascending' : 'descending') : 'none' },
        c.sort === false ? c.label : el('button', {
          class: 'th-btn', type: 'button',
          onclick: () => { sorts[key] = { k: c.k, dir: on ? -cur.dir : (c.num ? -1 : 1) }; ctx.paint(); },
        }, c.label + arrow));
    }));
    const body = sorted.map((r) => el('tr', null, cols.map((c) => el('td', { class: c.num ? 'num' : null }, c.cell(r)))));
    return el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('thead', null, head), el('tbody', null, body)));
  }

  // Kopyala düğmesi: navigator.clipboard tıklama içinde çağrılır; olmazsa metni seçer.
  function selectAndCopy(node) {
    try {
      const range = document.createRange();
      range.selectNodeContents(node);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return document.execCommand('copy');
    } catch (e) { return false; }
  }
  function copyBtn(codeEl, text) {
    const btn = el('button', { class: 'btn', type: 'button', text: 'Kopyala' });
    btn.addEventListener('click', async () => {
      let ok = false;
      try {
        if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; }
      } catch (e) { ok = false; }
      if (!ok) ok = selectAndCopy(codeEl);
      btn.textContent = ok ? 'Kopyalandı' : 'Seçildi';
      setTimeout(() => { btn.textContent = 'Kopyala'; }, 2000);
    });
    return btn;
  }
  function buildCard(b, tags, heroes, showHero) {
    const idCode = el('code', { class: 'build-id', text: String(b.id) });
    const hero = heroes && heroes[b.hero];
    const tagNodes = b.tags.filter((t) => tags[t]).map((t) => el('span', { class: 'chip', text: tags[t].label }));
    return el('li', { class: 'build' },
      showHero && hero ? el('a', { class: 'build-hero', href: '#kahraman-' + b.hero }, portrait(hero, 'portrait sm'), el('span', { text: hero.name })) : null,
      el('h3', { text: b.name || 'İsimsiz build' }),
      el('p', { class: 'meta muted' },
        `Haftalık oy: ${fmtInt(b.votes)}`,
        b.author ? [' · ', el('a', { href: '#oyuncu-' + b.author, text: 'Yazar profili' })] : null),
      tagNodes.length ? el('div', { class: 'tags' }, tagNodes) : null,
      el('div', { class: 'build-id-row' }, el('span', { class: 'muted', text: 'Build ID' }), idCode, copyBtn(idCode, String(b.id))));
  }

  // ---------- Görünümler ----------
  // build(get, ctx) veriyi getirir; render(data, ctx) ctx.body'yi yazar, ctx.head'i bir kez doldurur.
  const VIEWS = {};

  // Kahraman tier listesi
  VIEWS.tier = {
    title: 'Kahraman Tier Listesi', every: VIEW_EVERY,
    async build(get, ctx) {
      const st = Object.assign({ mode: 'normal', days: 7, band: '' }, ctx.state);
      const [heroes, ranks, cur, prev, info] = await Promise.all([
        get(api(URL_HEROES, { language: LANG, only_active: true }), { slim: slim.heroes }),
        get(api(URL_RANKS, { language: LANG }), { slim: slim.ranks }),
        get(heroStatsUrl(st.mode, st.days, st.band)),
        get(heroStatsUrl(st.mode, st.days, st.band, true)),
        get(api('/v1/info'), { slim: slim.info }),
      ]);
      return { heroes: byKey(heroes, 'id'), ranks, cur: statsById(cur, st.mode), prev: statsById(prev, st.mode), info, ...st };
    },
    render(d, ctx) {
      const st = ctx.state;
      if (!ctx.headDone) {
        ctx.headDone = true;
        ctx.head.append(
          el('p', { class: 'lede', text: 'Kahramanların kazanma oranı, seçilme oranı ve bir önceki döneme göre değişimi.' }),
          el('div', { class: 'filters' },
            select(Object.entries(MODES).map(([k, m]) => [k, m.label]), d.mode, (v) => { st.mode = v; ctx.reload(); }, 'Oyun modu'),
            select([['', 'Tüm rütbeler'], ...d.ranks.filter((r) => r.tier > 0).map((r) => [String(r.tier), r.name])], d.band, (v) => { st.band = v; ctx.reload(); }, 'Rütbe aralığı'),
            select([['7', 'Son 7 gün'], ['30', 'Son 30 gün']], String(d.days), (v) => { st.days = Number(v); ctx.reload(); }, 'Zaman')));
      }
      const rows = Object.values(d.heroes)
        .map((h) => ({ h, c: d.cur[h.id], p: d.prev[h.id] }))
        .filter((r) => r.c && r.c.matches > 0)
        .map((r) => ({ ...r, tier: tierOf(r.c.wr), delta: r.p && r.p.wr != null ? r.c.wr - r.p.wr : null }));
      const top = rows.slice().sort((a, b) => b.c.wr - a.c.wr).slice(0, 3);
      const deltaCell = (x) => {
        if (x == null) return '—';
        const cls = x > 0 ? 'win' : x < 0 ? 'lose' : 'muted';
        const sign = x > 0 ? '▲ ' : x < 0 ? '▼ ' : '= ';
        return el('span', { class: cls, text: sign + fmtDec(Math.abs(x * 100), 2) + ' puan' });
      };
      const cols = [
        { k: 'name', label: 'Kahraman', val: (r) => r.h.name, cell: (r) => heroCell(r.h) },
        { k: 'tier', label: 'Tier', val: (r) => tierRank(r.tier), cell: (r) => chip(r.tier, 'tier') },
        { k: 'wr', label: 'Kazanma oranı', num: true, val: (r) => r.c.wr, cell: (r) => fmtPct(r.c.wr) },
        { k: 'pick', label: 'Seçilme oranı', num: true, val: (r) => r.c.pick, cell: (r) => fmtPct(r.c.pick) },
        { k: 'matches', label: 'Maç', num: true, val: (r) => r.c.matches, cell: (r) => fmtInt(r.c.matches) },
        { k: 'delta', label: 'Değişim', num: true, val: (r) => r.delta, cell: (r) => deltaCell(r.delta) },
      ];
      const rule = TIERS.slice(0, -1).map(([t, m]) => `${t}: %${fmtDec(m * 100, 1)} ve üzeri`).join(', ') + ', bunların altı D.';
      put(ctx.body, 
        d.info && d.info.perDay != null
          ? el('p', { class: 'banner' }, el('strong', { text: fmtInt(d.info.perDay) }), el('span', { text: 'günde işlenen maç' }))
          : null,
        top.length
          ? el('ol', { class: 'cards top3', 'aria-label': 'En iyi üç kahraman' },
            top.map((r, i) => el('li', null, heroCard(r.h, [el('span', { text: `${i + 1}. sıra` }), el('span', { text: fmtPct(r.c.wr) })]))))
          : null,
        rows.length
          ? [dataTable(ctx, 'tier', cols, rows, { k: 'wr', dir: -1 }),
            el('p', { class: 'note', text: `Tier kuralı (kazanma oranına göre): ${rule} Seçilme oranı, kahramanın seçildiği maçların yüzdesidir. Değişim, aynı uzunluktaki bir önceki dönemle farktır.` })]
          : emptyNote('Bu filtre için veri yok.'));
    },
  };

  // Kahramanlar ızgarası
  VIEWS.heroes = {
    title: 'Kahramanlar', every: VIEW_EVERY,
    async build(get) {
      const [heroes, cur] = await Promise.all([
        get(api(URL_HEROES, { language: LANG, only_active: true }), { slim: slim.heroes }),
        get(heroStatsUrl('normal', 7)),
      ]);
      return { heroes: byKey(heroes, 'id'), stats: statsById(cur, 'normal') };
    },
    render(d, ctx) {
      if (!ctx.headDone) {
        ctx.headDone = true;
        ctx.head.append(el('p', { class: 'lede', text: 'Tüm kahramanlar; son 7 gün, normal sıralamalı maçlar. Kazanma oranına göre sıralı.' }));
      }
      const list = Object.values(d.heroes)
        .filter((h) => d.stats[h.id] && d.stats[h.id].matches > 0)
        .sort((a, b) => d.stats[b.id].wr - d.stats[a.id].wr);
      put(ctx.body, list.length
        ? el('ul', { class: 'cards' }, list.map((h) => el('li', null, heroCard(h, [
          el('span', { text: fmtPct(d.stats[h.id].wr) }),
          el('span', { text: fmtInt(d.stats[h.id].matches) + ' maç' }),
        ]))))
        : emptyNote('Kahraman verisi bulunamadı.'));
    },
  };

  // Kahraman sayfası
  VIEWS.hero = {
    title: 'Kahraman', every: VIEW_EVERY,
    async build(get, ctx) {
      const id = ctx.id, base = { ...MODES.normal.q, ...windowOf(7) };
      const [heroes, items, stats, heroItems, builds, tags, counters, synergy] = await Promise.all([
        get(api(URL_HEROES, { language: LANG, only_active: true }), { slim: slim.heroes }),
        get(api('/v1/assets/items/by-type/upgrade', { language: LANG }), { slim: slim.items }),
        get(heroStatsUrl('normal', 7)),
        get(api('/v1/analytics/item-stats', { bucket: 'no_bucket', hero_id: id, min_matches: 200, ...base })),
        get(api('/v1/builds', { hero_id: id, sort_by: 'weekly_favorites', sort_direction: 'desc', limit: 10, only_latest: true }), { slim: slim.builds }),
        get(api('/v1/assets/build-tags', { language: LANG }), { slim: slim.tags }),
        get(api('/v1/analytics/hero-counter-stats', { ...base, same_lane_filter: true, min_matches: 200 }), { persist: false }),
        get(api('/v1/analytics/hero-synergy-stats', { ...base, same_lane_filter: true, min_matches: 200 }), { persist: false }),
      ]);
      const heroMap = byKey(heroes, 'id');
      const hero = heroMap[id];
      if (!hero) throw new HttpError('http', 404);
      const itemMap = byKey(items, 'id');
      const best = heroItems
        .filter((r) => itemMap[r.item_id] && r.matches >= 200)
        .map((r) => ({ it: itemMap[r.item_id], m: r.matches, wr: r.wins / r.matches }))
        .sort((a, b) => b.wr - a.wr).slice(0, 8);
      const vs = counters
        .filter((r) => Number(r.hero_id) === id && r.matches_played >= 200 && heroMap[r.enemy_hero_id])
        .map((r) => ({ h: heroMap[r.enemy_hero_id], wr: r.wins / r.matches_played }))
        .sort((a, b) => a.wr - b.wr);
      const syn = synergy
        .filter((r) => (Number(r.hero_id1) === id || Number(r.hero_id2) === id) && r.matches_played >= 200)
        .map((r) => ({ h: heroMap[Number(r.hero_id1) === id ? r.hero_id2 : r.hero_id1], wr: r.wins / r.matches_played }))
        .filter((x) => x.h)
        .sort((a, b) => b.wr - a.wr).slice(0, 5);
      return {
        hero, st: statsById(stats, 'normal')[id] || null,
        best, hard: vs.slice(0, 5), easy: vs.slice(-5).reverse(), syn, builds, tags: byKey(tags, 'id'), heroes: heroMap,
      };
    },
    render(d, ctx) {
      const h = d.hero, s = d.st || {};
      const duo = (title, list, fmt) => el('div', null,
        el('h3', { text: title }),
        list.length
          ? el('ul', { class: 'list' }, list.map((x) => el('li', null, heroCell(x.h), el('span', { class: 'val', text: fmt(x) }))))
          : emptyNote('Yeterli veri yok (en az 200 maç).'));
      if (!ctx.headDone) {
        ctx.headDone = true;
        put(ctx.head, el('a', { class: 'back', href: '#kahramanlar', text: '← Kahramanlar' }));
      }
      put(ctx.body, 
        el('section', { class: 'hero-top' },
          h.card ? el('img', { class: 'portrait lg', src: h.card, alt: h.name, width: 160, height: 213 }) : null,
          el('div', null,
            el('h1', { class: 'page-title', text: h.name }),
            el('p', { class: 'muted' }, chip(HERO_TYPES[h.type] || 'Kahraman')),
            h.role ? el('p', { class: 'role', text: h.role }) : null,
            h.play ? el('p', { class: 'role muted', text: h.play }) : null)),
        el('p', { class: 'note', text: 'Son 7 gün, normal sıralamalı maçlar.' }),
        el('dl', { class: 'tiles' },
          tile('Kazanma oranı', fmtPct(s.wr)),
          tile('Seçilme oranı', fmtPct(s.pick)),
          tile('Maç', fmtInt(s.matches)),
          tile('K / Ö / A (ort.)', s.k == null ? '—' : `${fmtDec(s.k)} / ${fmtDec(s.d)} / ${fmtDec(s.a)}`),
          tile('Ort. net değer', fmtInt(s.net))),
        el('h2', { class: 'section-title', text: 'En iyi eşyalar' }),
        d.best.length
          ? el('ul', { class: 'list' }, d.best.map((x) => el('li', null, itemCell(x.it),
            el('span', { class: 'val', text: `${fmtPct(x.wr)} · ${fmtInt(x.m)} maç` }))))
          : emptyNote('Bu kahraman için en az 200 maçlık eşya verisi yok.'),
        el('h2', { class: 'section-title', text: "Popüler build'ler" }),
        d.builds.length
          ? el('ul', { class: 'builds' }, d.builds.map((b) => buildCard(b, d.tags, d.heroes, false)))
          : emptyNote("Bu kahraman için build bulunamadı."),
        el('h2', { class: 'section-title', text: 'Karşılaşmalar (aynı hat)' }),
        el('div', { class: 'two' },
          duo('En zor rakipler', d.hard, (x) => fmtPct(x.wr) + ' galibiyet'),
          duo('En kolay rakipler', d.easy, (x) => fmtPct(x.wr) + ' galibiyet')),
        el('h2', { class: 'section-title', text: 'İyi sinerji (takım arkadaşları)' }),
        el('div', { class: 'two' }, duo('En iyi ikililer', d.syn, (x) => fmtPct(x.wr) + ' galibiyet')));
    },
  };

  // Eşyalar
  VIEWS.items = {
    title: 'Eşyalar', every: VIEW_EVERY,
    async build(get) {
      const base = { ...MODES.normal.q, ...windowOf(7) };
      const [items, stats, heroStats] = await Promise.all([
        get(api('/v1/assets/items/by-type/upgrade', { language: LANG }), { slim: slim.items }),
        get(api('/v1/analytics/item-stats', { bucket: 'no_bucket', min_matches: 50, ...base })),
        get(heroStatsUrl('normal', 7)),
      ]);
      const total = heroStats.reduce((s, r) => s + Number(r.matches), 0) || 1;
      const itemMap = byKey(items, 'id');
      const rows = stats.filter((r) => itemMap[r.item_id]).map((r) => ({
        it: itemMap[r.item_id], m: r.matches, wr: r.wins / r.matches, use: r.players / total,
      }));
      return { rows };
    },
    render(d, ctx) {
      const st = ctx.state;
      if (!ctx.headDone) {
        ctx.headDone = true;
        ctx.head.append(
          el('p', { class: 'lede', text: 'Son 7 gün, normal sıralamalı maçlar, en az 50 maç. Kullanım: bu sürede eşyayı alan oyuncuların payı.' }),
          el('div', { class: 'filters' },
            search(st.q || '', (v) => { st.q = v; ctx.paint(); }, 'Eşya ara', 'Örn. Vampir'),
            select([['', 'Tüm kategoriler'], ...Object.entries(SLOT_NAME)], st.slot || '', (v) => { st.slot = v; ctx.paint(); }, 'Kategori'),
            select([['', 'Tüm kademeler'], ...[1, 2, 3, 4, 5].map((n) => [String(n), 'Kademe ' + n])], st.tier || '', (v) => { st.tier = v; ctx.paint(); }, 'Kademe')));
      }
      const q = lower(st.q);
      const rows = d.rows.filter((r) =>
        (!st.slot || r.it.slot === st.slot) &&
        (!st.tier || String(r.it.tier) === st.tier) &&
        (!q || lower(r.it.name).includes(q)));
      const cols = [
        { k: 'name', label: 'Eşya', val: (r) => r.it.name, cell: (r) => itemCell(r.it) },
        { k: 'slot', label: 'Kategori', val: (r) => SLOT_NAME[r.it.slot] || '', cell: (r) => SLOT_NAME[r.it.slot] || '—' },
        { k: 'tier', label: 'Kademe', num: true, val: (r) => r.it.tier, cell: (r) => (r.it.tier ? String(r.it.tier) : '—') },
        { k: 'cost', label: 'Fiyat', num: true, val: (r) => r.it.cost, cell: (r) => fmtInt(r.it.cost) },
        { k: 'wr', label: 'Kazanma oranı', num: true, val: (r) => r.wr, cell: (r) => fmtPct(r.wr) },
        { k: 'use', label: 'Kullanım', num: true, val: (r) => r.use, cell: (r) => fmtPct(r.use) },
      ];
      put(ctx.body, rows.length
        ? dataTable(ctx, 'items', cols, rows, { k: 'wr', dir: -1 })
        : emptyNote('Bu filtrelerle eşya yok.'));
    },
  };

  // Sıralama (Valve liderlik tablosu)
  VIEWS.leaderboard = {
    title: 'Sıralama', every: VIEW_EVERY,
    async build(get, ctx) {
      const region = ctx.state.region || 'Europe';
      const [heroes, board] = await Promise.all([
        get(api(URL_HEROES, { language: LANG, only_active: true }), { slim: slim.heroes }),
        get(api(`/v1/leaderboard/${region}`), { slim: slim.board }),
      ]);
      return { heroes: byKey(heroes, 'id'), board, region };
    },
    render(d, ctx) {
      const st = ctx.state;
      if (!ctx.headDone) {
        ctx.headDone = true;
        ctx.head.append(
          el('p', { class: 'lede', text: 'Valve sıralaması. Liste saatte bir güncellenir; bölgeler ayrı tutulur.' }),
          el('div', { class: 'btn-row', role: 'group', 'aria-label': 'Bölge' },
            REGIONS.map(([k, t]) => el('button', { class: 'btn', type: 'button', 'aria-pressed': String(k === d.region), onclick: () => { st.region = k; ctx.reload(); } }, t))),
          el('div', { class: 'filters' }, search(st.q || '', (v) => { st.q = v; ctx.paint(); }, 'Oyuncu ara', 'İsim')));
      }
      const q = lower(st.q);
      const rows = d.board.filter((e) => !q || lower(e.name).includes(q));
      const playerCell = (e) => e.ids.length === 1
        ? el('a', { class: 'player-cell', href: '#oyuncu-' + e.ids[0], text: e.name || 'İsimsiz oyuncu' })
        : el('span', { text: e.name || 'İsimsiz oyuncu' });
      const cols = [
        { k: 'rank', label: '#', num: true, val: (e) => e.rank, cell: (e) => String(e.rank) },
        { k: 'name', label: 'Oyuncu', val: (e) => e.name || '', cell: playerCell },
        { k: 'heroes', label: 'En çok oynadığı kahramanlar', sort: false, val: (e) => e.heroes.length,
          cell: (e) => el('span', { class: 'portraits' }, e.heroes.slice(0, 3).map((id) => portrait(d.heroes[id], 'portrait sm'))) },
      ];
      put(ctx.body, 
        el('p', { class: 'note', text: `${fmtInt(rows.length)} oyuncu gösteriliyor.` }),
        rows.length ? dataTable(ctx, 'board', cols, rows, { k: 'rank', dir: 1 }) : emptyNote('Eşleşen oyuncu yok.'));
    },
  };

  // Canlı maçlar
  function chooseMatches(active) {
    const seen = new Set(), list = [];
    for (const m of active) {
      const fresh = [...new Set(m.players.map((p) => p.acc))].filter((a) => a > 0 && !seen.has(a));
      if (seen.size + fresh.length > LIVE_PLAYER_CAP) break;
      fresh.forEach((a) => seen.add(a));
      list.push(m);
    }
    return { list, ids: [...seen] };
  }
  function matchCard(c, d) {
    const m = c.m, diff = m.nw[0] - m.nw[1];
    const mode = [m.match.includes('Unranked') ? 'Derecesiz' : 'Dereceli', m.game.includes('StreetBrawl') ? 'Street Brawl' : 'Normal'].join(' · ');
    const team = (no, label) => el('div', { class: 'team' },
      el('span', { class: 'muted', text: label }),
      el('span', { class: 'portraits' }, m.players.filter((p) => p.team === no).map((p) => portrait(d.heroes[p.hero], 'portrait sm'))));
    return el('article', { class: 'panel match' },
      el('div', { class: 'match-head' }, chip(mode), el('span', { class: 'muted', text: 'Süre ' + fmtDur(nowSec() - m.start) })),
      el('dl', { class: 'match-stats' },
        el('div', null, el('dt', { text: 'Ortalama rütbe' }), el('dd', null, rankLabel(c.avg, d.ranks) || '—')),
        el('div', null, el('dt', { text: 'İzleyici' }), el('dd', { text: fmtInt(m.spectators) })),
        el('div', null, el('dt', { text: 'Net değer farkı' }),
          el('dd', { text: diff ? `${fmtInt(Math.abs(diff))} · Takım ${diff > 0 ? 1 : 2} önde` : 'Eşit' }))),
      el('div', { class: 'teams' }, team(0, 'Takım 1'), team(1, 'Takım 2')));
  }
  VIEWS.live = {
    title: 'Canlı maçlar', every: LIVE_EVERY,
    tick(ctx) {
      if (!ctx.cd) return;
      if (document.hidden) { ctx.cd.textContent = 'Sekme gizliyken güncelleme duraklatıldı'; return; }
      const left = Math.max(0, Math.ceil((ctx.updated + LIVE_EVERY - Date.now()) / 1000));
      ctx.cd.textContent = `Sonraki güncelleme: ${left} sn`;
    },
    async build(get) {
      const [heroes, ranks, active] = await Promise.all([
        get(api(URL_HEROES, { language: LANG, only_active: true }), { slim: slim.heroes }),
        get(api(URL_RANKS, { language: LANG }), { slim: slim.ranks }),
        get(api('/v1/matches/active'), { slim: slim.active }),
      ]);
      const { list, ids } = chooseMatches(active);
      let badges = null;
      if (ids.length) {
        try {
          const rows = await get(api('/v1/players/rank', { account_ids: ids.join(',') }), { slim: slim.rankRows, persist: false });
          badges = {};
          for (const r of rows) badges[r.acc] = r.badge;
        } catch (e) { badges = null; } // rütbe alınamazsa bu alan gösterilmez
      }
      const heroMap = byKey(heroes, 'id');
      return {
        cards: list.map((m) => {
          const bs = badges ? m.players.map((p) => badges[p.acc]).filter((b) => b > 0) : [];
          return { m, avg: bs.length ? bs.reduce((a, b) => a + b, 0) / bs.length : null };
        }),
        total: active.length, shown: list.length, rankOk: !!badges,
        ranks: byKey(ranks, 'tier'), heroes: heroMap,
      };
    },
    render(d, ctx) {
      const st = ctx.state;
      if (!ctx.headDone) {
        ctx.headDone = true;
        ctx.cd = el('span', { class: 'countdown muted', 'aria-live': 'off' });
        ctx.head.append(el('p', { class: 'lede', text: 'İzlemeye açık maçlar. Yalnızca izleme sekmesinde görünen ilk 200 maç gelir; ortalama rütbe için tek istekte en fazla 1.000 oyuncu sorgulanır.' }), ctx.cd);
      }
      const dir = st.dir || -1;
      const sorted = d.cards.slice().sort((a, b) =>
        a.avg == null || b.avg == null ? (a.avg == null) - (b.avg == null) : (a.avg - b.avg) * dir);
      const toggle = el('button', { class: 'btn', type: 'button', onclick: () => { st.dir = -dir; ctx.paint(); } },
        dir < 0 ? 'Rütbe: yüksekten düşüğe' : 'Rütbe: düşükten yükseğe');
      const note = `${fmtInt(d.shown)} maç gösteriliyor (toplam ${fmtInt(d.total)}).` + (d.rankOk ? '' : ' Ortalama rütbe şu an alınamadı.');
      put(ctx.body, 
        el('div', { class: 'live-tools' }, el('p', { class: 'note', text: note }), toggle),
        sorted.length
          ? el('div', { class: 'matches-grid' }, sorted.map((c) => matchCard(c, d)))
          : emptyNote('Şu an izlenebilir maç yok.'));
      VIEWS.live.tick(ctx);
    },
  };

  // Rütbeler
  VIEWS.ranks = {
    title: 'Rütbeler', every: VIEW_EVERY,
    async build(get) {
      const end = bucketNow();
      const [ranks, dist] = await Promise.all([
        get(api(URL_RANKS, { language: LANG }), { slim: slim.ranks }),
        get(api('/v1/players/rank/distribution', { min_unix_timestamp: end - 30 * DAY, max_unix_timestamp: end })),
      ]);
      const counts = {};
      for (const r of dist) counts[Number(r.rank)] = (counts[Number(r.rank)] || 0) + Number(r.players);
      return { ranks: ranks.slice().sort((a, b) => a.tier - b.tier), counts };
    },
    render(d, ctx) {
      if (!ctx.headDone) {
        ctx.headDone = true;
        ctx.head.append(el('p', { class: 'lede', text: 'Son 30 gün: her oyuncunun son dereceli maçındaki rütbesi. Çubuklar en kalabalık rütbeye göre ölçeklenir.' }));
      }
      const total = d.ranks.reduce((s, r) => s + (d.counts[r.tier] || 0), 0);
      const max = Math.max(1, ...d.ranks.map((r) => d.counts[r.tier] || 0));
      put(ctx.body, 
        el('p', { class: 'note', text: `Toplam ${fmtInt(total)} oyuncu.` }),
        el('ol', { class: 'rank-list' }, d.ranks.map((r) => {
          const n = d.counts[r.tier] || 0;
          const fill = el('span', { class: 'fill' });
          fill.style.width = ((n / max) * 100).toFixed(2) + '%';
          return el('li', { class: 'rank-row' },
            r.large ? el('img', { src: r.large, alt: '', width: 40, height: 40, loading: 'lazy' }) : el('span'),
            el('span', { class: 'rank-name', text: r.name }),
            el('span', { class: 'rank-val', text: `${fmtPct(total ? n / total : null)} · ${fmtInt(n)}` }),
            el('span', { class: 'track', 'aria-hidden': 'true' }, fill));
        })));
    },
  };

  // Build'ler
  VIEWS.builds = {
    title: "Build'ler", every: VIEW_EVERY,
    async build(get, ctx) {
      const hero = ctx.state.hero || '';
      const [heroes, tags, builds] = await Promise.all([
        get(api(URL_HEROES, { language: LANG, only_active: true }), { slim: slim.heroes }),
        get(api('/v1/assets/build-tags', { language: LANG }), { slim: slim.tags }),
        get(api('/v1/builds', { hero_id: hero, sort_by: 'weekly_favorites', sort_direction: 'desc', limit: 30, only_latest: true }), { slim: slim.builds }),
      ]);
      return { heroes: byKey(heroes, 'id'), tags: byKey(tags, 'id'), builds, hero };
    },
    render(d, ctx) {
      const st = ctx.state;
      if (!ctx.headDone) {
        ctx.headDone = true;
        const list = Object.values(d.heroes).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'tr'));
        ctx.head.append(
          el('p', { class: 'lede', text: "En çok beğenilen build'ler (haftalık oy). Her build'in Build ID'sini kopyalayabilirsiniz." }),
          el('div', { class: 'filters' },
            select([['', 'Tüm kahramanlar'], ...list.map((h) => [String(h.id), h.name])], d.hero, (v) => { st.hero = v; ctx.reload(); }, 'Kahraman')));
      }
      put(ctx.body, d.builds.length
        ? el('ul', { class: 'builds' }, d.builds.map((b) => buildCard(b, d.tags, d.heroes, true)))
        : emptyNote("Bu seçim için build bulunamadı."));
    },
  };

  // Yamalar
  VIEWS.patches = {
    title: 'Yamalar', every: VIEW_EVERY,
    async build(get) {
      const list = await get(api('/v2/patches'), { slim: slim.patches });
      return { list: list.slice().sort((a, b) => new Date(b.date) - new Date(a.date)) };
    },
    render(d, ctx) {
      if (!ctx.headDone) {
        ctx.headDone = true;
        ctx.head.append(el('p', { class: 'lede', text: 'Valve forumu ve Steam haber akışındaki son yama notları. Bağlantılar kaynak siteye açılır.' }));
      }
      put(ctx.body, d.list.length
        ? el('ol', { class: 'patch-list' }, d.list.map((p) => el('li', { class: 'patch' },
          el('div', { class: 'meta' },
            el('time', { datetime: p.date, text: dateFmt.format(new Date(p.date)) }),
            chip(p.source === 'forum' ? 'Forum' : 'Steam')),
          el('h3', { text: p.title || 'Başlıksız' }),
          safeHttps(p.link) ? el('a', { href: safeHttps(p.link), target: '_blank', rel: 'noopener', text: 'Yama notunu aç' }) : null)))
        : emptyNote('Yama notu bulunamadı.'));
    },
  };

  // Oyuncu: arama ve profil
  function parseQuery(s) {
    const digits = (s.match(/steamcommunity\.com\/profiles\/(\d+)/i) || [])[1] || (/^\d+$/.test(s) ? s : null);
    if (digits) {
      const n = BigInt(digits);
      const acc = n >= STEAM_BASE ? n - STEAM_BASE : n;
      return acc > 0n && acc <= 4294967295n ? { id: Number(acc) } : { error: 'Bu ID geçerli bir Steam hesabı değil.' };
    }
    const custom = s.match(/steamcommunity\.com\/id\/([^/?#\s]+)/i);
    let name = s;
    if (custom) { try { name = decodeURIComponent(custom[1]); } catch (e) { name = custom[1]; } }
    if (name.trim().length < 2) return { error: 'Geçerli bir ID, profil bağlantısı veya en az 2 harfli bir isim girin.' };
    return { name: name.trim() };
  }
  function submitPlayer(raw, ctx) {
    const v = raw.trim();
    ctx.state.input = v;
    if (!v) return;
    const p = parseQuery(v);
    if (p.error) { ctx.body.prepend(notice(p.error)); return; }
    if (p.id) {
      if (location.hash === '#oyuncu-' + p.id) ctx.reload(); else location.hash = '#oyuncu-' + p.id;
      return;
    }
    ctx.state.q = p.name;
    ctx.reload();
  }
  VIEWS.player = {
    title: 'Oyuncu', every: VIEW_EVERY,
    async build(get, ctx) {
      const id = ctx.id;
      if (!id) {
        const q = ctx.state.q;
        const results = q ? await get(api('/v1/players/steam-search', { search_query: q, limit: 20 }), { slim: slim.search, persist: false }) : null;
        return { id: null, q, results };
      }
      const [heroes, ranks, rank, steam, history] = await Promise.all([
        get(api(URL_HEROES, { language: LANG, only_active: true }), { slim: slim.heroes }),
        get(api(URL_RANKS, { language: LANG }), { slim: slim.ranks }),
        get(api(`/v1/players/${id}/rank`)),
        get(api('/v1/players/steam', { account_ids: id }), { slim: slim.steam }),
        get(api(`/v1/players/${id}/match-history`), { slim: slim.history }),
      ]);
      return { id, heroes: byKey(heroes, 'id'), ranks: byKey(ranks, 'tier'), rank, steam, history };
    },
    render(d, ctx) {
      const st = ctx.state;
      if (!ctx.headDone) {
        ctx.headDone = true;
        const input = el('input', { type: 'text', id: 'player-q', name: 'q', value: st.input || '', placeholder: 'Steam ID, SteamID64 veya profil bağlantısı', autocomplete: 'off', spellcheck: 'false' });
        ctx.head.append(
          el('form', { class: 'search', role: 'search', onsubmit: (e) => { e.preventDefault(); submitPlayer(input.value, ctx); } },
            el('label', { class: 'sr-only', for: 'player-q', text: 'Oyuncu ara' }),
            input,
            el('button', { class: 'btn', type: 'submit', text: 'Ara' })),
          el('p', { class: 'note', text: 'Steam hesap ID (ör. 12345678), SteamID64 (7656…), steamcommunity profil bağlantısı veya oyuncu adı.' }));
      }
      if (!d.id) {
        if (!d.q) { put(ctx.body, el('p', { class: 'muted', text: 'Bir oyuncu arayın; sonuçta rütbesi, Steam profili ve son maçları görünür.' })); return; }
        put(ctx.body, d.results.length
          ? el('ul', { class: 'results' }, d.results.map((p) => el('li', null, el('a', { href: '#oyuncu-' + p.id },
            avatarImg(p.avatar),
            el('span', { text: p.name || 'İsimsiz oyuncu' }),
            el('span', { class: 'muted', text: `· son 30 gün: ${fmtInt(p.last30)} maç` })))))
          : emptyNote(`"${d.q}" için sonuç yok.`));
        return;
      }
      const r = d.rank || {};
      const tier = r.rank || 0, sub = r.subrank || 0;
      const rankInfo = r.badge && d.ranks[tier] ? d.ranks[tier] : null;
      const rankImg = rankInfo ? (sub ? api(`/v1/assets/ranks/${tier}/${sub}/image`) : rankInfo.large) : null;
      const rankText = rankInfo ? `${rankInfo.name}${sub ? ' ' + sub : ''}` : 'Dereceli veri yok';
      const s = d.steam;
      const cols = [
        { k: 'hero', label: 'Kahraman', sort: false, val: (m) => (d.heroes[m.hero] || {}).name || '', cell: (m) => heroCell(d.heroes[m.hero], '#' + m.hero) },
        { k: 'res', label: 'Sonuç', sort: false, val: (m) => (OUTCOME[m.out] || ['', ''])[0], cell: (m) => el('span', { class: (OUTCOME[m.out] || [0, ''])[1] || 'muted', text: (OUTCOME[m.out] || ['Değerlendirilmedi'])[0] }) },
        { k: 'kda', label: 'K / Ö / A', sort: false, val: (m) => m.k, cell: (m) => `${m.k} / ${m.d} / ${m.a}` },
        { k: 'nw', label: 'Net değer', num: true, val: (m) => m.nw, cell: (m) => fmtInt(m.nw) },
        { k: 'dur', label: 'Süre', num: true, val: (m) => m.dur, cell: (m) => fmtDur(m.dur) },
        { k: 'date', label: 'Tarih', num: true, val: (m) => m.start, cell: (m) => dtFmt.format(new Date(m.start * 1000)) },
      ];
      put(ctx.body, 
        el('section', { class: 'panel profile' },
          el('div', { class: 'profile-top' },
            s && s.avatar ? el('img', { class: 'avatar', src: s.avatar, alt: '', width: 72, height: 72 }) : null,
            el('div', null,
              el('h2', { text: s && s.name ? s.name : `Hesap #${d.id}` }),
              el('p', { class: 'muted', text: `Hesap ID: ${d.id}` }),
              safeHttps(s && s.url) ? el('a', { href: safeHttps(s.url), target: '_blank', rel: 'noopener', text: 'Steam profilini aç' }) : null)),
          el('dl', { class: 'tiles' },
            el('div', { class: 'tile' }, el('dt', { text: 'Rütbe' }),
              el('dd', null, rankImg ? el('img', { src: rankImg, alt: '', width: 36, height: 36, loading: 'lazy' }) : null, el('span', { text: rankText }))),
            tile('Son 30 gün maç', s ? fmtInt(s.last30) : '—'))),
        el('h2', { class: 'section-title', text: 'Son maçlar' }),
        d.history.length
          ? dataTable(ctx, 'matches', cols, d.history, { k: 'date', dir: -1 })
          : emptyNote('Maç geçmişi bulunamadı.'));
    },
  };

  // ---------- Çalışma döngüsü ----------
  let current = null;
  let tok = 0;
  let timer = 0;
  let ticker = 0;
  const STATE = {};

  function stamp(ts) { $('#stamp').textContent = 'Son güncelleme: ' + hmFmt.format(new Date(ts)); }

  function showError(ctx, view, e, token) {
    const box = el('div', { class: 'notice error', role: 'alert' },
      el('p', { text: errMsg(e) }),
      el('button', { class: 'btn', type: 'button', onclick: () => refresh(ctx, view, token) }, 'Tekrar dene'));
    if (ctx.last) ctx.body.prepend(box); else put(ctx.body, box);
  }

  async function refresh(ctx, view, token) {
    if (token !== tok) return;
    try {
      const data = await view.build(fetchData, ctx);
      if (token !== tok) return;
      ctx.last = data;
      ctx.updated = Date.now();
      stamp(ctx.updated);
      view.render(data, ctx);
    } catch (e) {
      if (token !== tok) return;
      showError(ctx, view, e, token);
    }
  }

  async function mount(name, id) {
    clearInterval(timer);
    clearInterval(ticker);
    const token = ++tok;
    const view = VIEWS[name];
    const ctx = {
      id, token, state: (STATE[name] = STATE[name] || {}),
      head: el('div', { class: 'page-head' }), body: el('div', { class: 'body' }),
      last: null, updated: 0, headDone: false, cd: null,
    };
    ctx.paint = () => { if (token === tok && ctx.last) view.render(ctx.last, ctx); };
    ctx.reload = () => mount(name, id);
    current = { view, ctx };
    document.title = `${view.title} · Kilit`;
    ctx.head.append(el('h1', { class: 'page-title', text: view.title }));
    put(ctx.body, skeleton());
    $('#view').replaceChildren(ctx.head, ctx.body);

    // 1) Önbellekten hemen göster
    try {
      const data = await view.build(fromCache, ctx);
      if (token === tok) { ctx.last = data; view.render(data, ctx); }
    } catch (e) { /* önbellekte yok: ağ turu dolduracak */ }

    // 2) Ağdan tazele
    await refresh(ctx, view, token);
    if (token !== tok) return;
    timer = setInterval(() => { if (!document.hidden) refresh(ctx, view, token); }, view.every);
    if (view.tick) ticker = setInterval(() => view.tick(ctx), 1000);
  }

  function parseHash() {
    let h = location.hash.slice(1);
    try { h = decodeURIComponent(h); } catch (e) { /* bozuk kodlama */ }
    let m = h.match(/^kahraman-(\d+)$/);
    if (m) return { name: 'hero', id: Number(m[1]) };
    m = h.match(/^oyuncu-(\d+)$/);
    if (m) return { name: 'player', id: Number(m[1]) };
    if (h === 'kahraman' || h === 'kahramanlar') return { name: 'heroes' };
    const name = Object.keys(PATHS).find((k) => PATHS[k] === h) || 'tier';
    return { name, id: null };
  }

  function route() {
    const r = parseHash();
    document.querySelectorAll('#nav a').forEach((a) => {
      if (a.dataset.route === NAV_OF[r.name]) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    mount(r.name, r.id === undefined ? null : r.id);
  }

  // Başlık ve menü
  const menuBtn = $('#menu-btn');
  menuBtn.addEventListener('click', () => {
    const open = $('#nav').classList.toggle('open');
    menuBtn.setAttribute('aria-expanded', String(open));
  });
  document.querySelectorAll('#nav a').forEach((a) => a.addEventListener('click', () => {
    $('#nav').classList.remove('open');
    menuBtn.setAttribute('aria-expanded', 'false');
  }));
  $('#refresh').addEventListener('click', () => {
    if (current) refresh(current.ctx, current.view, current.ctx.token);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && current && Date.now() - current.ctx.updated > current.view.every) {
      refresh(current.ctx, current.view, current.ctx.token);
    }
  });

  pruneLS();
  window.addEventListener('hashchange', route);
  route();
})();
