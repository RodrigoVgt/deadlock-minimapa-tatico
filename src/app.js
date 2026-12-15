'use strict';
/*
 * Deadlock Minimapa Tático: replay 2D de partidas com desenho e anotações.
 * Dados: Deadlock API (comunitária, https://deadlock-api.com), sem vínculo com a Valve.
 */
(() => {
  const API = 'https://api.deadlock-api.com';
  const IS_DESKTOP = !!(window.desktop && window.desktop.isElectron);

  const TEAM = [
    { name: 'Hidden King', color: '#f0a43a', dim: 'rgba(240,164,58,0.35)' },
    { name: 'Archmother', color: '#4c8dff', dim: 'rgba(76,141,255,0.35)' },
  ];
  const PALETTE = ['#ffd23f', '#ff4d4d', '#3ddc84', '#4cc9ff', '#ffffff', '#ff7ad9', '#ff9f1c', '#14161a'];
  // team_objective_id -> chave em /v1/assets/map objective_positions
  const OBJ_KEYS = { 0: 'core', 1: 'tier1_1', 3: 'tier1_3', 4: 'tier1_4', 5: 'tier2_1', 7: 'tier2_3', 8: 'tier2_4', 9: 'titan' };
  // Lanes pelas cores das ziplines no jogo: 1 = amarela, 3 = azul, 4 = verde
  const LANE_NAME = { 1: 'lane amarela', 2: 'lane 2', 3: 'lane azul', 4: 'lane verde' };
  function objectiveName(id) {
    if (id === 0) return 'Patrono (núcleo)';
    if (id >= 1 && id <= 4) return `Guardião (${LANE_NAME[id]})`;
    if (id >= 5 && id <= 8) return `Walker (${LANE_NAME[id - 4]})`;
    if (id === 9) return 'Patrono';
    if (id === 10 || id === 11) return 'Santuário';
    if (id >= 12 && id <= 15) return `Guardião da base (${LANE_NAME[id - 11]})`;
    return `Objetivo ${id}`;
  }
  const TRAIL_S = 15;
  const MOMENT_WINDOW = 8; // um momento fica visível até 8 s antes/depois do seu tempo
  const MOMENT_SNAP = 2;   // desenhar a até 2 s de um momento existente entra nele

  // ---------- Estado ----------
  const S = {
    mapData: null, heroes: new Map(), items: null, lanes: [], towers: [],
    match: null, t: 0, playing: false, speed: 4,
    tool: 'move', color: PALETTE[0], width: 4,
    drawings: [], undo: [], overrides: {}, selected: new Set(),
    moments: [], // [{ t: segundos, note, export, imageId }]; desenhos com d.t pertencem ao momento t
    imgStore: new Map(), // imageId -> data URL (fora dos momentos, para o desfazer ficar leve)
    activeMomentT: undefined, momentsDirty: true,
    opts: { trails: true, deaths: true, objectives: true, lanes: true, names: false, chroma: false, layer: 'mid' },
    size: 600, draft: null, drag: null, dirty: true, lastBoardSec: -1,
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const canvas = $('map'), ctx = canvas.getContext('2d');
  const track = $('track'), tctx = track.getContext('2d');
  const stage = $('stage');

  // ---------- Utilidades ----------
  const fmt = (s) => {
    s = Math.max(0, Math.floor(s));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function setStatus(msg, isError = false) {
    const el = $('status');
    el.textContent = msg;
    el.classList.toggle('error', isError);
  }

  async function api(path) {
    const r = await fetch(API + path);
    if (!r.ok) {
      let detail = '';
      try { detail = (await r.json()).error || ''; } catch (_) { /* ignore */ }
      if (r.status === 404) throw new Error('Partida não encontrada na API (ID errado ou replay não registrado).');
      if (r.status === 503) throw new Error('A API está ocupada agora. Tente de novo em alguns segundos.');
      throw new Error(`Erro ${r.status} da API. ${detail}`);
    }
    return r.json();
  }

  const imgCache = new Map();
  function loadImg(url) {
    if (!url) return Promise.resolve(null);
    if (imgCache.has(url)) return imgCache.get(url);
    const p = new Promise((res) => {
      const i = new Image();
      if (IS_DESKTOP) i.crossOrigin = 'anonymous'; // o processo principal adiciona o cabeçalho CORS
      i.onload = () => res(i);
      i.onerror = () => res(null);
      i.src = url;
    });
    imgCache.set(url, p);
    return p;
  }
  const imgNow = new Map(); // url -> Image carregada (para desenho síncrono)
  async function preload(url) {
    const i = await loadImg(url);
    if (i) imgNow.set(url, i);
    S.dirty = true;
    return i;
  }

  // ---------- Coordenadas ----------
  // Mundo -> mapa normalizado (0..1). Validado contra trajetos e entidades da API.
  function worldToMap(x, y) {
    const R = S.mapData.radius;
    return { u: 0.5 + x / (2 * R), v: 0.5 - y / (2 * R) };
  }
  // A API dá o canto superior esquerdo do marcador: o Patrono (core) mede 30% x 8% do
  // minimapa e os demais 10% x 10%, então o centro é a posição + metade do tamanho.
  function objectiveToMap(team, id) {
    const key = OBJ_KEYS[id];
    const p = key && S.mapData.objective_positions[`team${team}_${key}`];
    if (!p) return null;
    const core = id === 0;
    return { u: p.left_relative + (core ? 0.15 : 0.05), v: p.top_relative + (core ? 0.04 : 0.05) };
  }

  // Torres do mapa (independe de partida: aparecem também sem partida carregada)
  function buildTowers() {
    S.towers = [];
    for (const team of [0, 1]) {
      for (const id of Object.keys(OBJ_KEYS).map(Number)) {
        const pos = objectiveToMap(team, id);
        if (pos) S.towers.push({ team, id, pos });
      }
    }
  }

  // Lanes: as ziplines da API são splines cúbicas. Cada trecho vai de P0[i] a P0[i+1];
  // P2[i] é a alça de saída e P1[i+1] a de chegada (deslocamentos em relação ao ponto).
  // Viram polilinhas em coordenadas do mapa (0..1), calculadas uma vez.
  function buildLanes() {
    S.lanes = [];
    for (const z of S.mapData.zipline_paths || []) {
      const o = z.origin, P0 = z.P0_points, P1 = z.P1_points, P2 = z.P2_points;
      if (!o || !P0 || P0.length < 2 || !P1 || !P2) continue;
      const W = (p) => worldToMap(o[0] + p[0], o[1] + p[1]);
      const pts = [];
      for (let i = 0; i < P0.length - 1; i++) {
        const a = P0[i], b = P0[i + 1];
        const c1 = [a[0] + P2[i][0], a[1] + P2[i][1]];
        const c2 = [b[0] + P1[i + 1][0], b[1] + P1[i + 1][1]];
        for (let s = i === 0 ? 0 : 1; s <= 12; s++) {
          const t = s / 12, mt = 1 - t;
          const x = mt * mt * mt * a[0] + 3 * mt * mt * t * c1[0] + 3 * mt * t * t * c2[0] + t * t * t * b[0];
          const y = mt * mt * mt * a[1] + 3 * mt * mt * t * c1[1] + 3 * mt * t * t * c2[1] + t * t * t * b[1];
          const m = W([x, y]);
          pts.push([m.u, m.v]);
        }
      }
      S.lanes.push({ color: z.color || '#888', pts });
    }
  }

  // ---------- Assets ----------
  async function loadAssets() {
    setStatus('Carregando mapa e heróis…');
    const [map, heroes] = await Promise.all([api('/v1/assets/map'), api('/v1/assets/heroes')]);
    S.mapData = map;
    buildLanes();
    buildTowers();
    for (const h of heroes) {
      const im = h.images || {};
      S.heroes.set(h.id, {
        id: h.id, name: h.name,
        token: im.minimap_image_webp || im.minimap_image || im.icon_image_small_webp || im.icon_image_small,
        icon: im.icon_image_small_webp || im.icon_image_small || im.minimap_image_webp,
      });
    }
    await preload(mapImageUrl());
    setStatus('Pronto. Digite o ID de uma partida, ou já desenhe no mapa.');
    S.dirty = true;
  }
  function mapImageUrl() {
    const im = S.mapData.images;
    return im[S.opts.layer] || im.minimap || im.plain;
  }
  async function ensureItems() {
    if (S.items) return;
    const list = await api('/v1/assets/items');
    S.items = new Map();
    for (const it of list) {
      if (it.type !== 'upgrade') continue;
      S.items.set(it.id, { name: it.name, slot: it.item_slot_type, img: it.shop_image_small_webp || it.image_webp || it.image || it.shop_image_webp });
    }
  }

  // ---------- Partida ----------
  async function loadMatch(id, restore) {
    id = String(id).trim();
    if (!/^\d+$/.test(id)) { setStatus('O ID da partida deve ser só números.', true); return; }
    autosaveTick(); // guarda o trabalho da partida atual antes de trocar
    hideRestoreOffer();
    try {
      if (!S.mapData) await loadAssets();
      setStatus(`Carregando partida ${id}…`);
      const meta = await api(`/v1/matches/${id}/metadata`);
      const mi = meta.match_info;
      if (!mi || !mi.match_paths || !mi.match_paths.paths) throw new Error('Esta partida não tem dados de posição dos jogadores.');
      setStatus('Carregando nomes e itens…');
      const ids = mi.players.map((p) => p.account_id).filter(Boolean);
      const [steam] = await Promise.all([
        api(`/v1/players/steam?account_ids=${ids.join(',')}`).catch(() => []),
        ensureItems().catch(() => { S.items = new Map(); }),
      ]);
      const names = new Map((steam || []).map((s) => [s.account_id, s.personaname]));
      S.match = processMatch(mi, names);
      S.t = 0; S.playing = false; S.drawings = []; S.undo = []; S.overrides = {}; S.selected.clear();
      S.moments = []; S.momentsDirty = true; S.imgStore = new Map();
      if (restore) applyRestore(restore);
      for (const p of S.match.players) { preload(p.hero.token); preload(p.hero.icon); }
      for (const p of S.match.players) for (const it of p.items) { const a = S.items.get(it.id); if (a) preload(a.img); }
      rememberMatch(id);
      const winner = mi.winning_team != null ? ` · vitória: ${TEAM[mi.winning_team] ? TEAM[mi.winning_team].name : '?'}` : '';
      setStatus(`Partida ${id} · ${fmt(S.match.duration)}${winner}`);
      $('matchInput').value = id;
      S.lastBoardSec = -1; S.dirty = true;
      updatePlayButton();
      autosaveLastSig = JSON.stringify(snapshot());
      if (!restore) offerRestore(id, false);
    } catch (err) {
      console.error(err);
      setStatus(err.message || String(err), true);
    }
  }

  function processMatch(mi, names) {
    const mp = mi.match_paths;
    const duration = mi.duration_s;
    const pathBySlot = new Map(mp.paths.map((p) => [p.player_slot, p]));
    const players = [];

    for (const pl of mi.players) {
      const raw = pathBySlot.get(pl.player_slot);
      const hero = S.heroes.get(pl.hero_id) || { id: pl.hero_id, name: `Herói ${pl.hero_id}`, token: null, icon: null };
      const deaths = (pl.death_details || []).map((d) => ({
        t: d.game_time_s,
        killer: d.killer_player_slot,
        pos: worldToMap(d.death_pos.x, d.death_pos.y),
        killerPos: d.killer_pos ? worldToMap(d.killer_pos.x, d.killer_pos.y) : null,
        dur: d.death_duration_s || 0,
      })).sort((a, b) => a.t - b.t);

      let path = null;
      if (raw && raw.x_pos && raw.x_pos.length) {
        const n = raw.x_pos.length;
        const u = new Float32Array(n), v = new Float32Array(n), alive = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          alive[i] = raw.health[i] > 0 ? 1 : 0;
          const x = raw.x_min + (raw.x_pos[i] / mp.x_resolution) * (raw.x_max - raw.x_min);
          const y = raw.y_min + (raw.y_pos[i] / mp.y_resolution) * (raw.y_max - raw.y_min);
          const m = worldToMap(x, y);
          u[i] = m.u; v[i] = m.v;
        }
        path = { n, u, v, alive, ...alignPath(alive, deaths, duration, mp.interval_s || 1) };
      }

      const stats = (pl.stats || []).map((s) => ({ t: s.time_stamp_s, nw: s.net_worth || 0, assists: s.assists || 0, level: s.level || 0 }));
      stats.unshift({ t: 0, nw: 0, assists: 0, level: 1 });
      const items = (pl.items || [])
        .filter((it) => S.items && S.items.has(it.item_id))
        .map((it) => ({ id: it.item_id, t: it.game_time_s, sold: it.sold_time_s || 0 }))
        .sort((a, b) => a.t - b.t);

      players.push({
        slot: pl.player_slot, team: pl.team, heroId: pl.hero_id, hero,
        name: names.get(pl.account_id) || hero.name,
        accountId: pl.account_id, path, deaths, stats, items,
        final: { k: pl.kills, d: pl.deaths, a: pl.assists, nw: pl.net_worth },
      });
    }
    players.sort((a, b) => a.team - b.team || a.slot - b.slot);
    const bySlot = new Map(players.map((p) => [p.slot, p]));

    const kills = [];
    for (const p of players) for (const d of p.deaths) kills.push({ ...d, victim: p.slot });
    kills.sort((a, b) => a.t - b.t);

    const objectives = (mi.objectives || [])
      .filter((o) => o.team_objective_id != null)
      .map((o) => ({ id: o.team_objective_id, team: o.team, t: o.destroyed_time_s || 0, pos: objectiveToMap(o.team, o.team_objective_id) }));
    const midBoss = (mi.mid_boss || []).map((b) => ({ t: b.destroyed_time_s, team: b.team_claimed }));
    // quando cada torre caiu (0 = não caiu), para desenhar o estado no tempo escolhido
    const towerFall = new Map(objectives.map((o) => [`${o.team}:${o.id}`, o.t]));

    return { id: mi.match_id, duration, players, bySlot, kills, objectives, midBoss, towerFall, winner: mi.winning_team };
  }

  // Os trajetos não têm carimbo de tempo: a amostra i nem sempre é o segundo i.
  // Seguindo a documentação da API, alinhamos usando as mortes (quedas de vida a 0).
  function alignPath(alive, deaths, duration, interval) {
    const n = alive.length;
    const drops = new Set();
    for (let i = 1; i < n; i++) if (alive[i - 1] && !alive[i]) drops.add(i);
    const base = 1 / interval;
    const candidates = [base];
    if (n > duration * base + 10) candidates.push((n - 1) / duration);
    let best = { k: base, s: 0, score: -1 };
    if (!deaths.length || !drops.size) return { k: base, s: 0 };
    for (const k of candidates) {
      for (let s = -120; s <= 120; s++) {
        let score = 0;
        for (const d of deaths) {
          const i = Math.round(k * d.t + s);
          if (drops.has(i) || drops.has(i + 1)) score++;
        }
        const better = score > best.score ||
          (score === best.score && k === best.k && Math.abs(s) < Math.abs(best.s));
        if (better) best = { k, s, score };
      }
    }
    return { k: best.k, s: best.s };
  }

  // Posição de um jogador no tempo t (com interpolação e sobrescrita manual)
  function playerState(p, t) {
    if (S.overrides[p.slot]) return { ...S.overrides[p.slot], alive: true, manual: true };
    const path = p.path;
    if (!path) return null;
    const f = clamp(path.k * t + path.s, 0, path.n - 1);
    const i0 = Math.floor(f), i1 = Math.min(path.n - 1, i0 + 1), a = f - i0;
    const al0 = path.alive[i0], al1 = path.alive[i1];
    if (al0 && al1) {
      const du = path.u[i1] - path.u[i0], dv = path.v[i1] - path.v[i0];
      if (du * du + dv * dv > 0.0064) { // salto grande (teleporte/respawn): não interpola
        const j = a < 0.5 ? i0 : i1;
        return { u: path.u[j], v: path.v[j], alive: true };
      }
      return { u: path.u[i0] + du * a, v: path.v[i0] + dv * a, alive: true };
    }
    const j = a < 0.5 ? i0 : i1;
    if (path.alive[j]) return { u: path.u[j], v: path.v[j], alive: true };
    // morto: posição da última morte
    let last = null;
    for (const d of p.deaths) { if (d.t <= t + 2) last = d; else break; }
    if (last) return { u: last.pos.u, v: last.pos.v, alive: false, respawn: Math.max(0, last.t + last.dur - t) };
    return null;
  }

  function trailPoints(p, t) {
    const path = p.path;
    if (!path || S.overrides[p.slot]) return [];
    const out = [];
    const f = clamp(path.k * t + path.s, 0, path.n - 1);
    const start = Math.max(0, Math.floor(f - TRAIL_S * path.k));
    for (let i = start; i <= Math.floor(f); i++) {
      if (!path.alive[i]) { out.push(null); continue; }
      out.push({ u: path.u[i], v: path.v[i], age: (f - i) / (TRAIL_S * path.k) });
    }
    return out;
  }

  function statsAt(p, t) {
    let k = 0, d = 0;
    for (const e of S.match.kills) {
      if (e.t > t) break;
      if (e.killer === p.slot) k++;
      if (e.victim === p.slot) d++;
    }
    let a = 0, nw = 0, lvl = 1;
    const st = p.stats;
    for (let i = 0; i < st.length; i++) {
      if (st[i].t <= t) { a = st[i].assists; lvl = st[i].level; nw = st[i].nw; }
      if (st[i].t > t) { const prev = st[i - 1]; const r = (t - prev.t) / (st[i].t - prev.t); nw = prev.nw + (st[i].nw - prev.nw) * r; break; }
    }
    const items = p.items.filter((it) => it.t <= t && (!it.sold || it.sold > t));
    return { k, d, a, nw, lvl, items };
  }

  // ---------- Renderização ----------
  // ex (opcional, para exportar): { t, momentT, bg, watermark }
  //   t: tempo a desenhar (padrão: tempo atual); momentT: momento cujos desenhos aparecem
  //   (padrão: o momento ativo); bg: cor de fundo; watermark: escreve partida e tempo no canto.
  function render(c = ctx, size = S.size, ex = null) {
    const W = size;
    const P = (m) => [m.u * W, m.v * W];
    c.save();
    c.clearRect(0, 0, W, W);
    if (ex && ex.bg) { c.fillStyle = ex.bg; c.fillRect(0, 0, W, W); }

    const mapImg = S.mapData && imgNow.get(mapImageUrl());
    if (mapImg) {
      c.save();
      // A imagem da API é uma silhueta quase preta: invertendo e escurecendo,
      // o chão fica cinza e as paredes escuras, legível no stream.
      c.filter = 'invert(1) brightness(0.34) contrast(1.5)';
      c.drawImage(mapImg, 0, 0, W, W);
      c.restore();
    }

    const m = S.match;
    const t = ex && ex.t != null ? ex.t : S.t;
    const unit = W / 1000;

    if (S.opts.lanes && S.lanes.length) {
      c.save();
      c.lineCap = 'round'; c.lineJoin = 'round';
      for (const ln of S.lanes) {
        c.beginPath();
        c.moveTo(ln.pts[0][0] * W, ln.pts[0][1] * W);
        for (let i = 1; i < ln.pts.length; i++) c.lineTo(ln.pts[i][0] * W, ln.pts[i][1] * W);
        c.strokeStyle = 'rgba(0,0,0,0.45)'; c.lineWidth = 6 * unit; c.stroke(); // contorno para destacar no mapa
        c.strokeStyle = ln.color; c.globalAlpha = 0.75; c.lineWidth = 3.4 * unit; c.stroke();
        c.globalAlpha = 1;
      }
      c.restore();
    }

    if (S.opts.objectives && S.towers.length) {
      for (const tw of S.towers) {
        const fall = m && m.towerFall ? m.towerFall.get(`${tw.team}:${tw.id}`) : 0;
        drawTower(c, tw, P(tw.pos), unit, !!(fall && fall <= t));
      }
    }

    if (m && S.opts.trails) {
      const only = S.selected.size ? S.selected : null;
      for (const p of m.players) {
        if (only && !only.has(p.slot)) continue;
        const pts = trailPoints(p, t);
        c.lineWidth = 2.2 * unit; c.lineCap = 'round';
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          if (!a || !b) continue;
          if ((a.u - b.u) ** 2 + (a.v - b.v) ** 2 > 0.0064) continue;
          c.strokeStyle = TEAM[p.team].color;
          c.globalAlpha = 0.65 * (1 - b.age);
          c.beginPath(); c.moveTo(...P(a)); c.lineTo(...P(b)); c.stroke();
        }
        c.globalAlpha = 1;
      }
    }

    if (m && S.opts.deaths) {
      for (const k of m.kills) {
        const age = t - k.t;
        if (age < 0 || age > 10) continue;
        const victim = m.bySlot.get(k.victim);
        const [x, y] = P(k.pos);
        const alpha = 1 - age / 10;
        const ring = (6 + age * 5) * unit;
        c.globalAlpha = alpha;
        c.strokeStyle = victim ? TEAM[victim.team].color : '#fff';
        c.lineWidth = 2 * unit;
        if (age < 2.5) { c.beginPath(); c.arc(x, y, ring, 0, Math.PI * 2); c.stroke(); }
        c.strokeStyle = '#ff3b3b'; c.lineWidth = 3 * unit;
        const s = 6 * unit;
        c.beginPath(); c.moveTo(x - s, y - s); c.lineTo(x + s, y + s); c.moveTo(x + s, y - s); c.lineTo(x - s, y + s); c.stroke();
        c.globalAlpha = 1;
      }
    }

    if (m) {
      const R = 15 * unit;
      const order = [...m.players].sort((a, b) => (S.selected.has(a.slot) ? 1 : 0) - (S.selected.has(b.slot) ? 1 : 0));
      for (const p of order) {
        const st = playerState(p, t);
        if (!st) continue;
        const [x, y] = P(st);
        const col = TEAM[p.team].color;
        if (!st.alive) {
          c.globalAlpha = 0.55;
          drawToken(c, p, x, y, R * 0.75, '#555', true);
          c.globalAlpha = 1;
          c.fillStyle = '#fff'; c.font = `700 ${11 * unit}px system-ui, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
          if (st.respawn > 0) c.fillText(Math.ceil(st.respawn), x, y);
          continue;
        }
        if (S.selected.has(p.slot)) {
          c.fillStyle = 'rgba(232,196,106,0.25)';
          c.beginPath(); c.arc(x, y, R * 1.7, 0, Math.PI * 2); c.fill();
        }
        drawToken(c, p, x, y, R, col, false);
        if (st.manual) {
          c.fillStyle = '#fff'; c.strokeStyle = '#000'; c.lineWidth = 1.5 * unit;
          c.beginPath(); c.arc(x + R * 0.8, y - R * 0.8, 4 * unit, 0, Math.PI * 2); c.fill(); c.stroke();
        }
        if (S.opts.names) {
          c.font = `600 ${11 * unit}px system-ui, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'top';
          c.lineWidth = 3 * unit; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.fillStyle = '#fff';
          const label = p.name.length > 14 ? p.name.slice(0, 13) + '…' : p.name;
          c.strokeText(label, x, y + R + 2 * unit); c.fillText(label, x, y + R + 2 * unit);
        }
      }
    }

    const mt = ex && ex.momentT !== undefined ? ex.momentT : activeMomentT(S.t);
    for (const d of S.drawings) if (d.t == null || d.t === mt) drawShape(c, d, W);
    if (S.draft && !ex) drawShape(c, S.draft, W);

    if (ex && ex.watermark && m) {
      c.font = `700 ${16 * unit}px system-ui, sans-serif`; c.textAlign = 'left'; c.textBaseline = 'top';
      c.fillStyle = 'rgba(0,0,0,0.6)'; c.fillRect(10 * unit, 10 * unit, 190 * unit, 26 * unit);
      c.fillStyle = '#fff'; c.fillText(`Partida ${m.id} · ${fmt(t)}`, 16 * unit, 15 * unit);
    }
    c.restore();
  }

  // Torre: Guardião (círculo), Walker (círculo maior com anel), Patrono (losango grande).
  // Destruída: cinza com X, mantendo um contorno fino da cor do time.
  function drawTower(c, tw, [x, y], unit, dead) {
    const col = TEAM[tw.team].color;
    const big = tw.id === 0 || tw.id === 9;
    const walker = tw.id >= 5 && tw.id <= 8;
    const r = (big ? 12 : walker ? 10 : 7.5) * unit;
    c.save();
    c.lineWidth = 2 * unit;
    c.beginPath();
    if (big) { c.moveTo(x, y - r * 1.25); c.lineTo(x + r * 1.25, y); c.lineTo(x, y + r * 1.25); c.lineTo(x - r * 1.25, y); c.closePath(); }
    else c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = dead ? '#3a3d43' : col;
    c.strokeStyle = dead ? col : '#0b0b0b';
    c.globalAlpha = dead ? 0.85 : 1;
    c.fill(); c.stroke();
    c.globalAlpha = 1;
    if (walker && !dead) { // anel interno distingue o Walker do Guardião
      c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 1.6 * unit;
      c.beginPath(); c.arc(x, y, r * 0.55, 0, Math.PI * 2); c.stroke();
    }
    if (dead) {
      const s = r * 0.55;
      c.strokeStyle = '#d0d0d0'; c.lineWidth = 1.8 * unit;
      c.beginPath(); c.moveTo(x - s, y - s); c.lineTo(x + s, y + s); c.moveTo(x + s, y - s); c.lineTo(x - s, y + s); c.stroke();
    }
    c.restore();
  }

  function drawToken(c, p, x, y, R, ring, gray) {
    const img = imgNow.get(p.hero.token);
    c.save();
    c.beginPath(); c.arc(x, y, R, 0, Math.PI * 2);
    c.fillStyle = '#0b0d10'; c.fill();
    if (img) {
      c.save(); c.clip();
      if (gray) c.filter = 'grayscale(1)';
      c.drawImage(img, x - R, y - R, R * 2, R * 2);
      c.restore();
    } else {
      c.fillStyle = '#fff'; c.font = `700 ${R}px system-ui, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(p.hero.name.slice(0, 2), x, y);
    }
    c.lineWidth = Math.max(2, R * 0.2); c.strokeStyle = ring;
    c.beginPath(); c.arc(x, y, R, 0, Math.PI * 2); c.stroke();
    c.restore();
  }

  function drawingVisible(d) {
    return d.t == null || d.t === activeMomentT(S.t);
  }

  // ---------- Momentos ----------
  // Só um momento aparece por vez: o mais próximo do tempo atual, dentro de ±MOMENT_WINDOW.
  function activeMomentT(t) {
    let best, bd = MOMENT_WINDOW + 1e-6;
    for (const mo of S.moments) {
      const d = Math.abs(mo.t - t);
      if (d <= bd) { bd = d; best = mo.t; }
    }
    return best;
  }
  function momentByT(t) { return S.moments.find((mo) => mo.t === t); }
  // Momento para um desenho novo: reaproveita um a até MOMENT_SNAP s, senão cria um.
  function ensureMoment(t) {
    let near = null, bd = MOMENT_SNAP + 1e-6;
    for (const mo of S.moments) { const d = Math.abs(mo.t - t); if (d <= bd) { bd = d; near = mo; } }
    if (near) return { moment: near, created: false };
    const mo = { t: Math.round(t), note: '', export: true };
    S.moments.push(mo);
    S.moments.sort((a, b) => a.t - b.t);
    S.momentsDirty = true;
    return { moment: mo, created: true };
  }
  // Remove momentos que ficaram sem desenho e sem texto.
  function pruneMoments() {
    const used = new Set(S.drawings.filter((d) => d.t != null).map((d) => d.t));
    const before = S.moments.length;
    S.moments = S.moments.filter((mo) => used.has(mo.t) || (mo.note && mo.note.trim()) || mo.imageId);
    if (S.moments.length !== before) S.momentsDirty = true;
  }
  function deleteMoment(t) {
    pushUndo();
    S.moments = S.moments.filter((mo) => mo.t !== t);
    S.drawings = S.drawings.filter((d) => d.t !== t);
    S.momentsDirty = true; S.dirty = true;
  }
  function addMomentHere() {
    if (!S.match) { setStatus('Carregue uma partida antes de criar momentos.', true); return; }
    pushUndo();
    const { moment } = ensureMoment(S.t);
    S.t = moment.t; S.playing = false; updatePlayButton();
    // desenhos soltos feitos neste mesmo tempo (de versões antigas) entram no momento
    let adopted = 0;
    for (const d of S.drawings) {
      if (d.t == null && d.at != null && Math.abs(d.at - moment.t) <= MOMENT_SNAP) { d.t = moment.t; adopted++; }
    }
    if (adopted) setStatus(`${adopted} desenho${adopted === 1 ? '' : 's'} feito${adopted === 1 ? '' : 's'} neste tempo entr${adopted === 1 ? 'ou' : 'aram'} no momento ${fmt(moment.t)}.`);
    showTab('moments');
    S.momentsDirty = true; S.dirty = true;
    renderMoments();
    const ta = document.querySelector(`#momentList [data-mt="${moment.t}"] textarea`);
    if (ta) ta.focus();
  }
  // ---------- Imagem anexada ao momento (uma por momento) ----------
  // Reduzida para no máximo 1600 px de largura (a largura da exportação) e salva em JPEG,
  // para não pesar no salvamento automático nem no arquivo da análise.
  const IMG_MAX_W = 1600, IMG_MAX_H = 2000;
  async function imageFileToDataURL(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const k = Math.min(1, IMG_MAX_W / img.naturalWidth, IMG_MAX_H / img.naturalHeight);
      const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const c = cv.getContext('2d');
      c.fillStyle = '#0d0f12'; c.fillRect(0, 0, w, h); // fundo para PNG com transparência
      c.drawImage(img, 0, 0, w, h);
      return cv.toDataURL('image/jpeg', 0.88);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function imageFromTransfer(dt) {
    if (!dt) return null;
    for (const it of dt.items || []) if (it.kind === 'file' && /^image\//.test(it.type)) return it.getAsFile();
    for (const f of dt.files || []) if (/^image\//.test(f.type)) return f;
    return null;
  }
  // t: tempo do momento (se ele não existir mais, ou t for null, usa/cria o momento em atT).
  // A imagem é lida antes; o momento só é escolhido depois, quando ela já está pronta.
  async function setMomentImage(t, file, atT) {
    if (!file || !S.match) return;
    setStatus('Anexando imagem…');
    let data;
    try { data = await imageFileToDataURL(file); } catch (err) {
      console.error(err);
      setStatus('Não consegui ler essa imagem.', true);
      return;
    }
    if (!S.match) return;
    pushUndo();
    let mo = t != null ? momentByT(t) : null;
    if (!mo) mo = ensureMoment(t != null ? t : atT).moment;
    const id = 'img-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    S.imgStore.set(id, data);
    mo.imageId = id;
    S.momentsDirty = true; S.dirty = true;
    showTab('moments');
    setStatus(`Imagem anexada ao momento ${fmt(mo.t)}.`);
  }
  function removeMomentImage(t) {
    const mo = momentByT(t);
    if (!mo || !mo.imageId) return;
    pushUndo();
    mo.imageId = null; // a imagem fica no imgStore para o Ctrl+Z conseguir trazer de volta
    S.momentsDirty = true; S.dirty = true;
    setStatus(`Imagem removida do momento ${fmt(t)}.`);
  }
  // Ctrl+V fora de um campo: vai para o momento ativo, ou cria um no tempo atual
  function pasteImageHere(file) {
    if (!S.match) { setStatus('Carregue uma partida antes de anexar imagens.', true); return; }
    const t = activeMomentT(S.t);
    setMomentImage(t === undefined ? null : t, file, S.t);
  }

  // Desenhos fixos (sem momento) aparecem em todos os tempos; este botão os prende ao momento atual.
  function looseDrawings() { return S.drawings.filter((d) => d.t == null); }
  function adoptLooseHere() {
    const loose = looseDrawings();
    if (!S.match || !loose.length) return;
    pushUndo();
    const { moment } = ensureMoment(S.t);
    for (const d of loose) d.t = moment.t;
    S.t = moment.t; S.playing = false; updatePlayButton();
    S.momentsDirty = true; S.dirty = true;
    setStatus(`${loose.length} desenho${loose.length === 1 ? '' : 's'} fixo${loose.length === 1 ? '' : 's'} agora pertence${loose.length === 1 ? '' : 'm'} ao momento ${fmt(moment.t)}.`);
  }
  function jumpMoment(dir) {
    if (!S.moments.length) return;
    const cur = S.t;
    const target = dir > 0
      ? S.moments.find((mo) => mo.t > cur + 0.5)
      : [...S.moments].reverse().find((mo) => mo.t < cur - 0.5);
    if (!target) return;
    S.playing = false; updatePlayButton();
    seek(target.t);
  }

  function drawShape(c, d, W) {
    const unit = W / 1000;
    const lw = d.w * unit;
    const pts = d.pts.map((p) => [p[0] * W, p[1] * W]);
    c.save();
    c.strokeStyle = d.color; c.fillStyle = d.color; c.lineWidth = lw; c.lineCap = 'round'; c.lineJoin = 'round';
    c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 3 * unit;
    if (d.type === 'pen') {
      c.beginPath(); c.moveTo(...pts[0]); for (const p of pts.slice(1)) c.lineTo(...p); c.stroke();
    } else if (d.type === 'line' || d.type === 'arrow') {
      const [a, b] = pts;
      c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke();
      if (d.type === 'arrow') {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const h = Math.max(12 * unit, lw * 3.2);
        c.beginPath();
        c.moveTo(b[0], b[1]);
        c.lineTo(b[0] - h * Math.cos(ang - 0.45), b[1] - h * Math.sin(ang - 0.45));
        c.lineTo(b[0] - h * Math.cos(ang + 0.45), b[1] - h * Math.sin(ang + 0.45));
        c.closePath(); c.fill();
      }
    } else if (d.type === 'rect') {
      const [a, b] = pts;
      c.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    } else if (d.type === 'circle') {
      const [a, b] = pts;
      c.beginPath(); c.arc(a[0], a[1], Math.hypot(b[0] - a[0], b[1] - a[1]), 0, Math.PI * 2); c.stroke();
    } else if (d.type === 'text') {
      const fs = (12 + d.w * 2.5) * unit;
      c.font = `700 ${fs}px system-ui, sans-serif`; c.textBaseline = 'middle'; c.textAlign = 'left';
      c.shadowBlur = 0; c.lineWidth = Math.max(3, fs * 0.22); c.strokeStyle = 'rgba(0,0,0,0.85)';
      c.strokeText(d.text, pts[0][0], pts[0][1]); c.fillText(d.text, pts[0][0], pts[0][1]);
    }
    c.restore();
  }

  // ---------- Timeline ----------
  function renderTrack() {
    const dpr = window.devicePixelRatio || 1;
    const w = track.clientWidth, h = track.clientHeight;
    if (track.width !== Math.round(w * dpr)) { track.width = Math.round(w * dpr); track.height = Math.round(h * dpr); }
    const c = tctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const mid = h / 2;
    c.fillStyle = '#262b33'; c.fillRect(0, mid - 3, w, 6);
    const m = S.match;
    if (!m) return;
    const X = (t) => (t / m.duration) * w;
    c.fillStyle = '#e8c46a'; c.fillRect(0, mid - 3, X(S.t), 6);
    for (const k of m.kills) {
      const killer = m.bySlot.get(k.killer);
      c.fillStyle = killer ? TEAM[killer.team].color : '#aaa';
      c.fillRect(Math.round(X(k.t)) - 1, mid - 18, 2, 11);
    }
    for (const o of m.objectives) {
      if (!o.t) continue;
      const x = X(o.t);
      c.fillStyle = TEAM[1 - o.team].color;
      c.save(); c.translate(x, mid + 13); c.rotate(Math.PI / 4); c.fillRect(-3.5, -3.5, 7, 7); c.restore();
    }
    for (const b of m.midBoss) {
      if (!b.t) continue;
      c.fillStyle = '#c77dff'; c.beginPath(); c.arc(X(b.t), mid + 13, 5, 0, Math.PI * 2); c.fill();
    }
    c.fillStyle = '#fff'; c.fillRect(Math.round(X(S.t)) - 1, 2, 2, h - 4);
    // Momentos: marcador amarelo sobre a barra (o ativo com contorno branco)
    const act = activeMomentT(S.t);
    for (const mo of S.moments) {
      const x = Math.round(X(mo.t));
      const exp = mo.export !== false;
      c.fillStyle = exp ? '#ffd23f' : 'rgba(255,210,63,0.35)';
      c.fillRect(x - 1.5, mid - 6, 3, 12);
      c.beginPath(); c.moveTo(x - 6, 0); c.lineTo(x + 6, 0); c.lineTo(x, 8); c.closePath();
      if (exp) c.fill(); else { c.strokeStyle = '#ffd23f'; c.lineWidth = 1.2; c.stroke(); }
      if (mo.t === act) { c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke(); }
    }
  }

  function trackEventsAt(px) {
    const m = S.match; if (!m) return [];
    const w = track.clientWidth;
    const X = (t) => (t / m.duration) * w;
    const out = [];
    for (const mo of S.moments) if (Math.abs(X(mo.t) - px) < 6) {
      const note = (mo.note || '').trim().replace(/\s+/g, ' ');
      out.push(`📌 ${fmt(mo.t)} ${note ? note.slice(0, 60) + (note.length > 60 ? '…' : '') : '(momento sem texto)'}`);
    }
    for (const k of m.kills) if (Math.abs(X(k.t) - px) < 4) out.push(`${fmt(k.t)} ${nameOf(k.killer)} matou ${nameOf(k.victim)}`);
    for (const o of m.objectives) if (o.t && Math.abs(X(o.t) - px) < 5) out.push(`${fmt(o.t)} ${objectiveName(o.id)} de ${TEAM[o.team].name} caiu`);
    for (const b of m.midBoss) if (b.t && Math.abs(X(b.t) - px) < 5) out.push(`${fmt(b.t)} Mid Boss${TEAM[b.team] ? ' · ' + TEAM[b.team].name : ''}`);
    return out.slice(0, 5);
  }
  function nameOf(slot) {
    const p = S.match && S.match.bySlot.get(slot);
    return p ? `${p.hero.name}` : 'neutro';
  }

  // ---------- Placar ----------
  function renderBoard(force) {
    const m = S.match;
    const sec = Math.floor(S.t);
    if (!force && sec === S.lastBoardSec) return;
    S.lastBoardSec = sec;
    if (!m) {
      $('team0').innerHTML = ''; $('team1').innerHTML = ''; $('eventLog').innerHTML = '';
      return;
    }
    for (const team of [0, 1]) {
      const rows = m.players.filter((p) => p.team === team).map((p) => {
        const st = statsAt(p, S.t);
        const ps = playerState(p, S.t);
        const items = st.items.map((it) => {
          const a = S.items.get(it.id);
          return a && a.img ? `<img class="slot-${esc(a.slot)}" src="${esc(a.img)}" title="${esc(a.name)}">` : '';
        }).join('');
        const cls = ['prow', S.selected.has(p.slot) ? 'sel' : '', ps && !ps.alive ? 'dead' : ''].join(' ');
        return `<div class="${cls}" data-slot="${p.slot}">
          <img class="hero" src="${esc(p.hero.icon || '')}" alt="">
          <div class="name" title="${esc(p.name)}">${esc(p.hero.name)} <span style="color:var(--muted);font-weight:400">· ${esc(p.name)}</span></div>
          <div class="kda">${st.k}/${st.d}/${st.a}</div>
          <div class="items">${items}</div>
          <div class="souls">${(st.nw / 1000).toFixed(1)}k</div>
        </div>`;
      }).join('');
      const souls = m.players.filter((p) => p.team === team).reduce((a, p) => a + statsAt(p, S.t).nw, 0);
      const el = $('team' + team);
      el.className = 'team t' + team;
      el.innerHTML = `<h3><span>${TEAM[team].name}${m.winner === team ? ' 🏆' : ''}</span><span>${(souls / 1000).toFixed(1)}k</span></h3>${rows}`;
    }
    const ev = [];
    for (const k of m.kills) if (k.t <= S.t) {
      const killer = m.bySlot.get(k.killer), victim = m.bySlot.get(k.victim);
      ev.push({ t: k.t, html: `<b class="t${killer ? killer.team : ''}">${esc(nameOf(k.killer))}</b> ✕ <b class="t${victim ? victim.team : ''}">${esc(nameOf(k.victim))}</b>` });
    }
    for (const o of m.objectives) if (o.t && o.t <= S.t) ev.push({ t: o.t, html: `<b class="t${1 - o.team}">${TEAM[1 - o.team].name}</b> derrubou ${esc(objectiveName(o.id))}` });
    for (const b of m.midBoss) if (b.t && b.t <= S.t) ev.push({ t: b.t, html: `Mid Boss · <b class="t${b.team}">${TEAM[b.team] ? TEAM[b.team].name : ''}</b>` });
    ev.sort((a, b) => b.t - a.t);
    $('eventLog').innerHTML = ev.slice(0, 14).map((e) => `<div data-t="${e.t}">${fmt(e.t)} · ${e.html}</div>`).join('') || '<div>Eventos aparecem aqui.</div>';
  }

  // ---------- Painel Timeline (momentos) ----------
  function showTab(name) {
    $('tabScore').hidden = name !== 'score';
    $('tabMoments').hidden = name !== 'moments';
    document.querySelectorAll('#board .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    if (name === 'moments') renderMoments();
  }
  function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }
  function renderMoments() {
    S.momentsDirty = false;
    $('momentCount').textContent = S.moments.length ? `(${S.moments.length})` : '';
    updateExportCount();
    const list = $('momentList');
    if ($('tabMoments').hidden) return;
    const nLoose = looseDrawings().length;
    const looseBox = $('looseBox');
    looseBox.hidden = !(nLoose && S.match);
    if (nLoose) {
      looseBox.querySelector('span').textContent = `${nLoose} desenho${nLoose === 1 ? '' : 's'} fixo${nLoose === 1 ? '' : 's'}, sem momento (de uma versão anterior do app). Aparece${nLoose === 1 ? '' : 'm'} em todos os tempos e em todas as imagens exportadas.`;
    }
    if (!S.moments.length) {
      list.innerHTML = '<div class="empty">Nenhum momento ainda.<br>Vá até um tempo e aperte <b>M</b> (ou <b>+ Momento</b>), ou simplesmente desenhe no mapa. Cada momento guarda os desenhos e um texto, e vira uma imagem no Exportar.</div>';
      return;
    }
    const counts = new Map();
    for (const d of S.drawings) if (d.t != null) counts.set(d.t, (counts.get(d.t) || 0) + 1);
    // mantém o foco/cursor se o usuário estiver digitando num momento
    const ae = document.activeElement;
    const focusT = ae && ae.tagName === 'TEXTAREA' && ae.closest('[data-mt]') ? +ae.closest('[data-mt]').dataset.mt : null;
    const sel = focusT != null ? [ae.selectionStart, ae.selectionEnd] : null;
    list.innerHTML = S.moments.map((mo, i) => {
      const n = counts.get(mo.t) || 0;
      const exp = mo.export !== false;
      return `<div class="moment${exp ? '' : ' noexport'}" data-mt="${mo.t}">
        <div class="mhead">
          <button class="mgo" title="Ir para este momento">${fmt(mo.t)}</button>
          <span class="minfo">#${i + 1} · ${n} desenho${n === 1 ? '' : 's'}</span>
          <label class="mexp" title="Incluir este momento no Exportar"><input type="checkbox" ${exp ? 'checked' : ''}> exportar</label>
          <button class="mdel" title="Apagar este momento e os desenhos dele">🗑</button>
        </div>
        <textarea rows="2" placeholder="O que acontece aqui? Este texto vai embaixo da imagem exportada. Ctrl+V aqui cola uma imagem.">${esc(mo.note || '')}</textarea>
        ${mo.imageId && S.imgStore.has(mo.imageId)
          ? `<div class="mimg"><img src="${S.imgStore.get(mo.imageId)}" alt="Imagem do momento" title="Vai acima do mapa na imagem exportada"><button class="mimg-del" title="Remover imagem">✕</button></div>`
          : `<div class="mimg-hint">Imagem: cole com Ctrl+V, arraste um arquivo ou <button class="mimg-add">escolha</button></div>`}
      </div>`;
    }).join('');
    list.querySelectorAll('textarea').forEach(autoGrow);
    if (focusT != null) {
      const ta = list.querySelector(`[data-mt="${focusT}"] textarea`);
      if (ta) { ta.focus(); ta.setSelectionRange(sel[0], sel[1]); }
    }
    S.activeMomentT = null;
    updateMomentsActive();
  }
  function updateExportCount() {
    const n = S.moments.filter((mo) => mo.export !== false).length;
    $('btnExport').textContent = S.moments.length ? `Exportar (${n})` : 'Exportar';
    const all = $('expAll');
    if (all) {
      all.hidden = !S.moments.length;
      all.querySelector('input').checked = S.moments.length > 0 && n === S.moments.length;
      all.querySelector('input').indeterminate = n > 0 && n < S.moments.length;
    }
  }
  function updateMomentsActive() {
    const a = activeMomentT(S.t);
    if (a === S.activeMomentT) return;
    S.activeMomentT = a;
    document.querySelectorAll('#momentList .moment').forEach((el) => el.classList.toggle('active', +el.dataset.mt === a));
  }

  // ---------- Loop ----------
  let lastTs = 0;
  function frame(ts) {
    const dt = lastTs ? (ts - lastTs) / 1000 : 0;
    lastTs = ts;
    if (S.playing && S.match) {
      S.t += dt * S.speed;
      if (S.t >= S.match.duration) { S.t = S.match.duration; S.playing = false; updatePlayButton(); }
      S.dirty = true;
    }
    if (S.dirty) {
      S.dirty = false;
      ctx.setTransform(canvas.width / S.size, 0, 0, canvas.width / S.size, 0, 0);
      render();
      renderTrack();
      renderBoard(false);
      $('clock').textContent = fmt(S.t);
      const ti = $('timeInput');
      if (document.activeElement !== ti) ti.value = fmt(S.t); // não sobrescreve enquanto o usuário digita
      $('timeTotal').textContent = `/ ${fmt(S.match ? S.match.duration : 0)}`;
      $('addMomentTime').textContent = fmt(S.t);
      if (S.momentsDirty) renderMoments();
      updateMomentsActive();
    }
    requestAnimationFrame(frame);
  }

  function resize() {
    const r = stage.getBoundingClientRect();
    const size = Math.max(200, Math.floor(Math.min(r.width, r.height) - 12));
    const dpr = window.devicePixelRatio || 1;
    S.size = size;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    S.dirty = true;
  }

  // ---------- Interação com o mapa ----------
  function toMap(e) {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  }
  function heroAt(pt) {
    if (!S.match) return null;
    let best = null, bd = (22 / 1000) ** 2;
    for (const p of S.match.players) {
      const st = playerState(p, S.t);
      if (!st || !st.alive) continue;
      const d = (st.u - pt[0]) ** 2 + (st.v - pt[1]) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }
  function distSeg(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l = dx * dx + dy * dy;
    const t = l ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l, 0, 1) : 0;
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }
  function hitDrawing(d, p) {
    const tol = 0.012 + d.w / 2000;
    const pts = d.pts;
    if (d.type === 'pen') { for (let i = 1; i < pts.length; i++) if (distSeg(p, pts[i - 1], pts[i]) < tol) return true; return pts.length === 1 && Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) < tol; }
    if (d.type === 'line' || d.type === 'arrow') return distSeg(p, pts[0], pts[1]) < tol;
    if (d.type === 'rect') {
      const [a, b] = pts; const c1 = [b[0], a[1]], c2 = [a[0], b[1]];
      return [[a, c1], [c1, b], [b, c2], [c2, a]].some(([x, y]) => distSeg(p, x, y) < tol);
    }
    if (d.type === 'circle') return Math.abs(Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) - Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])) < tol;
    if (d.type === 'text') { const w = d.text.length * (12 + d.w * 2.5) * 0.6 / 1000, h = (12 + d.w * 2.5) / 1000; return p[0] > pts[0][0] - tol && p[0] < pts[0][0] + w && Math.abs(p[1] - pts[0][1]) < h; }
    return false;
  }

  function pushUndo() {
    S.undo.push(JSON.stringify({ drawings: S.drawings, overrides: S.overrides, moments: S.moments }));
    if (S.undo.length > 100) S.undo.shift();
  }
  function undo() {
    const s = S.undo.pop();
    if (!s) return;
    const o = JSON.parse(s);
    S.drawings = o.drawings; S.overrides = o.overrides;
    if (o.moments) {
      // preserva textos digitados depois do ponto de desfazer
      const cur = new Map(S.moments.map((mo) => [mo.t, mo]));
      S.moments = o.moments.map((mo) => (cur.has(mo.t) ? { ...mo, note: cur.get(mo.t).note, export: cur.get(mo.t).export } : mo));
    }
    S.dirty = true; S.lastBoardSec = -1; S.momentsDirty = true;
  }
  function commit(d) {
    pushUndo();
    d.t = null;
    d.at = S.match ? Math.round(S.t) : null; // tempo em que foi desenhado
    if (S.match) { // com partida, todo desenho pertence ao momento do tempo atual
      d.t = ensureMoment(S.t).moment.t;
    }
    S.drawings.push(d);
    S.dirty = true; S.momentsDirty = true;
    if (d.t != null && $('tabMoments').hidden) showTab('moments');
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const pt = toMap(e);
    canvas.setPointerCapture(e.pointerId);
    const base = { color: S.color, w: S.width };
    if (S.tool === 'move') {
      const h = heroAt(pt);
      if (h) S.drag = { slot: h.slot, moved: false, start: pt, undoPushed: false };
    } else if (S.tool === 'pen') {
      S.draft = { type: 'pen', pts: [pt], ...base };
    } else if (['line', 'arrow', 'rect', 'circle'].includes(S.tool)) {
      S.draft = { type: S.tool, pts: [pt, pt], ...base };
    } else if (S.tool === 'text') {
      openTextInput(e, pt);
    } else if (S.tool === 'eraser') {
      eraseAt(pt, true);
      S.drag = { erasing: true };
    }
    S.dirty = true;
  });
  canvas.addEventListener('pointermove', (e) => {
    const pt = toMap(e);
    if (S.drag && S.drag.slot != null) {
      if (!S.drag.moved && Math.hypot(pt[0] - S.drag.start[0], pt[1] - S.drag.start[1]) > 0.006) {
        S.drag.moved = true; pushUndo();
      }
      if (S.drag.moved) { S.overrides[S.drag.slot] = { u: clamp(pt[0], 0, 1), v: clamp(pt[1], 0, 1) }; S.dirty = true; S.lastBoardSec = -1; }
    } else if (S.drag && S.drag.erasing) {
      eraseAt(pt, false);
    } else if (S.draft) {
      if (S.draft.type === 'pen') {
        const last = S.draft.pts[S.draft.pts.length - 1];
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 0.002) S.draft.pts.push(pt);
      } else S.draft.pts[1] = pt;
      S.dirty = true;
    } else if (S.tool === 'move') {
      canvas.style.cursor = heroAt(pt) ? 'grab' : 'default';
    }
  });
  canvas.addEventListener('pointerup', () => {
    if (S.drag && S.drag.slot != null && !S.drag.moved) toggleSelect(S.drag.slot);
    S.drag = null;
    if (S.draft) {
      const d = S.draft; S.draft = null;
      const len = d.pts.length > 1 ? Math.hypot(d.pts[d.pts.length - 1][0] - d.pts[0][0], d.pts[d.pts.length - 1][1] - d.pts[0][1]) : 0;
      if (d.type === 'pen' ? d.pts.length > 1 : len > 0.006) commit(d);
    }
    S.dirty = true;
  });

  let erasedThisStroke = false;
  function eraseAt(pt, first) {
    if (first) erasedThisStroke = false;
    const idx = S.drawings.findIndex((d) => drawingVisible(d) && hitDrawing(d, pt));
    if (idx >= 0) {
      if (!erasedThisStroke) { pushUndo(); erasedThisStroke = true; }
      S.drawings.splice(idx, 1); S.dirty = true; S.momentsDirty = true;
      pruneMoments();
    }
  }

  const textInput = $('textInput');
  let textAt = null;
  function openTextInput(e, pt) {
    const r = stage.getBoundingClientRect();
    textAt = pt;
    textInput.style.left = (e.clientX - r.left) + 'px';
    textInput.style.top = (e.clientY - r.top - 16) + 'px';
    textInput.style.display = 'block';
    textInput.value = '';
    setTimeout(() => textInput.focus(), 0);
  }
  textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const v = textInput.value.trim();
      if (v && textAt) commit({ type: 'text', pts: [textAt], text: v, color: S.color, w: S.width });
      textInput.style.display = 'none'; textAt = null;
    } else if (e.key === 'Escape') { textInput.style.display = 'none'; textAt = null; }
    e.stopPropagation();
  });
  textInput.addEventListener('blur', () => { textInput.style.display = 'none'; textAt = null; });

  function toggleSelect(slot) {
    if (S.selected.has(slot)) S.selected.delete(slot); else S.selected.add(slot);
    S.dirty = true; S.lastBoardSec = -1;
  }

  // ---------- Timeline: interação ----------
  let seeking = false;
  function seekFromEvent(e) {
    if (!S.match) return;
    const r = track.getBoundingClientRect();
    const px = e.clientX - r.left;
    let t = clamp((px / r.width) * S.match.duration, 0, S.match.duration);
    // perto de um marcador de momento: gruda no tempo exato dele
    for (const mo of S.moments) if (Math.abs((mo.t / S.match.duration) * r.width - px) < 6) { t = mo.t; break; }
    S.t = t;
    S.dirty = true;
  }
  track.addEventListener('pointerdown', (e) => { seeking = true; track.setPointerCapture(e.pointerId); seekFromEvent(e); });
  track.addEventListener('pointermove', (e) => {
    if (seeking) seekFromEvent(e);
    const tip = $('trackTip');
    if (!S.match) { tip.style.display = 'none'; return; }
    const r = track.getBoundingClientRect();
    const px = e.clientX - r.left;
    const evs = trackEventsAt(px);
    const tt = (px / r.width) * S.match.duration;
    tip.innerHTML = [`<b>${fmt(tt)}</b>`, ...evs.map(esc)].join('<br>');
    tip.style.left = px + 'px';
    tip.style.display = 'block';
  });
  track.addEventListener('pointerup', () => { seeking = false; });
  track.addEventListener('pointerleave', () => { $('trackTip').style.display = 'none'; });

  function seek(t) { if (!S.match) return; S.t = clamp(t, 0, S.match.duration); S.dirty = true; }

  // Aceita "12:30", "12" (minutos), "1230" (mmss), "12m30s", "12m", "45s".
  function parseTime(str) {
    const s = String(str).trim().toLowerCase().replace(/\s+/g, '').replace(/[.,;]/g, ':');
    if (!s) return null;
    let m;
    if ((m = s.match(/^(\d{1,3}):(\d{1,2})$/))) return +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
    if ((m = s.match(/^(\d{1,3})m(?:(\d{1,2})s?)?$/))) return (m[2] && +m[2] >= 60) ? null : +m[1] * 60 + (+m[2] || 0);
    if ((m = s.match(/^(\d{1,5})s$/))) return +m[1];
    if (/^\d{1,2}$/.test(s)) return +s * 60;
    if (/^\d{3,4}$/.test(s)) { const ss = +s.slice(-2); return ss < 60 ? +s.slice(0, -2) * 60 + ss : null; }
    return null;
  }

  const timeInput = $('timeInput');
  function timeInputInvalid(msg) {
    timeInput.classList.remove('invalid');
    void timeInput.offsetWidth; // reinicia a animação
    timeInput.classList.add('invalid');
    setStatus(msg, true);
  }
  timeInput.addEventListener('focus', () => { timeInput.classList.remove('invalid'); timeInput.select(); });
  timeInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!S.match) { timeInputInvalid('Carregue uma partida antes de escolher o tempo.'); return; }
      const t = parseTime(timeInput.value);
      if (t == null) { timeInputInvalid('Tempo inválido. Use 12:30, 12 (minutos) ou 1230.'); return; }
      if (t > S.match.duration) setStatus(`A partida dura ${fmt(S.match.duration)}; fui para o final.`);
      seek(t);
      timeInput.blur();
    } else if (e.key === 'Escape') {
      timeInput.blur();
    }
  });
  timeInput.addEventListener('blur', () => { timeInput.classList.remove('invalid'); S.dirty = true; });
  function togglePlay() {
    if (!S.match) return;
    if (S.t >= S.match.duration) S.t = 0;
    S.playing = !S.playing; updatePlayButton(); S.dirty = true;
  }
  function updatePlayButton() { $('btnPlay').textContent = S.playing ? '❚❚' : '▶'; }

  // ---------- Salvar / abrir / exportar ----------
  function snapshot() {
    return {
      app: 'deadlock-minimapa-tatico', version: 2,
      match_id: S.match ? S.match.id : null, t: Math.round(S.t),
      drawings: S.drawings, overrides: S.overrides, selected: [...S.selected], opts: S.opts,
      moments: S.moments,
      images: Object.fromEntries(S.moments.filter((mo) => mo.imageId && S.imgStore.has(mo.imageId)).map((mo) => [mo.imageId, S.imgStore.get(mo.imageId)])),
    };
  }
  function applyRestore(o) {
    S.drawings = o.drawings || [];
    S.overrides = o.overrides || {};
    S.selected = new Set(o.selected || []);
    // versão 1 não tinha momentos: recria a partir dos desenhos presos ao tempo
    const ts = new Set(S.drawings.filter((d) => d.t != null).map((d) => d.t));
    S.imgStore = new Map(Object.entries(o.images || {}));
    const ms = (o.moments || []).map((mo) => ({
      t: mo.t, note: mo.note || '', export: mo.export !== false,
      imageId: mo.imageId && S.imgStore.has(mo.imageId) ? mo.imageId : null,
    }));
    for (const t of ts) if (!ms.some((mo) => mo.t === t)) ms.push({ t, note: '', export: true });
    S.moments = ms.sort((a, b) => a.t - b.t);
    if (S.match && o.t != null) S.t = clamp(o.t, 0, S.match.duration);
    S.dirty = true; S.momentsDirty = true;
  }
  async function saveAnalysis() {
    const data = JSON.stringify(snapshot(), null, 1);
    const name = `analise-${S.match ? S.match.id : 'mapa'}.dlmap.json`;
    if (IS_DESKTOP) {
      const p = await window.desktop.saveFile({ defaultName: name, data, filters: [{ name: 'Análise', extensions: ['json'] }] });
      if (p) setStatus(`Análise salva em ${p}`);
    } else download(name, 'data:application/json;charset=utf-8,' + encodeURIComponent(data));
  }
  async function openAnalysis() {
    if (!IS_DESKTOP) { setStatus('Abrir arquivo funciona no app desktop.', true); return; }
    const txt = await window.desktop.openFile({ filters: [{ name: 'Análise', extensions: ['json'] }] });
    if (!txt) return;
    let o;
    try { o = JSON.parse(txt); } catch (_) { setStatus('Arquivo de análise inválido.', true); return; }
    if (o.opts) { Object.assign(S.opts, o.opts); syncOptsUI(); }
    if (o.match_id) await loadMatch(o.match_id, o);
    else { applyRestore(o); setStatus('Análise aberta (sem partida).'); }
  }
  // Exportar: com momentos, gera o zip; sem momentos (ou com Shift), a imagem atual.
  const exportedMoments = () => S.moments.filter((mo) => mo.export !== false);
  function exportMain(onlyCurrent) {
    if (S.moments.length && !onlyCurrent) {
      if (!exportedMoments().length) {
        setStatus('Nenhum momento marcado para exportar. Marque na aba Timeline (ou Shift+Exportar para a imagem atual).', true);
        return;
      }
      return exportMomentsZip();
    }
    return exportPng();
  }

  async function exportPng() {
    const size = 2048;
    const off = document.createElement('canvas');
    off.width = size; off.height = size;
    render(off.getContext('2d'), size, { bg: S.opts.chroma ? '#00ff00' : '#0d0f12', watermark: true });
    let url;
    try { url = off.toDataURL('image/png'); } catch (_) {
      setStatus('Não foi possível exportar a imagem aqui; use o app desktop.', true); return;
    }
    const name = `mapa-${S.match ? S.match.id + '-' + fmt(S.t).replace(':', 'm') : 'tatico'}.png`;
    if (IS_DESKTOP) {
      const p = await window.desktop.saveFile({ defaultName: name, data: url, encoding: 'dataurl', filters: [{ name: 'Imagem PNG', extensions: ['png'] }] });
      if (p) setStatus(`Imagem salva em ${p}`);
    } else download(name, url);
  }
  function download(name, href) {
    const a = document.createElement('a'); a.href = href; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---------- Exportar momentos (zip com um PNG por momento) ----------
  const EXP_W = 1600;
  function wrapLines(c, text, maxW) {
    const out = [];
    for (const para of String(text).split(/\r?\n/)) {
      const words = para.split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); continue; }
      let line = '';
      for (const w of words) {
        const test = line ? line + ' ' + w : w;
        if (c.measureText(test).width <= maxW || !line) line = test;
        else { out.push(line); line = w; }
        while (c.measureText(line).width > maxW && line.length > 1) { // palavra maior que a linha
          let cut = line.length - 1;
          while (cut > 1 && c.measureText(line.slice(0, cut)).width > maxW) cut--;
          out.push(line.slice(0, cut)); line = line.slice(cut);
        }
      }
      out.push(line);
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out;
  }
  function teamScoreAt(t) {
    const m = S.match;
    const kills = [0, 0], souls = [0, 0];
    for (const k of m.kills) { if (k.t > t) break; const kp = m.bySlot.get(k.killer); if (kp) kills[kp.team]++; }
    for (const p of m.players) souls[p.team] += statsAt(p, t).nw;
    return { kills, souls };
  }
  function loadDataImage(src) {
    return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
  }
  function renderMomentImage(mo, index, total, attached) {
    const W = EXP_W, HEAD = 92, PAD = 48, FOOT = 46;
    // imagem anexada: na largura total se couber; menor que isso, centralizada com margem
    let att = null;
    if (attached && attached.naturalWidth) {
      const k = Math.min(1, W / attached.naturalWidth);
      const dw = Math.round(attached.naturalWidth * k), dh = Math.round(attached.naturalHeight * k);
      const pad = dw < W ? 24 : 0;
      att = { img: attached, dw, dh, pad, h: dh + pad * 2 };
    }
    const ATT = att ? att.h + 4 : 0; // + faixa separadora
    const FONT = '"Segoe UI", system-ui, -apple-system, Roboto, sans-serif';
    const meas = document.createElement('canvas').getContext('2d');
    meas.font = `400 38px ${FONT}`;
    const note = (mo.note || '').trim();
    const lines = note ? wrapLines(meas, note, W - PAD * 2) : [];
    const LH = 54;
    const noteH = PAD * 2 + Math.max(1, lines.length) * LH;
    const H = HEAD + ATT + W + noteH + FOOT;

    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const c = cv.getContext('2d');
    c.fillStyle = '#0d0f12'; c.fillRect(0, 0, W, H);

    // Cabeçalho: tempo, número do momento e placar naquele instante
    c.fillStyle = '#15181d'; c.fillRect(0, 0, W, HEAD);
    c.textBaseline = 'middle'; c.textAlign = 'left';
    c.fillStyle = '#e8c46a'; c.font = `700 46px ${FONT}`;
    c.fillText(fmt(mo.t), PAD, HEAD / 2);
    const tw = c.measureText(fmt(mo.t)).width;
    c.fillStyle = '#8b8f98'; c.font = `500 28px ${FONT}`;
    c.fillText(`Momento ${index + 1} de ${total}`, PAD + tw + 22, HEAD / 2 + 2);
    const sc = teamScoreAt(mo.t);
    c.textAlign = 'right';
    const parts = [
      [TEAM[0].name, TEAM[0].color, '600'], [`  ${sc.kills[0]} × ${sc.kills[1]}  `, '#e6e2d8', '700'], [TEAM[1].name, TEAM[1].color, '600'],
      [`   ·   almas ${(sc.souls[0] / 1000).toFixed(1)}k × ${(sc.souls[1] / 1000).toFixed(1)}k`, '#8b8f98', '500'],
    ];
    let x = W - PAD;
    for (let i = parts.length - 1; i >= 0; i--) {
      const [txt, col, wgt] = parts[i];
      c.font = `${wgt} 28px ${FONT}`; c.fillStyle = col;
      c.fillText(txt, x, HEAD / 2 + 2);
      x -= c.measureText(txt).width;
    }

    // Imagem anexada ao momento
    if (att) {
      c.fillStyle = '#111419'; c.fillRect(0, HEAD, W, att.h);
      c.drawImage(att.img, Math.round((W - att.dw) / 2), HEAD + att.pad, att.dw, att.dh);
      c.fillStyle = '#2a2f38'; c.fillRect(0, HEAD + att.h, W, 4);
    }

    // Mapa com os desenhos deste momento
    c.save(); c.translate(0, HEAD + ATT);
    render(c, W, { t: mo.t, momentT: mo.t, bg: '#0d0f12' });
    c.restore();

    // Texto do momento
    const ny = HEAD + ATT + W;
    c.fillStyle = '#15181d'; c.fillRect(0, ny, W, noteH);
    c.fillStyle = '#e8c46a'; c.fillRect(0, ny, W, 4);
    c.textAlign = 'left'; c.textBaseline = 'top';
    if (lines.length) {
      c.fillStyle = '#e6e2d8'; c.font = `400 38px ${FONT}`;
      lines.forEach((ln, i) => c.fillText(ln, PAD, ny + PAD + i * LH));
    } else {
      c.fillStyle = '#5d626b'; c.font = `italic 400 34px ${FONT}`;
      c.fillText('Sem anotação.', PAD, ny + PAD + 6);
    }

    // Rodapé
    c.fillStyle = '#5d626b'; c.font = `400 22px ${FONT}`; c.textBaseline = 'middle';
    c.fillText(`Partida ${S.match.id} · Deadlock Minimapa Tático`, PAD, H - FOOT / 2);
    return cv;
  }
  function canvasBytes(cv) {
    return new Promise((res, rej) => {
      try {
        cv.toBlob((b) => (b ? b.arrayBuffer().then((ab) => res(new Uint8Array(ab)), rej) : rej(new Error('toBlob falhou'))), 'image/png');
      } catch (err) { rej(err); }
    });
  }

  // Zip simples (sem compressão: PNG já é comprimido), sem dependências.
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(b) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function makeZip(files) {
    const enc = new TextEncoder();
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
    let p = 0;
    for (const a of all) { out.set(a, p); p += a.length; }
    return out;
  }

  function momentsMarkdown() {
    const m = S.match;
    const list = exportedMoments();
    const out = [`# Partida ${m.id}: momentos`, '', `Duração: ${fmt(m.duration)} · ${list.length} momento(s)`, ''];
    list.forEach((mo, i) => {
      out.push(`## ${i + 1}. ${fmt(mo.t)}`, '', `Imagem: ${momentFileName(mo, i)}`, '');
      out.push((mo.note || '').trim() || '_Sem anotação._', '');
    });
    return out.join('\n');
  }
  function momentFileName(mo, i) {
    const [mm, ss] = fmt(mo.t).split(':');
    return `${String(i + 1).padStart(2, '0')}_${mm}m${ss}s.png`;
  }

  let exporting = false;
  async function exportMomentsZip() {
    const list = exportedMoments();
    if (!S.match || !list.length || exporting) return;
    exporting = true;
    try {
      const files = [];
      const total = list.length;
      for (let i = 0; i < total; i++) {
        setStatus(`Gerando imagem ${i + 1} de ${total}…`);
        await new Promise((r) => setTimeout(r, 0)); // deixa a interface respirar
        const mo = list[i];
        const attached = mo.imageId && S.imgStore.has(mo.imageId) ? await loadDataImage(S.imgStore.get(mo.imageId)) : null;
        files.push({ name: momentFileName(mo, i), data: await canvasBytes(renderMomentImage(mo, i, total, attached)) });
      }
      files.push({ name: 'momentos.md', data: momentsMarkdown() });
      files.push({ name: `analise-${S.match.id}.dlmap.json`, data: JSON.stringify(snapshot(), null, 1) });
      const zip = makeZip(files);
      const name = `momentos-${S.match.id}.zip`;
      if (IS_DESKTOP) {
        const p = await window.desktop.saveFile({ defaultName: name, data: zip, encoding: 'binary', filters: [{ name: 'Arquivo zip', extensions: ['zip'] }] });
        setStatus(p ? `${total} momento(s) exportado(s) em ${p}` : 'Exportação cancelada.');
      } else {
        const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
        download(name, url);
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        setStatus(`${total} momento(s) exportado(s).`);
      }
    } catch (err) {
      console.error(err);
      setStatus('Não foi possível exportar: ' + (err && err.message ? err.message : err), true);
    } finally {
      exporting = false;
    }
  }

  function rememberMatch(id) {
    try {
      const list = JSON.parse(localStorage.getItem('recentMatches') || '[]').filter((x) => x !== id);
      list.unshift(id);
      localStorage.setItem('recentMatches', JSON.stringify(list.slice(0, 10)));
      fillRecent();
    } catch (_) { /* armazenamento indisponível */ }
  }
  function fillRecent() {
    try {
      const list = JSON.parse(localStorage.getItem('recentMatches') || '[]');
      $('recentMatches').innerHTML = list.map((x) => `<option value="${esc(x)}">`).join('');
    } catch (_) { /* ignore */ }
  }

  // ---------- UI ----------
  const HINTS = {
    move: 'Clique num boneco para destacar; arraste para reposicionar.',
    pen: 'Desenhe à mão livre.', arrow: 'Arraste para criar uma seta.', line: 'Arraste para criar uma linha.',
    circle: 'Arraste do centro para fora.', rect: 'Arraste para criar um retângulo.',
    text: 'Clique no mapa, digite e Enter.', eraser: 'Clique ou passe sobre um desenho para apagar.',
  };
  function setTool(t) {
    S.tool = t;
    document.querySelectorAll('#toolButtons .tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    canvas.style.cursor = t === 'move' ? 'default' : (t === 'text' ? 'text' : 'crosshair');
    $('hint').textContent = HINTS[t] || '';
  }
  function syncOptsUI() {
    $('optTrails').checked = S.opts.trails; $('optDeaths').checked = S.opts.deaths;
    $('optObjectives').checked = S.opts.objectives; $('optLanes').checked = S.opts.lanes !== false; $('optNames').checked = S.opts.names; $('optChroma').checked = S.opts.chroma;
    $('optLayer').value = S.opts.layer;
    stage.classList.toggle('chroma', S.opts.chroma);
    if (S.mapData) preload(mapImageUrl());
    S.dirty = true;
  }

  function buildUI() {
    const colors = $('colors');
    PALETTE.forEach((col, i) => {
      const b = document.createElement('button');
      b.style.background = col; b.title = col;
      if (i === 0) b.classList.add('active');
      b.addEventListener('click', () => {
        S.color = col;
        colors.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      });
      colors.appendChild(b);
    });
    document.querySelectorAll('#toolButtons .tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
    $('width').addEventListener('input', (e) => { S.width = +e.target.value; });
    $('btnUndo').addEventListener('click', undo);
    $('btnClear').addEventListener('click', () => {
      if (S.drawings.length) { pushUndo(); S.drawings = []; pruneMoments(); S.dirty = true; S.momentsDirty = true; }
    });
    $('btnResetPos').addEventListener('click', () => { if (Object.keys(S.overrides).length) { pushUndo(); S.overrides = {}; S.dirty = true; S.lastBoardSec = -1; } });
    for (const [id, key] of [['optTrails', 'trails'], ['optDeaths', 'deaths'], ['optObjectives', 'objectives'], ['optLanes', 'lanes'], ['optNames', 'names'], ['optChroma', 'chroma']]) {
      $(id).addEventListener('change', (e) => { S.opts[key] = e.target.checked; syncOptsUI(); });
    }
    $('optLayer').addEventListener('change', (e) => { S.opts.layer = e.target.value; syncOptsUI(); });
    $('loadForm').addEventListener('submit', (e) => { e.preventDefault(); loadMatch($('matchInput').value); });
    $('btnPlay').addEventListener('click', togglePlay);
    $('speed').addEventListener('change', (e) => { S.speed = +e.target.value; });
    $('btnSave').addEventListener('click', saveAnalysis);
    $('btnOpen').addEventListener('click', openAnalysis);
    $('btnExport').addEventListener('click', (e) => exportMain(e.shiftKey));
    $('btnStream').addEventListener('click', toggleStream);
    $('btnTop').addEventListener('click', async () => {
      if (!IS_DESKTOP) { setStatus('“Sempre no topo” funciona no app desktop.', true); return; }
      const on = await window.desktop.toggleAlwaysOnTop();
      $('btnTop').classList.toggle('on', on);
    });
    $('board').addEventListener('click', (e) => {
      const row = e.target.closest('.prow');
      if (row) { toggleSelect(+row.dataset.slot); return; }
      const ev = e.target.closest('[data-t]');
      if (ev) { seek(+ev.dataset.t - 5); return; }
      const tab = e.target.closest('.tab');
      if (tab) { showTab(tab.dataset.tab); return; }
      const mEl = e.target.closest('[data-mt]');
      if (mEl && e.target.closest('.mgo')) { S.playing = false; updatePlayButton(); seek(+mEl.dataset.mt); return; }
      if (mEl && e.target.closest('.mdel')) { deleteMoment(+mEl.dataset.mt); return; }
    });
    $('btnAddMoment').addEventListener('click', addMomentHere);
    $('btnAdoptLoose').addEventListener('click', adoptLooseHere);
    const mlist = $('momentList');
    mlist.addEventListener('change', (e) => {
      if (e.target.type !== 'checkbox') return;
      const el = e.target.closest('[data-mt]');
      const mo = momentByT(+el.dataset.mt);
      if (!mo) return;
      mo.export = e.target.checked;
      el.classList.toggle('noexport', !mo.export);
      updateExportCount();
      S.dirty = true;
    });
    $('expAll').querySelector('input').addEventListener('change', (e) => {
      for (const mo of S.moments) mo.export = e.target.checked;
      S.momentsDirty = true; S.dirty = true;
    });
    mlist.addEventListener('input', (e) => {
      if (e.target.tagName !== 'TEXTAREA') return;
      const mo = momentByT(+e.target.closest('[data-mt]').dataset.mt);
      if (mo) mo.note = e.target.value;
      autoGrow(e.target);
      S.dirty = true;
    });
    // ao clicar no texto de um momento, o mapa vai para ele (para ver o que está descrevendo)
    mlist.addEventListener('focusin', (e) => {
      if (e.target.tagName !== 'TEXTAREA') return;
      const t = +e.target.closest('[data-mt]').dataset.mt;
      if (activeMomentT(S.t) !== t) { S.playing = false; updatePlayButton(); seek(t); }
    });
    // um momento que ficou sem texto e sem desenho some ao sair do campo
    mlist.addEventListener('paste', (e) => {
      const file = imageFromTransfer(e.clipboardData);
      const el = e.target.closest && e.target.closest('[data-mt]');
      if (!file || !el) return; // texto: comportamento normal
      e.preventDefault();
      setMomentImage(+el.dataset.mt, file);
    });
    mlist.addEventListener('dragover', (e) => {
      if (!e.target.closest('[data-mt]')) return;
      e.preventDefault();
      e.target.closest('[data-mt]').classList.add('dropping');
    });
    mlist.addEventListener('dragleave', (e) => {
      const el = e.target.closest && e.target.closest('[data-mt]');
      if (el) el.classList.remove('dropping');
    });
    mlist.addEventListener('drop', (e) => {
      const el = e.target.closest('[data-mt]');
      if (!el) return;
      e.preventDefault();
      el.classList.remove('dropping');
      const file = imageFromTransfer(e.dataTransfer);
      if (file) setMomentImage(+el.dataset.mt, file);
      else setStatus('Solte um arquivo de imagem (PNG, JPG, WebP…).', true);
    });
    const picker = $('imgPicker');
    let pickFor = null;
    mlist.addEventListener('click', (e) => {
      const el = e.target.closest('[data-mt]');
      if (!el) return;
      if (e.target.closest('.mimg-add')) { pickFor = +el.dataset.mt; picker.value = ''; picker.click(); }
      if (e.target.closest('.mimg-del')) removeMomentImage(+el.dataset.mt);
    });
    picker.addEventListener('change', () => {
      if (pickFor != null && picker.files[0]) setMomentImage(pickFor, picker.files[0]);
      pickFor = null;
    });
    window.addEventListener('paste', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.defaultPrevented) return;
      const file = imageFromTransfer(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      pasteImageHere(file);
    });
    mlist.addEventListener('focusout', (e) => {
      if (e.target.tagName !== 'TEXTAREA') return;
      setTimeout(() => {
        // campo removido por um redesenho da lista: o usuário não saiu do momento
        if (!e.target.isConnected) return;
        const before = S.moments.length;
        pruneMoments();
        if (S.moments.length !== before) S.dirty = true;
      }, 0);
    });

    window.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
      if (tag === 'select') return;
      const ctrl = e.ctrlKey || e.metaKey;
      // Ctrl+S / Ctrl+E funcionam até digitando no texto de um momento
      if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); saveAnalysis(); return; }
      if (ctrl && e.key.toLowerCase() === 'e') { e.preventDefault(); exportMain(e.shiftKey); return; }
      if (tag === 'textarea') return;
      if (ctrl && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
      if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); openAnalysis(); return; }
      if (ctrl) return;
      const step = e.shiftKey ? 30 : 5;
      switch (e.key) {
        case ' ': e.preventDefault(); togglePlay(); break;
        case 'ArrowRight': e.preventDefault(); seek(S.t + step); break;
        case 'ArrowLeft': e.preventDefault(); seek(S.t - step); break;
        case 'Home': seek(0); break;
        case 'End': if (S.match) seek(S.match.duration); break;
        case 'f': case 'F': toggleStream(); break;
        case 'g': case 'G': e.preventDefault(); $('timeInput').focus(); break;
        case '[': case 'PageUp': e.preventDefault(); jumpMoment(-1); break;
        case ']': case 'PageDown': e.preventDefault(); jumpMoment(1); break;
        case 'm': case 'M': e.preventDefault(); addMomentHere(); break;
        case 'Escape': S.draft = null; S.selected.clear(); S.dirty = true; S.lastBoardSec = -1; break;
        default: {
          const map = { v: 'move', p: 'pen', a: 'arrow', l: 'line', c: 'circle', r: 'rect', t: 'text', e: 'eraser' };
          const t = map[e.key.toLowerCase()];
          if (t) setTool(t);
        }
      }
    });
    window.addEventListener('resize', resize);
    new ResizeObserver(resize).observe(stage);
  }

  function toggleStream() {
    const on = $('app').classList.toggle('stream');
    $('btnStream').classList.toggle('on', on);
    setTimeout(resize, 0);
  }

  // ---------- Salvamento automático ----------
  // Uma sessão por partida (as 10 mais recentes), gravada a cada 2 s se algo mudou e ao fechar.
  // No app desktop vai para um arquivo do app; no navegador, para o localStorage.
  const AUTOSAVE_KEY = 'autosave-v1';
  const AUTOSAVE_MAX = 10;
  let autosaveStore = { last: null, sessions: {} };
  let autosaveLoaded = false;
  let autosaveLastSig = '';
  let restoreOffer = null; // { id, snap } enquanto a faixa de recuperação está aberta

  async function autosaveRead() {
    try {
      const txt = IS_DESKTOP && window.desktop.autosaveRead
        ? await window.desktop.autosaveRead()
        : localStorage.getItem(AUTOSAVE_KEY);
      const o = txt ? JSON.parse(txt) : null;
      if (o && o.sessions) return o;
    } catch (_) { /* arquivo ausente ou inválido: começa vazio */ }
    return { last: null, sessions: {} };
  }
  function autosavePersist(sync) {
    const txt = JSON.stringify(autosaveStore);
    try {
      if (IS_DESKTOP && window.desktop.autosaveWrite) {
        if (sync) window.desktop.autosaveWriteSync(txt);
        else window.desktop.autosaveWrite(txt);
      } else {
        localStorage.setItem(AUTOSAVE_KEY, txt);
      }
    } catch (err) { console.error('autosave', err); }
  }
  const hasContent = (snap) => !!(snap && ((snap.drawings || []).length || (snap.moments || []).length || Object.keys(snap.overrides || {}).length));

  function autosaveTick(sync) {
    if (!autosaveLoaded || !S.match) return;
    const key = String(S.match.id);
    // não sobrescreve a sessão guardada enquanto o usuário não decidiu se quer recuperá-la
    if (restoreOffer && restoreOffer.id === key) return;
    const snap = snapshot();
    const sig = JSON.stringify({ ...snap, images: Object.keys(snap.images || {}) });
    if (sig === autosaveLastSig) return;
    autosaveLastSig = sig;
    if (hasContent(snap)) {
      autosaveStore.sessions[key] = { savedAt: Date.now(), snapshot: snap };
      autosaveStore.last = key;
    } else if (autosaveStore.sessions[key]) {
      delete autosaveStore.sessions[key]; // apagou tudo: não há o que recuperar
    } else {
      return;
    }
    const keys = Object.keys(autosaveStore.sessions).sort((a, b) => autosaveStore.sessions[b].savedAt - autosaveStore.sessions[a].savedAt);
    for (const k of keys.slice(AUTOSAVE_MAX)) delete autosaveStore.sessions[k];
    autosavePersist(sync);
  }

  function describeSession(sess) {
    const s = sess.snapshot;
    const nm = (s.moments || []).length, nd = (s.drawings || []).length;
    const d = new Date(sess.savedAt);
    const today = new Date().toDateString() === d.toDateString();
    const when = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + (today ? '' : ' de ' + d.toLocaleDateString('pt-BR'));
    const parts = [];
    if (nm) parts.push(`${nm} momento${nm === 1 ? '' : 's'}`);
    if (nd) parts.push(`${nd} desenho${nd === 1 ? '' : 's'}`);
    return { what: parts.join(', ') || 'posições alteradas', when };
  }
  // atStartup: oferece a última sessão ao abrir o app; senão, a da partida que acabou de carregar
  function offerRestore(id, atStartup) {
    const sess = autosaveStore.sessions[String(id)];
    if (!sess || !hasContent(sess.snapshot)) return;
    restoreOffer = { id: String(id), snap: sess.snapshot, atStartup };
    const { what, when } = describeSession(sess);
    $('restoreText').textContent = atStartup
      ? `Há uma análise não salva da partida ${id} (${what}, às ${when}).`
      : `Esta partida tem uma análise guardada (${what}, às ${when}).`;
    $('restoreNo').textContent = atStartup ? 'Descartar' : 'Começar do zero';
    $('restoreBar').hidden = false;
  }
  function hideRestoreOffer() { restoreOffer = null; $('restoreBar').hidden = true; }

  $('restoreYes').addEventListener('click', async () => {
    if (!restoreOffer) return;
    const { id, snap } = restoreOffer;
    hideRestoreOffer();
    if (snap.opts) { Object.assign(S.opts, snap.opts); syncOptsUI(); }
    if (S.match && String(S.match.id) === id) {
      applyRestore(snap);
      S.lastBoardSec = -1;
    } else {
      await loadMatch(id, snap);
    }
    autosaveLastSig = '';
    if (S.moments.length) showTab('moments');
    setStatus(`Análise da partida ${id} recuperada.`);
  });
  $('restoreNo').addEventListener('click', () => {
    if (!restoreOffer) return;
    const { id } = restoreOffer;
    hideRestoreOffer();
    delete autosaveStore.sessions[id];
    if (autosaveStore.last === id) autosaveStore.last = null;
    autosavePersist(false);
    autosaveLastSig = '';
  });

  setInterval(() => autosaveTick(false), 2000);
  window.addEventListener('beforeunload', () => autosaveTick(true));

  // ---------- Início ----------
  buildUI();
  setTool('move');
  fillRecent();
  resize();
  requestAnimationFrame(frame);
  loadAssets().catch((err) => setStatus('Não consegui carregar o mapa: ' + err.message, true));
  autosaveRead().then((store) => {
    autosaveStore = store;
    autosaveLoaded = true;
    if (!S.match && store.last) offerRestore(store.last, true);
  });
  window.__minimap = { S, loadMatch, parseTime }; // útil para depuração no DevTools
})();
