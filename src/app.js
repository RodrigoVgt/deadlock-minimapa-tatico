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
  const OBJ_KEYS = { 1: 'tier1_1', 3: 'tier1_3', 4: 'tier1_4', 5: 'tier2_1', 7: 'tier2_3', 8: 'tier2_4', 9: 'titan' };
  const LANE_NAME = { 1: 'esquerda', 2: 'centro-esq.', 3: 'meio', 4: 'direita' };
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

  // ---------- Estado ----------
  const S = {
    mapData: null, heroes: new Map(), items: null,
    match: null, t: 0, playing: false, speed: 4,
    tool: 'move', color: PALETTE[0], width: 4,
    drawings: [], undo: [], overrides: {}, selected: new Set(),
    opts: { pin: false, trails: true, deaths: true, objectives: true, names: false, chroma: false, layer: 'mid' },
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
  // Os marcadores de objetivo da API usam outro referencial; correção calibrada à mão.
  function objectiveToMap(team, id) {
    if (id === 0) {
      const ss = (S.mapData.entities && S.mapData.entities.base_sentries || []).filter((s) => s.team === team);
      if (!ss.length) return null;
      const x = ss.reduce((a, s) => a + s.position[0], 0) / ss.length;
      const y = ss.reduce((a, s) => a + s.position[1], 0) / ss.length;
      return worldToMap(x, y);
    }
    const key = OBJ_KEYS[id];
    const p = key && S.mapData.objective_positions[`team${team}_${key}`];
    if (!p) return null;
    return { u: 0.5 + (p.left_relative + 0.05 - 0.5) * 0.93, v: p.top_relative };
  }

  // ---------- Assets ----------
  async function loadAssets() {
    setStatus('Carregando mapa e heróis…');
    const [map, heroes] = await Promise.all([api('/v1/assets/map'), api('/v1/assets/heroes')]);
    S.mapData = map;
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
      if (restore) applyRestore(restore);
      for (const p of S.match.players) { preload(p.hero.token); preload(p.hero.icon); }
      for (const p of S.match.players) for (const it of p.items) { const a = S.items.get(it.id); if (a) preload(a.img); }
      rememberMatch(id);
      const winner = mi.winning_team != null ? ` · vitória: ${TEAM[mi.winning_team] ? TEAM[mi.winning_team].name : '?'}` : '';
      setStatus(`Partida ${id} · ${fmt(S.match.duration)}${winner}`);
      $('matchInput').value = id;
      S.lastBoardSec = -1; S.dirty = true;
      updatePlayButton();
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

    return { id: mi.match_id, duration, players, bySlot, kills, objectives, midBoss, winner: mi.winning_team };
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
  function render(c = ctx, size = S.size, forExport = false) {
    const W = size;
    const P = (m) => [m.u * W, m.v * W];
    c.save();
    c.clearRect(0, 0, W, W);
    if (forExport) { c.fillStyle = S.opts.chroma ? '#00ff00' : '#0d0f12'; c.fillRect(0, 0, W, W); }

    const mapImg = S.mapData && imgNow.get(mapImageUrl());
    if (mapImg) {
      c.save();
      // A imagem da API é uma silhueta quase preta: invertendo e escurecendo,
      // o chão fica cinza e as paredes escuras, legível no stream.
      c.filter = 'invert(1) brightness(0.34) contrast(1.5)';
      c.drawImage(mapImg, 0, 0, W, W);
      c.restore();
    }

    const m = S.match, t = S.t;
    const unit = W / 1000;

    if (m && S.opts.objectives) {
      for (const o of m.objectives) {
        if (!o.pos) continue;
        const dead = o.t > 0 && o.t <= t;
        const [x, y] = P(o.pos);
        const r = (o.id === 0 || o.id === 9 ? 15 : 11) * unit;
        c.save();
        c.translate(x, y); c.rotate(Math.PI / 4);
        c.fillStyle = dead ? 'rgba(60,60,60,0.85)' : TEAM[o.team].color;
        c.strokeStyle = dead ? '#777' : '#0b0b0b';
        c.lineWidth = 2 * unit;
        c.fillRect(-r / 2, -r / 2, r, r); c.strokeRect(-r / 2, -r / 2, r, r);
        c.restore();
        if (dead) {
          c.strokeStyle = '#bbb'; c.lineWidth = 1.5 * unit;
          c.beginPath(); c.moveTo(x - r * 0.45, y - r * 0.45); c.lineTo(x + r * 0.45, y + r * 0.45);
          c.moveTo(x + r * 0.45, y - r * 0.45); c.lineTo(x - r * 0.45, y + r * 0.45); c.stroke();
        }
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

    for (const d of S.drawings) if (drawingVisible(d)) drawShape(c, d, W);
    if (S.draft) drawShape(c, S.draft, W);

    if (forExport && m) {
      c.font = `700 ${16 * unit}px system-ui, sans-serif`; c.textAlign = 'left'; c.textBaseline = 'top';
      c.fillStyle = 'rgba(0,0,0,0.6)'; c.fillRect(10 * unit, 10 * unit, 190 * unit, 26 * unit);
      c.fillStyle = '#fff'; c.fillText(`Partida ${m.id} · ${fmt(t)}`, 16 * unit, 15 * unit);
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
    if (d.t == null) return true;
    return Math.abs(S.t - d.t) <= 8;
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
    for (const d of S.drawings) {
      if (d.t == null) continue;
      c.fillStyle = '#ffd23f'; c.beginPath(); c.moveTo(X(d.t), 2); c.lineTo(X(d.t) + 6, 6); c.lineTo(X(d.t), 10); c.fill();
    }
    c.fillStyle = '#fff'; c.fillRect(Math.round(X(S.t)) - 1, 2, 2, h - 4);
  }

  function trackEventsAt(px) {
    const m = S.match; if (!m) return [];
    const w = track.clientWidth;
    const X = (t) => (t / m.duration) * w;
    const out = [];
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
    S.undo.push(JSON.stringify({ drawings: S.drawings, overrides: S.overrides }));
    if (S.undo.length > 100) S.undo.shift();
  }
  function undo() {
    const s = S.undo.pop();
    if (!s) return;
    const o = JSON.parse(s);
    S.drawings = o.drawings; S.overrides = o.overrides;
    S.dirty = true; S.lastBoardSec = -1;
  }
  function commit(d) {
    pushUndo();
    d.t = S.opts.pin && S.match ? Math.round(S.t) : null;
    S.drawings.push(d);
    S.dirty = true;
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
      S.drawings.splice(idx, 1); S.dirty = true;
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
    S.t = clamp(((e.clientX - r.left) / r.width) * S.match.duration, 0, S.match.duration);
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
      app: 'deadlock-minimapa-tatico', version: 1,
      match_id: S.match ? S.match.id : null, t: Math.round(S.t),
      drawings: S.drawings, overrides: S.overrides, selected: [...S.selected], opts: S.opts,
    };
  }
  function applyRestore(o) {
    S.drawings = o.drawings || [];
    S.overrides = o.overrides || {};
    S.selected = new Set(o.selected || []);
    if (S.match && o.t != null) S.t = clamp(o.t, 0, S.match.duration);
    S.dirty = true;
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
  async function exportPng() {
    const size = 2048;
    const off = document.createElement('canvas');
    off.width = size; off.height = size;
    render(off.getContext('2d'), size, true);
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
    $('optPin').checked = S.opts.pin; $('optTrails').checked = S.opts.trails; $('optDeaths').checked = S.opts.deaths;
    $('optObjectives').checked = S.opts.objectives; $('optNames').checked = S.opts.names; $('optChroma').checked = S.opts.chroma;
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
    $('btnClear').addEventListener('click', () => { if (S.drawings.length) { pushUndo(); S.drawings = []; S.dirty = true; } });
    $('btnResetPos').addEventListener('click', () => { if (Object.keys(S.overrides).length) { pushUndo(); S.overrides = {}; S.dirty = true; S.lastBoardSec = -1; } });
    for (const [id, key] of [['optPin', 'pin'], ['optTrails', 'trails'], ['optDeaths', 'deaths'], ['optObjectives', 'objectives'], ['optNames', 'names'], ['optChroma', 'chroma']]) {
      $(id).addEventListener('change', (e) => { S.opts[key] = e.target.checked; syncOptsUI(); });
    }
    $('optLayer').addEventListener('change', (e) => { S.opts.layer = e.target.value; syncOptsUI(); });
    $('loadForm').addEventListener('submit', (e) => { e.preventDefault(); loadMatch($('matchInput').value); });
    $('btnPlay').addEventListener('click', togglePlay);
    $('speed').addEventListener('change', (e) => { S.speed = +e.target.value; });
    $('btnSave').addEventListener('click', saveAnalysis);
    $('btnOpen').addEventListener('click', openAnalysis);
    $('btnExport').addEventListener('click', exportPng);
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
      if (ev) seek(+ev.dataset.t - 5);
    });

    window.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
      if (tag === 'select') return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
      if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); saveAnalysis(); return; }
      if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); openAnalysis(); return; }
      if (ctrl && e.key.toLowerCase() === 'e') { e.preventDefault(); exportPng(); return; }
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

  // ---------- Início ----------
  buildUI();
  setTool('move');
  fillRecent();
  resize();
  requestAnimationFrame(frame);
  loadAssets().catch((err) => setStatus('Não consegui carregar o mapa: ' + err.message, true));
  window.__minimap = { S, loadMatch, parseTime }; // útil para depuração no DevTools
})();
