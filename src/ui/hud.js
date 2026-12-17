// HUD：控制面板、记分板、战报、坦克标签、回合横幅、策略对话框。全部用 DOM 实现，与渲染层解耦。
import { CONFIG } from '../engine/config.js';

const css = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
const fmtTime = (s) => {
  s = Math.max(0, Math.floor(s));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const REASONS = { elimination: '全歼对手', timeout: '时间到 · 按剩余血量判定（本回合命中不足 2 次打折）' };
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

export class HUD {
  constructor(doc, { strategies, handlers }) {
    this.doc = doc;
    this.strategies = strategies; // [{id, name, description, source}]
    this.h = handlers;
    this.$ = (id) => doc.getElementById(id);
    this.labels = new Map();
    this.rows = [];
    this.logCount = 0;
    this.bannerTimer = null;
    this.fps = 0;
    this.strategyIds = new Array(8).fill(null); // 每队当前选择

    this._seg(this.$('speed-seg'), [0.5, 1, 2, 4, 8], (v) => `${v}×`, 1, (v) => this.h.onSpeed(v));
    this._seg(this.$('rounds-seg'), [1, 3, 5, 7, 9], (v) => `${v} 回合`, 5, (v) => this.h.onRounds(v));
    this._seg(this.$('teams-seg'), [2, 3, 4, 5, 6, 7, 8], (v) => (v === 2 ? '1v1' : `${v} 方`), 4, (v) => this.h.onTeams(v));

    this.$('btn-start').onclick = () => this.h.onStart();
    this.$('btn-pause').onclick = () => this.h.onPause();
    this.$('btn-map').onclick = () => this.h.onNewMap();
    this.$('banner-btn').onclick = () => this.h.onStart();
    this.$('btn-strategies').onclick = () => this.openStrategyDialog();
    this.$('dlg-close').onclick = () => this.closeStrategyDialog();
    this.$('dlg-load').onclick = () => this._loadPasted();
    this.$('gpu-retry').onclick = () => this.h.onRetryWebGPU();
    this.$('seed').addEventListener('input', (e) => this.h.onSeed(e.target.value.trim()));
    this.$('strategy-code').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) this._loadPasted();
    });
    const bind = (id, key) => this.$(id).addEventListener('change', (e) => this.h.onOverlay(key, e.target.checked));
    bind('ck-intent', 'intent');
    bind('ck-labels', 'labels');
    bind('ck-particles', 'particles');
    this.$('ck-zone').addEventListener('change', (e) => this.h.onOverlay('zone', e.target.checked));
  }

  _seg(el, values, fmt, current, onPick) {
    el.innerHTML = '';
    for (const v of values) {
      const b = this.doc.createElement('button');
      b.type = 'button';
      b.textContent = fmt(v);
      b.dataset.v = v;
      b.className = v === current ? 'on' : '';
      b.onclick = () => { this.setSeg(el, v); onPick(v); };
      el.appendChild(b);
    }
  }

  setSeg(el, v) {
    for (const b of el.children) b.classList.toggle('on', Number(b.dataset.v) === v);
  }
  setSpeed(v) { this.setSeg(this.$('speed-seg'), v); }
  setFps(v) { if (v !== this.fps) { this.fps = v; this.$('fps').textContent = `${v} fps`; } }
  setRounds(v) { this.setSeg(this.$('rounds-seg'), v); }
  setTeams(v) { this.setSeg(this.$('teams-seg'), v); }

  setPaused(p) {
    this.$('btn-pause').textContent = p ? '▶ 继续' : '⏸ 暂停';
    this.$('btn-pause').classList.toggle('on', p);
  }

  setGpuInfo(text, warn = false) {
    const el = this.$('gpu-info');
    el.textContent = text;
    el.classList.toggle('warn', warn);
  }

  /** 底部提示条（按类别：'gpu' | 'strategies'；清除时只清除同类） */
  setNotice(kind, message) {
    if (!message) {
      if (this.noticeKind !== kind) return;
      this.noticeKind = null;
      this.$('gpu-notice').classList.add('hidden');
      return;
    }
    this.noticeKind = kind;
    this.$('gpu-notice-text').textContent = message;
    this.$('gpu-notice').classList.remove('hidden');
  }
  /** GPU 不可用时的提示条（游戏仍在用 Canvas2D 跑） */
  setGpuNotice(message) { this.setNotice('gpu', message); }

  fatal(html) {
    const el = this.$('fallback');
    el.innerHTML = html;
    el.classList.remove('hidden');
    this.$('hud').classList.add('hidden');
  }

  // ---------------------------------------------------------------- 策略列表
  /** 更新可选策略列表，尽量保留每队当前选择 */
  setStrategies(list, preferredIds) {
    this.strategies = list;
    // 没有指定时轮流分配：优先用非示例策略，让默认对局就是不同策略之间的较量
    const order = [...list.filter((s) => s.id !== 'example'), ...list.filter((s) => s.id === 'example')];
    for (let i = 0; i < 8; i++) {
      const pref = preferredIds?.[i] ?? this.strategyIds[i];
      this.strategyIds[i] = list.some((s) => s.id === pref) ? pref : (order[i % Math.max(1, order.length)]?.id ?? null);
    }
    this.buildTeamRows(this.teams ?? 4);
    this.renderStrategyList();
  }

  getStrategyIds(teams) { return this.strategyIds.slice(0, teams).map((id) => id ?? this.strategies[0]?.id); }

  buildTeamRows(teams) {
    this.teams = teams;
    const list = this.$('team-list');
    list.innerHTML = '';
    for (let i = 0; i < teams; i++) {
      const row = this.doc.createElement('div');
      row.className = 'team-row';
      const dot = this.doc.createElement('span');
      dot.className = 'dot';
      dot.style.setProperty('--c', css(CONFIG.colors[i]));
      const name = this.doc.createElement('span');
      name.className = 'tname';
      name.textContent = CONFIG.teams[i];
      const sel = this.doc.createElement('select');
      this._fillSelect(sel, this.strategyIds[i]);
      sel.onchange = () => { this.strategyIds[i] = sel.value; this.h.onStrategy(i, sel.value); };
      row.append(dot, name, sel);
      list.appendChild(row);
    }
  }

  _fillSelect(sel, current) {
    sel.innerHTML = '';
    for (const s of this.strategies) {
      const o = this.doc.createElement('option');
      o.value = s.id;
      o.textContent = s.name;
      o.title = `${s.id}${s.description ? ' — ' + s.description : ''}${s.source ? `（${s.source}）` : ''}`;
      sel.appendChild(o);
    }
    sel.value = this.strategies.some((s) => s.id === current) ? current : (this.strategies[0]?.id ?? '');
  }

  setStrategy(team, id) { this.strategyIds[team] = id; }

  // ---------------------------------------------------------------- 策略对话框
  openStrategyDialog() {
    this.renderStrategyList();
    this.$('strategy-error').textContent = '';
    this.$('dlg-backdrop').classList.remove('hidden');
    setTimeout(() => this.$('strategy-code').focus(), 50);
  }
  closeStrategyDialog() { this.$('dlg-backdrop').classList.add('hidden'); }

  async _loadPasted() {
    const code = this.$('strategy-code').value;
    const errEl = this.$('strategy-error');
    errEl.className = 'info';
    errEl.textContent = '正在加载…';
    const r = await this.h.onAddStrategy(code);
    if (r.ok) {
      errEl.className = 'ok';
      errEl.textContent = `已加载：${r.name}（已保存到本浏览器）`;
      this.$('strategy-code').value = '';
    } else {
      errEl.className = 'err';
      errEl.textContent = r.error;
    }
    this.renderStrategyList();
  }

  renderStrategyList() {
    const ul = this.$('strategy-list');
    ul.innerHTML = '';
    const items = this.h.onListStrategies(); // [{id, name, source, removable}]
    for (const s of items) {
      const li = this.doc.createElement('li');
      li.innerHTML = `<span class="dot" style="--c:#6ea8ff"></span><b>${esc(s.name)}</b><code>${esc(s.id)}</code><small>${esc(s.source)}</small>`;
      if (s.removable) {
        const btn = this.doc.createElement('button');
        btn.textContent = '删除';
        btn.className = 'mini';
        btn.onclick = async () => { await this.h.onRemoveStrategy(s.id); this.renderStrategyList(); };
        li.appendChild(btn);
      }
      ul.appendChild(li);
    }
    const errs = this.h.onStrategyErrors();
    const errBox = this.$('strategy-errors');
    errBox.innerHTML = errs.length ? errs.map((e) => `<div><b>${esc(e.source)}</b>：${esc(e.message)}</div>`).join('') : '';
    errBox.classList.toggle('hidden', !errs.length);
  }

  // ---------------------------------------------------------------- 事件
  onEvent(ev, match) {
    switch (ev.type) {
      case 'roundStart': {
        this.buildScoreboard(match.world);
        this.resetLabels(match.world);
        this.showBanner(`第 ${ev.round} 回合`, `${ev.rounds} 回合制 · 地图 ${ev.mapSeed}`, null, 1800);
        break;
      }
      case 'kill': {
        const w = match.world;
        const vc = css(w.teams[ev.victimTeam].color);
        if (ev.killerTeam === null) this.log(`<b style="color:${css(w.teams[ev.victimTeam].color)}">${ev.victimName}</b> 在锁圈外被淘汰`, ev.t);
        else this.log(`<b style="color:${css(w.teams[ev.killerTeam].color)}">${ev.killerName}</b> 击毁了 <b style="color:${vc}">${ev.victimName}</b>`, ev.t);
        break;
      }
      case 'roundEnd': {
        const w = match.world;
        if (ev.winner === null) {
          this.showBanner('平局', REASONS[ev.reason] ?? ev.reason, '#ffb347', 2600);
          this.log(`回合 ${ev.round} 平局（${REASONS[ev.reason] ?? ev.reason}）`, ev.t);
        } else {
          const tm = w.teams[ev.winner];
          const scoreTxt = ev.scores.map((s, i) => `${w.teams[i].name}${s}`).join(' · ');
          this.showBanner(`${tm.name} 获胜`, `${REASONS[ev.reason] ?? ev.reason} · ${scoreTxt}`, css(tm.color), 2600);
          this.log(`<b style="color:${css(tm.color)}">${tm.name}</b> 赢下第 ${ev.round} 回合`, ev.t);
        }
        break;
      }
      case 'matchEnd': {
        const w = match.world;
        const top = ev.standings[0];
        const champs = ev.standings.filter((s) => s.score === top.score && top.score > 0);
        const names = champs.map((s) => `<b style="color:${css(w.teams[s.team].color)}">${w.teams[s.team].name}</b>`).join('、');
        const table = ev.standings.map((s) => `${w.teams[s.team].name} ${s.score}胜/${s.kills}杀`).join('　');
        // 全部回合平局（无人得分）：没有冠军，别显示成"🏆  夺冠"
        const title = champs.length > 1 ? `${names} 并列夺冠` : champs.length === 1 ? `🏆 ${names} 夺冠` : '🤝 全场平局，无人夺冠';
        this.showBanner(title, table, champs.length ? css(w.teams[champs[0].team].color) : null, 0, true, '▶ 再来一局');
        this.log(`比赛结束：${table}`, ev.t);
        break;
      }
      case 'error': {
        this.log(`<span class="err">[${CONFIG.teams[ev.team]}] 策略 ${esc(ev.strategy)} 异常：${esc(ev.message)}</span>`, ev.t);
        break;
      }
      case 'log': {
        this.log(`<span style="color:${css(CONFIG.colors[ev.team])}">[${CONFIG.teams[ev.team]}]</span> ${esc(ev.message)}`, ev.t);
        break;
      }
      default: break;
    }
  }

  log(html, t) {
    const ul = this.$('log');
    const li = this.doc.createElement('li');
    li.innerHTML = `<span class="t">${fmtTime(t ?? 0)}</span>${html}`;
    ul.prepend(li);
    if (++this.logCount > 80) { ul.lastChild?.remove(); this.logCount--; }
  }

  showBanner(title, sub, color, ms, sticky = false, btnText = null) {
    const b = this.$('banner');
    this.$('banner-title').innerHTML = title;
    this.$('banner-sub').textContent = sub ?? '';
    if (btnText) this.$('banner-btn').textContent = btnText;
    b.style.setProperty('--c', color ?? '#e6edf7');
    b.classList.remove('hidden');
    b.classList.toggle('sticky', sticky);
    this.$('banner-btn').classList.toggle('hidden', !sticky);
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    clearTimeout(this.bannerTimer);
    if (!sticky && ms > 0) this.bannerTimer = setTimeout(() => b.classList.add('hidden'), ms);
  }

  // ---------------------------------------------------------------- 准备阶段（未开局）
  /** 页面加载后不自动开局：中央横幅提示 + 右侧记分板预览当前阵容 */
  showIdle() {
    this.$('round-info').textContent = '未开始';
    this.$('timer').textContent = '待开始';
    this.refreshIdle();
    this.showBanner('准备就绪', '选好阵容、回合数与地图种子后，点「开始新一局」或按 Enter', null, 0, true, '▶ 开始新一局');
  }

  /** 阵容 / 阵营数变化时刷新记分板预览（只在未开局时有意义） */
  refreshIdle() { this.buildIdleScoreboard(); }

  buildIdleScoreboard() {
    const table = this.$('score-table');
    table.innerHTML = '';
    const thead = this.doc.createElement('thead');
    thead.innerHTML = '<tr><th>阵营 / 策略</th><th>血量</th><th class="n">击杀</th><th class="n">胜场</th></tr>';
    const tbody = this.doc.createElement('tbody');
    for (let i = 0; i < (this.teams ?? 4); i++) {
      const tr = this.doc.createElement('tr');
      const sid = this.strategyIds[i];
      const sname = this.strategies.find((s) => s.id === sid)?.name ?? '（未选择）';
      // 注意：td 本身不能 display:flex（否则它不再是表格单元格，浏览器会把相邻的非单元格并进一个匿名单元格，整行列错位）。
      // 需要横排的内容都包在 td 里面的容器里（.who / .hp-in）。
      tr.innerHTML = `<td><div class="who"><span class="dot" style="--c:${css(CONFIG.colors[i])}"></span><div class="tm"><b>${CONFIG.teams[i]}</b><small>${esc(sname)}</small></div></div></td>
        <td class="hp"><div class="hp-in"><div class="bar"><i></i></div><span>—</span></div></td><td class="n">—</td><td class="n">—</td>`;
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
  }

  // ---------------------------------------------------------------- 记分板
  buildScoreboard(world) {
    const table = this.$('score-table');
    table.innerHTML = '';
    this.rows = [];
    const thead = this.doc.createElement('thead');
    thead.innerHTML = '<tr><th>阵营 / 策略</th><th>血量</th><th class="n">击杀</th><th class="n">胜场</th></tr>';
    const tbody = this.doc.createElement('tbody');
    for (const tm of world.teams) {
      const tr = this.doc.createElement('tr');
      tr.innerHTML = `<td><div class="who"><span class="dot" style="--c:${css(tm.color)}"></span><div class="tm"><b>${tm.name}</b><small data-f="strat">${esc(tm.strategy.name)}</small></div></div></td>
        <td class="hp"><div class="hp-in"><div class="bar"><i></i></div><span data-f="hp">100</span></div></td>
        <td class="n" data-f="kills">0</td><td class="n" data-f="wins">0</td>`;
      tbody.appendChild(tr);
      this.rows.push(tr);
    }
    table.append(thead, tbody);
  }

  resetLabels(world) {
    const layer = this.$('labels');
    layer.innerHTML = '';
    this.labels.clear();
    for (const t of world.tanks) {
      const el = this.doc.createElement('div');
      el.className = 'label';
      el.style.setProperty('--c', css(t.color));
      el.innerHTML = `<b>${t.name}</b><span class="s"></span><em></em>`;
      layer.appendChild(el);
      this.labels.set(t.id, { el, s: el.querySelector('.s'), em: el.querySelector('em') });
    }
  }

  // ---------------------------------------------------------------- 每帧更新
  update(match, view, state) {
    const world = match.world;
    if (!world) return;
    const maxScore = Math.max(0, ...match.scores);
    world.teams.forEach((tm, i) => {
      const tr = this.rows[i];
      if (!tr) return;
      const t = tm.tank;
      const pct = t.alive ? Math.max(0, t.hp / CONFIG.tank.maxHp) * 100 : 0;
      const fill = tr.querySelector('.bar i');
      fill.style.width = `${pct}%`;
      fill.className = pct > 50 ? 'ok' : pct > 25 ? 'mid' : 'low';
      const hpEl = tr.querySelector('[data-f="hp"]');
      const hpTxt = t.alive ? String(Math.max(0, Math.ceil(t.hp))) : '阵亡';
      if (hpEl.textContent !== hpTxt) hpEl.textContent = hpTxt;
      const stratEl = tr.querySelector('[data-f="strat"]');
      if (stratEl.textContent !== tm.strategy.name) stratEl.textContent = tm.strategy.name;
      // 击杀显示整场比赛的累计（match.kills 跨回合累计，与比赛结束横幅的"N胜/M杀"同口径）；坦克的 t.kills 只是本回合的
      const k = String(match.kills?.[i] ?? t.kills), w = String(match.scores[i] ?? 0);
      const kEl = tr.querySelector('[data-f="kills"]'), wEl = tr.querySelector('[data-f="wins"]');
      if (kEl.textContent !== k) kEl.textContent = k;
      if (wEl.textContent !== w) wEl.textContent = w;
      tr.classList.toggle('dead', !t.alive);
      tr.classList.toggle('lead', match.scores[i] === maxScore && maxScore > 0);
    });

    const info = this.$('round-info');
    const timer = this.$('timer');
    const total = match.settings?.rounds ?? state.rounds;
    const z = world.zone;
    const zoneTxt = z && z.active
      ? (z.ramping ? ` · 锁圈收缩中 → ${z.nextR.toFixed(0)} 格`
        : z.nextT !== null ? ` · 锁圈 ${Math.ceil(z.nextT - world.battleTime)}s 后收缩到 ${z.nextR.toFixed(0)} 格`
        : ` · 锁圈已收至 ${z.r.toFixed(0)} 格`)
      : '';
    info.textContent = `第 ${match.round}/${total} 回合${zoneTxt}`;
    if (world.state === 'countdown') timer.textContent = '准备…';
    else if (world.state === 'over') timer.textContent = match.phase === 'matchOver' ? '比赛结束' : '回合结束';
    else timer.textContent = `剩余 ${fmtTime(CONFIG.round.timeLimit - world.battleTime)}`;
    timer.classList.toggle('urgent', world.state === 'running' && CONFIG.round.timeLimit - world.battleTime < 15);

    for (const t of world.tanks) {
      const L = this.labels.get(t.id);
      if (!L) continue;
      if (!state.labels || !t.alive) { if (L.el.style.display !== 'none') L.el.style.display = 'none'; continue; }
      const x = t.x * view.cssScale + view.cssOx, y = t.y * view.cssScale + view.cssOy;
      L.el.style.display = '';
      L.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, calc(-100% - ${(0.95 * view.cssScale).toFixed(1)}px))`;
      const strat = t.strategy.name;
      if (L.s.textContent !== strat) L.s.textContent = strat;
      const label = t.cmd?.debug?.label ?? '';
      if (L.em.textContent !== label) L.em.textContent = label;
    }

    this.setFps(state.fps);
  }
}
