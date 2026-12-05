/* =========================================================
 * 天氣儀表板 — 資料來源：Open-Meteo（免費、免金鑰、支援 CORS）
 * ========================================================= */

const API = {
  geo: 'https://geocoding-api.open-meteo.com/v1/search',
  forecast: 'https://api.open-meteo.com/v1/forecast',
  air: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  reverse: 'https://api.bigdatacloud.net/data/reverse-geocode-client',
};
const REFRESH_MS = 10 * 60 * 1000; // 每 10 分鐘自動更新
const DEFAULT_PLACE = { name: '臺北市', admin: '', country: '台灣', lat: 25.033, lon: 121.5654 };

/* ---------- 小工具 ---------- */
const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem('wx_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wx_' + k, JSON.stringify(v)); } catch { /* 忽略 */ } },
};

async function fetchJSON(url, timeout = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('連線逾時');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const pad = (n) => String(n).padStart(2, '0');
const toMin = (iso) => { const [h, m] = iso.slice(11, 16).split(':').map(Number); return h * 60 + m; };
const round = (v) => (v == null || isNaN(v) ? '--' : Math.round(v));

/* ---------- 天氣代碼（WMO） ---------- */
const WMO = {
  0: ['晴朗', '☀️', '🌙', 'clear'],
  1: ['大致晴朗', '🌤️', '🌙', 'clear'],
  2: ['局部多雲', '⛅', '☁️', 'cloudy'],
  3: ['陰天', '☁️', '☁️', 'cloudy'],
  45: ['起霧', '🌫️', '🌫️', 'fog'],
  48: ['霧凇', '🌫️', '🌫️', 'fog'],
  51: ['毛毛雨', '🌦️', '🌧️', 'rain'],
  53: ['毛毛雨', '🌦️', '🌧️', 'rain'],
  55: ['濃毛毛雨', '🌧️', '🌧️', 'rain'],
  56: ['凍毛毛雨', '🌧️', '🌧️', 'rain'],
  57: ['凍毛毛雨', '🌧️', '🌧️', 'rain'],
  61: ['小雨', '🌦️', '🌧️', 'rain'],
  63: ['中雨', '🌧️', '🌧️', 'rain'],
  65: ['大雨', '🌧️', '🌧️', 'rain'],
  66: ['凍雨', '🌧️', '🌧️', 'rain'],
  67: ['強凍雨', '🌧️', '🌧️', 'rain'],
  71: ['小雪', '🌨️', '🌨️', 'snow'],
  73: ['中雪', '🌨️', '🌨️', 'snow'],
  75: ['大雪', '❄️', '❄️', 'snow'],
  77: ['冰晶', '🌨️', '🌨️', 'snow'],
  80: ['陣雨', '🌦️', '🌧️', 'rain'],
  81: ['較強陣雨', '🌧️', '🌧️', 'rain'],
  82: ['豪大陣雨', '⛈️', '⛈️', 'storm'],
  85: ['陣雪', '🌨️', '🌨️', 'snow'],
  86: ['強陣雪', '❄️', '❄️', 'snow'],
  95: ['雷雨', '⛈️', '⛈️', 'storm'],
  96: ['雷雨伴冰雹', '⛈️', '⛈️', 'storm'],
  99: ['強雷雨伴冰雹', '⛈️', '⛈️', 'storm'],
};
function wmo(code, isDay = 1) {
  const w = WMO[code] || ['未知', '🌡️', '🌡️', 'cloudy'];
  return { text: w[0], icon: isDay ? w[1] : w[2], group: w[3] };
}

const DIRS = ['北', '北北東', '東北', '東北東', '東', '東南東', '東南', '南南東', '南', '南南西', '西南', '西南西', '西', '西北西', '西北', '北北西'];
const windDir = (deg) => DIRS[Math.round(((deg % 360) / 22.5)) % 16] + '風';

function uvLevel(uv) {
  if (uv == null) return '—';
  if (uv < 3) return '低量級';
  if (uv < 6) return '中量級';
  if (uv < 8) return '高量級';
  if (uv < 11) return '過量級';
  return '危險級';
}
function aqiLevel(v) {
  if (v == null) return ['—', 'rgba(255,255,255,.15)'];
  if (v <= 50) return ['良好', 'rgba(60,207,110,.55)'];
  if (v <= 100) return ['普通', 'rgba(245,213,71,.55)'];
  if (v <= 150) return ['對敏感族群不健康', 'rgba(245,154,60,.6)'];
  if (v <= 200) return ['對所有族群不健康', 'rgba(232,80,74,.6)'];
  if (v <= 300) return ['非常不健康', 'rgba(155,89,208,.6)'];
  return ['危害', 'rgba(122,31,61,.7)'];
}

/* ---------- 狀態 ---------- */
const state = {
  place: store.get('place', DEFAULT_PLACE),
  unit: store.get('unit', 'C'),
  recent: store.get('recent', []),
  data: null,
  air: null,
  hi: 0,
  updatedAt: null,
  nextAt: 0,
  loading: false,
};

/* ---------- 讀取資料 ---------- */
async function loadWeather(place, { silent = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  state.place = place;
  store.set('place', place);
  addRecent(place);
  $('#refreshBtn').classList.add('spinning');
  if (!silent) showStatus(`正在取得「${place.name}」的最新天氣資料…`);

  const unit = state.unit === 'F' ? '&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch' : '';
  const fUrl = `${API.forecast}?latitude=${place.lat}&longitude=${place.lon}`
    + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m'
    + '&hourly=temperature_2m,precipitation_probability,weather_code,is_day,uv_index,visibility'
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max,precipitation_sum'
    + `&timezone=auto&forecast_days=7${unit}`;
  const aUrl = `${API.air}?latitude=${place.lat}&longitude=${place.lon}&current=us_aqi,pm2_5,pm10,ozone&timezone=auto`;

  try {
    const [data, air] = await Promise.all([fetchJSON(fUrl), fetchJSON(aUrl).catch(() => null)]);
    state.data = data;
    state.air = air;
    state.updatedAt = new Date();
    render();
    hideStatus();
  } catch (e) {
    showStatus(`無法取得天氣資料：${e.message}。請確認網路連線後按 ⟳ 重試。`, true);
  } finally {
    state.loading = false;
    state.nextAt = Date.now() + REFRESH_MS;
    $('#refreshBtn').classList.remove('spinning');
  }
}

/* ---------- 畫面渲染 ---------- */
function render() {
  const d = state.data;
  const c = d.current;
  const p = state.place;

  const curKey = c.time.slice(0, 13);
  state.hi = Math.max(0, d.hourly.time.findIndex((t) => t.slice(0, 13) === curKey));
  const hi = state.hi;

  const w = wmo(c.weather_code, c.is_day);
  setTheme(w.group, c.is_day);

  $('#place').textContent = p.name;
  $('#curIcon').textContent = w.icon;
  $('#curTemp').textContent = round(c.temperature_2m) + '°';
  $('#curDesc').textContent = w.text;
  $('#curRange').textContent = `最高 ${round(d.daily.temperature_2m_max[0])}° ・ 最低 ${round(d.daily.temperature_2m_min[0])}°`
    + ([p.admin, p.country].filter(Boolean).length ? ` ・ ${[p.admin, p.country].filter(Boolean).join('，')}` : '');
  updateClock();

  // 指標
  const windU = state.unit === 'F' ? 'mph' : 'km/h';
  const uv = d.hourly.uv_index?.[hi];
  const vis = d.hourly.visibility?.[hi];
  const pop = d.hourly.precipitation_probability?.[hi];
  const items = [
    ['🌡️', '體感溫度', round(c.apparent_temperature) + '°', '', c.apparent_temperature < c.temperature_2m ? '感覺較涼' : '感覺較暖'],
    ['💧', '相對濕度', round(c.relative_humidity_2m), '%', c.relative_humidity_2m > 80 ? '潮濕' : c.relative_humidity_2m < 40 ? '乾燥' : '舒適'],
    [`<span class="wind-arrow" style="transform:rotate(${c.wind_direction_10m + 180}deg)">↑</span>`, '風速', round(c.wind_speed_10m), windU, `${windDir(c.wind_direction_10m)}・陣風 ${round(c.wind_gusts_10m)}`],
    ['☔', '降雨機率', round(pop), '%', `目前雨量 ${c.precipitation ?? 0} ${state.unit === 'F' ? 'in' : 'mm'}`],
    ['🔆', '紫外線指數', uv == null ? '--' : uv.toFixed(1), '', uvLevel(uv)],
    ['☁️', '雲量', round(c.cloud_cover), '%', c.cloud_cover > 70 ? '雲量多' : c.cloud_cover > 30 ? '部分雲' : '雲量少'],
    ['🧭', '氣壓', round(c.pressure_msl), 'hPa', c.pressure_msl < 1005 ? '偏低' : c.pressure_msl > 1020 ? '偏高' : '正常'],
    ['👁️', '能見度', vis == null ? '--' : (vis / 1000).toFixed(vis < 10000 ? 1 : 0), 'km', vis >= 10000 ? '良好' : vis >= 4000 ? '普通' : '不佳'],
  ];
  $('#metrics').innerHTML = items.map(([ic, lbl, val, u, note]) => `
    <div class="metric">
      <div class="m-lbl">${ic} ${lbl}</div>
      <div class="m-val">${val}<small>${u}</small></div>
      <div class="m-note">${note}</div>
    </div>`).join('');

  renderSun();
  renderAir();
  drawHourly();
  renderDaily();
  renderRecent();
  $('#updated').textContent = '最後更新：' + state.updatedAt.toLocaleTimeString('zh-TW', { hour12: false });
}

function renderSun() {
  const d = state.data;
  const rise = d.daily.sunrise[0], set = d.daily.sunset[0];
  const r = toMin(rise), s = toMin(set), now = toMin(d.current.time);
  $('#sunrise').textContent = rise.slice(11, 16);
  $('#sunset').textContent = set.slice(11, 16);
  const len = s - r;
  $('#daylen').textContent = `${Math.floor(len / 60)} 時 ${len % 60} 分`;

  const isDay = now >= r && now <= s;
  const frac = Math.min(1, Math.max(0, (now - r) / (s - r)));
  const ang = Math.PI * (1 - frac);
  const cx = 110, cy = 105, R = 90;
  const x = cx + R * Math.cos(ang), y = cy - R * Math.sin(ang);
  const dot = $('#sunDot');
  dot.setAttribute('cx', x.toFixed(1));
  dot.setAttribute('cy', isDay ? y.toFixed(1) : 105);
  dot.classList.toggle('night', !isDay);
  const arc = $('#arcDone');
  const total = Math.PI * R;
  arc.style.strokeDasharray = `${total}`;
  arc.style.strokeDashoffset = `${total * (1 - frac)}`;
}

function renderAir() {
  const a = state.air?.current;
  const v = a?.us_aqi;
  const [lvl, color] = aqiLevel(v);
  $('#aqiVal').textContent = round(v);
  $('#aqiLvl').textContent = lvl;
  $('#aqiLvl').style.background = color;
  $('#aqiMarker').style.left = v == null ? '0%' : Math.min(100, (v / 300) * 100) + '%';
  $('#pm25').textContent = a ? round(a.pm2_5) + ' μg/m³' : '--';
  $('#pm10').textContent = a ? round(a.pm10) + ' μg/m³' : '--';
  $('#o3').textContent = a ? round(a.ozone) + ' μg/m³' : '--';
}

function renderDaily() {
  const d = state.data.daily;
  const lo = Math.min(...d.temperature_2m_min), hi = Math.max(...d.temperature_2m_max);
  const span = Math.max(1, hi - lo);
  const wk = ['日', '一', '二', '三', '四', '五', '六'];
  $('#dailyList').innerHTML = d.time.map((t, i) => {
    const dt = new Date(t + 'T00:00');
    const name = i === 0 ? '今天' : i === 1 ? '明天' : '週' + wk[dt.getDay()];
    const w = wmo(d.weather_code[i], 1);
    const mn = d.temperature_2m_min[i], mx = d.temperature_2m_max[i];
    const left = ((mn - lo) / span) * 100, width = ((mx - mn) / span) * 100;
    const pp = d.precipitation_probability_max[i];
    return `<div class="day-row" title="${w.text}">
      <div class="d-name">${name}<small>${dt.getMonth() + 1}/${dt.getDate()}</small></div>
      <div class="d-icon">${w.icon}</div>
      <div class="d-pop">${pp ? '💧' + pp + '%' : ''}</div>
      <div class="d-min">${round(mn)}°</div>
      <div class="range"><span style="left:${left}%;width:${Math.max(width, 3)}%"></span></div>
      <div class="d-max">${round(mx)}°</div>
    </div>`;
  }).join('');
}

/* ---------- 逐時圖表（Canvas） ---------- */
function drawHourly() {
  const d = state.data;
  if (!d) return;
  const canvas = $('#hourlyChart');
  const W = canvas.parentElement.clientWidth, H = 230;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = W * dpr; canvas.height = H * dpr;
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const idx = [];
  for (let i = state.hi; i < state.hi + 25 && i < d.hourly.time.length; i++) idx.push(i);
  const temps = idx.map((i) => d.hourly.temperature_2m[i]);
  const pops = idx.map((i) => d.hourly.precipitation_probability[i] ?? 0);

  const padX = 22, top = 62, chartH = 80, barTop = top + chartH + 22, barH = 36;
  const step = (W - padX * 2) / (idx.length - 1);
  const tMin = Math.min(...temps), tMax = Math.max(...temps), span = Math.max(tMax - tMin, 1);
  const X = (i) => padX + i * step;
  const Y = (t) => top + chartH - ((t - tMin) / span) * chartH;
  const labelEvery = W < 600 ? 4 : W < 900 ? 3 : 2;

  // 降雨機率長條
  const bw = Math.max(3, step * 0.55);
  idx.forEach((_, i) => {
    const h = (pops[i] / 100) * barH;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(X(i) - bw / 2, barTop, bw, barH);
    ctx.fillStyle = 'rgba(120,190,255,0.8)';
    ctx.fillRect(X(i) - bw / 2, barTop + barH - h, bw, h);
  });

  // 溫度曲線
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(X(0), Y(temps[0]));
    for (let i = 1; i < temps.length; i++) {
      const xc = (X(i - 1) + X(i)) / 2;
      ctx.bezierCurveTo(xc, Y(temps[i - 1]), xc, Y(temps[i]), X(i), Y(temps[i]));
    }
  };
  path();
  ctx.lineTo(X(temps.length - 1), top + chartH + 6);
  ctx.lineTo(X(0), top + chartH + 6);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, top, 0, top + chartH);
  g.addColorStop(0, 'rgba(255,209,102,0.45)');
  g.addColorStop(1, 'rgba(255,209,102,0)');
  ctx.fillStyle = g;
  ctx.fill();

  path();
  ctx.strokeStyle = '#ffd166';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 標籤
  ctx.textAlign = 'center';
  idx.forEach((hIdx, i) => {
    if (i % labelEvery !== 0) return;
    const x = X(i), y = Y(temps[i]);
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();

    ctx.font = '600 13px "Noto Sans TC","Microsoft JhengHei",sans-serif';
    ctx.fillText(round(temps[i]) + '°', x, y - 10);

    ctx.font = '20px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
    ctx.fillText(wmo(d.hourly.weather_code[hIdx], d.hourly.is_day[hIdx]).icon, x, 22);

    ctx.font = '11px "Noto Sans TC","Microsoft JhengHei",sans-serif';
    ctx.fillStyle = 'rgba(170,215,255,0.95)';
    if (pops[i] > 0) ctx.fillText(pops[i] + '%', x, barTop - 4);

    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '12px "Noto Sans TC","Microsoft JhengHei",sans-serif';
    ctx.fillText(i === 0 ? '現在' : d.hourly.time[hIdx].slice(11, 16), x, H - 8);
  });
}

/* ---------- 主題與特效 ---------- */
let currentTheme = '';
function setTheme(group, isDay) {
  const theme = `theme-${group}-${isDay ? 'day' : 'night'}`;
  if (theme === currentTheme) return;
  currentTheme = theme;
  document.body.className = theme;

  const fx = $('#bgFx');
  fx.innerHTML = '';
  const rnd = (a, b) => a + Math.random() * (b - a);
  if (group === 'rain' || group === 'storm') {
    for (let i = 0; i < 80; i++) {
      const el = document.createElement('div');
      el.className = 'drop';
      el.style.left = rnd(0, 105) + '%';
      el.style.animationDuration = rnd(0.6, 1.1) + 's';
      el.style.animationDelay = rnd(-2, 0) + 's';
      el.style.opacity = rnd(0.3, 0.9);
      fx.appendChild(el);
    }
  } else if (group === 'snow') {
    for (let i = 0; i < 55; i++) {
      const el = document.createElement('div');
      el.className = 'flake';
      el.textContent = '❄';
      el.style.left = rnd(-5, 100) + '%';
      el.style.fontSize = rnd(8, 18) + 'px';
      el.style.animationDuration = rnd(6, 14) + 's';
      el.style.animationDelay = rnd(-14, 0) + 's';
      fx.appendChild(el);
    }
  } else if (!isDay && (group === 'clear' || group === 'cloudy')) {
    const n = group === 'clear' ? 90 : 25;
    for (let i = 0; i < n; i++) {
      const el = document.createElement('div');
      el.className = 'star';
      el.style.left = rnd(0, 100) + '%';
      el.style.top = rnd(0, 60) + '%';
      el.style.animationDuration = rnd(2, 5) + 's';
      el.style.animationDelay = rnd(-5, 0) + 's';
      fx.appendChild(el);
    }
  }
}

/* ---------- 時鐘與自動更新 ---------- */
function updateClock() {
  if (!state.data) return;
  try {
    $('#localTime').textContent = '當地時間 ' + new Date().toLocaleString('zh-TW', {
      timeZone: state.data.timezone, month: 'long', day: 'numeric', weekday: 'long',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
  } catch {
    $('#localTime').textContent = '';
  }
}

setInterval(() => {
  updateClock();
  const left = Math.max(0, state.nextAt - Date.now());
  if (state.nextAt) $('#countdown').textContent = `下次自動更新：${pad(Math.floor(left / 60000))}:${pad(Math.floor(left / 1000) % 60)}`;
  if (state.nextAt && left === 0 && !state.loading && document.visibilityState === 'visible') {
    loadWeather(state.place, { silent: true });
  }
}, 1000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.updatedAt && Date.now() - state.updatedAt > REFRESH_MS) {
    loadWeather(state.place, { silent: true });
  }
});

/* ---------- 狀態訊息 ---------- */
function showStatus(msg, isError = false) {
  const el = $('#status');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.hidden = false;
}
function hideStatus() { $('#status').hidden = true; }

/* ---------- 搜尋與建議 ---------- */
let suggestions = [];
let activeIdx = -1;

async function geocode(q) {
  const url = `${API.geo}?name=${encodeURIComponent(q)}&count=8&language=zh&format=json`;
  const r = await fetchJSON(url);
  return (r.results || []).map((x) => ({
    name: x.name, admin: x.admin1 || '', country: x.country || '', lat: x.latitude, lon: x.longitude,
  }));
}

function showSuggestions(list, emptyMsg) {
  const ul = $('#suggestions');
  ul.innerHTML = '';
  suggestions = list;
  activeIdx = -1;
  if (!list.length) {
    if (emptyMsg) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = emptyMsg;
      ul.appendChild(li);
      ul.hidden = false;
    } else ul.hidden = true;
    return;
  }
  list.forEach((p, i) => {
    const li = document.createElement('li');
    const a = document.createElement('span');
    a.textContent = p.name;
    const b = document.createElement('span');
    b.className = 's-sub';
    b.textContent = [p.admin, p.country].filter(Boolean).join('，');
    li.append(a, b);
    li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
    ul.appendChild(li);
  });
  ul.hidden = false;
}

function choose(i) {
  const p = suggestions[i];
  if (!p) return;
  $('#suggestions').hidden = true;
  $('#searchInput').value = '';
  $('#searchInput').blur();
  loadWeather(p);
}

const liveSearch = debounce(async (q) => {
  if (q.length < 1) return showSuggestions([]);
  try {
    const list = await geocode(q);
    if ($('#searchInput').value.trim() === q) showSuggestions(list, '找不到符合的地區，試試其他寫法（例如英文名稱）');
  } catch { /* 安靜失敗 */ }
}, 300);

async function submitSearch() {
  const q = $('#searchInput').value.trim();
  if (!q) return;
  if (activeIdx >= 0) return choose(activeIdx);
  try {
    const list = await geocode(q);
    if (!list.length) return showSuggestions([], `找不到「${q}」，試試其他寫法（例如英文名稱）`);
    suggestions = list;
    choose(0);
  } catch (e) {
    showStatus('搜尋失敗：' + e.message, true);
  }
}

$('#searchInput').addEventListener('input', (e) => liveSearch(e.target.value.trim()));
$('#searchInput').addEventListener('keydown', (e) => {
  const items = [...$('#suggestions').querySelectorAll('li:not(.empty)')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!items.length) return;
    e.preventDefault();
    activeIdx = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('active', i === activeIdx));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    submitSearch();
  } else if (e.key === 'Escape') {
    $('#suggestions').hidden = true;
  }
});
$('#searchInput').addEventListener('blur', () => setTimeout(() => ($('#suggestions').hidden = true), 150));
$('#searchBtn').addEventListener('click', submitSearch);

/* ---------- 最近查詢 ---------- */
const keyOf = (p) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;
function addRecent(p) {
  state.recent = [p, ...state.recent.filter((r) => keyOf(r) !== keyOf(p))].slice(0, 6);
  store.set('recent', state.recent);
}
function renderRecent() {
  const box = $('#recent');
  box.innerHTML = '';
  state.recent.forEach((p) => {
    const chip = document.createElement('span');
    chip.className = 'chip' + (keyOf(p) === keyOf(state.place) ? ' active' : '');
    const label = document.createElement('span');
    label.textContent = p.name;
    const x = document.createElement('span');
    x.className = 'x';
    x.textContent = '×';
    x.title = '移除';
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      state.recent = state.recent.filter((r) => keyOf(r) !== keyOf(p));
      store.set('recent', state.recent);
      renderRecent();
    });
    chip.append(label, x);
    chip.addEventListener('click', () => loadWeather(p));
    box.appendChild(chip);
  });
}

/* ---------- 按鈕 ---------- */
$('#refreshBtn').addEventListener('click', () => loadWeather(state.place));

$('#unitBtn').textContent = '°' + state.unit;
$('#unitBtn').addEventListener('click', () => {
  state.unit = state.unit === 'C' ? 'F' : 'C';
  store.set('unit', state.unit);
  $('#unitBtn').textContent = '°' + state.unit;
  loadWeather(state.place);
});

$('#locateBtn').addEventListener('click', () => {
  if (!navigator.geolocation) return showStatus('此瀏覽器不支援定位功能', true);
  showStatus('正在取得你的位置…');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const { latitude: lat, longitude: lon } = pos.coords;
    let place = { name: '目前位置', admin: '', country: '', lat, lon };
    try {
      const r = await fetchJSON(`${API.reverse}?latitude=${lat}&longitude=${lon}&localityLanguage=zh`, 6000);
      place = { name: r.city || r.locality || '目前位置', admin: r.principalSubdivision || '', country: r.countryName || '', lat, lon };
    } catch { /* 用預設名稱 */ }
    loadWeather(place);
  }, (err) => {
    showStatus('無法取得位置：' + (err.code === 1 ? '你拒絕了定位權限' : err.message) + '。請改用上方搜尋。', true);
  }, { timeout: 10000, maximumAge: 300000 });
});

window.addEventListener('resize', debounce(drawHourly, 150));

/* ---------- 啟動 ---------- */
renderRecent();
loadWeather(state.place);
