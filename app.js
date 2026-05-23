const POLYGON_KEY = '6ZapCsJLUNRvryKjiOGrmN_7vZP7gWfH';
const ANTHROPIC_KEY = '';

let tradeHistory = JSON.parse(localStorage.getItem('scalpiq_history') || '[]');

function fmt(n) {
  if (n == null || isNaN(n)) return 'N/A';
  return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(0) + 'K' : String(n);
}

function nowStr() {
  return new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function updateClock() {
  const el = document.getElementById('clock');
  if (el) el.textContent = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });
}

function updateMarketStatus() {
  const now = new Date();
  const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const day = et.getDay();
  const h = et.getHours();
  const m = et.getMinutes();
  const mins = h * 60 + m;
  const dot = document.querySelector('.status-dot');
  const text = document.getElementById('statusText');
  if (day === 0 || day === 6) {
    dot.className = 'status-dot closed';
    text.textContent = 'Market closed (weekend)';
  } else if (mins >= 390 && mins < 960) {
    dot.className = 'status-dot open';
    text.textContent = 'Market open';
  } else if (mins >= 240 && mins < 390) {
    dot.className = 'status-dot';
    text.textContent = 'Pre-market';
  } else if (mins >= 960 && mins < 1200) {
    dot.className = 'status-dot';
    text.textContent = 'After-hours';
  } else {
    dot.className = 'status-dot closed';
    text.textContent = 'Market closed';
  }
}

async function fetchPolygonData(ticker) {
  const [snapRes, prevRes, newsRes] = await Promise.all([
    fetch(`https://api.polygon.io/v3/snapshot/options/${ticker}?limit=250&apiKey=${POLYGON_KEY}`),
    fetch(`https://api.polygon.io/v2/aggs/ticker/${ticker}/prev?adjusted=true&apiKey=${POLYGON_KEY}`),
    fetch(`https://api.polygon.io/v2/reference/news?ticker=${ticker}&limit=5&apiKey=${POLYGON_KEY}`)
  ]);
  const [snap, prev, news] = await Promise.all([snapRes.json(), prevRes.json(), newsRes.json()]);

  if (!snap.results || snap.results.length === 0) {
    throw new Error(snap.error || `No options data for ${ticker}. It may not be optionable, or markets may be closed.`);
  }

  let callOI = 0, putOI = 0, callVol = 0, putVol = 0;
  let callIVSum = 0, callIVCount = 0, putIVSum = 0, putIVCount = 0;
  let unusualCount = 0;

  for (const r of snap.results) {
    const d = r.details || {};
    const oi = r.open_interest || 0;
    const vol = r.day?.volume || 0;
    const iv = r.implied_volatility || 0;
    if (vol > oi * 2 && vol > 500) unusualCount++;
    if (d.contract_type === 'call') {
      callOI += oi; callVol += vol;
      if (iv > 0) { callIVSum += iv; callIVCount++; }
    } else if (d.contract_type === 'put') {
      putOI += oi; putVol += vol;
      if (iv > 0) { putIVSum += iv; putIVCount++; }
    }
  }

  const pc = callVol > 0 ? +(putVol / callVol).toFixed(2) : null;
  const avgCallIV = callIVCount > 0 ? callIVSum / callIVCount : 0;
  const avgPutIV = putIVCount > 0 ? putIVSum / putIVCount : 0;
  const ivSkew = +((avgPutIV - avgCallIV) * 100).toFixed(1);

  let price = null, open = null, high = null, low = null, volume = null, change = null, changeAmt = null;
  if (prev.resultsCount > 0) {
    const p = prev.results[0];
    price = p.c; open = p.o; high = p.h; low = p.l; volume = p.v;
    change = +(((p.c - p.o) / p.o) * 100).toFixed(2);
    changeAmt = +(p.c - p.o).toFixed(2);
  }

  const vwap = (price && high && low) ? +((high + low + price) / 3).toFixed(2) : null;
  const headlines = (news.results || []).slice(0, 3).map(n => n.title).join(' | ') || 'No recent news';

  return { pc, callOI, putOI, callVol, putVol, ivSkew, price, open, high, low, volume, change, changeAmt, vwap, unusualCount, contracts: snap.results.length, headlines };
}

async function fetchAIAnalysis(ticker, d) {
  const prompt = `You are an elite short-term momentum trader and options flow analyst. Analyze this live data for ${ticker} and return a JSON object ONLY — no markdown, no preamble, no explanation outside the JSON.

Live data:
- Price: $${d.price?.toFixed(2) ?? 'N/A'} | Open: $${d.open?.toFixed(2) ?? 'N/A'} | High: $${d.high?.toFixed(2) ?? 'N/A'} | Low: $${d.low?.toFixed(2) ?? 'N/A'}
- Change: ${d.change !== null ? (d.change >= 0 ? '+' : '') + d.change + '%' : 'N/A'} ($${d.changeAmt ?? 'N/A'})
- Volume: ${fmt(d.volume)} | VWAP est: $${d.vwap ?? 'N/A'}
- Put/Call vol ratio: ${d.pc ?? 'N/A'} | IV Skew: ${d.ivSkew >= 0 ? '+' : ''}${d.ivSkew}%
- Call OI: ${fmt(d.callOI)} | Put OI: ${fmt(d.putOI)}
- Call vol: ${fmt(d.callVol)} | Put vol: ${fmt(d.putVol)}
- Unusual flow contracts: ${d.unusualCount} of ${d.contracts}
- Recent headlines: ${d.headlines}

Return ONLY this JSON:
{
  "trend": "Bullish" or "Bearish" or "Neutral",
  "confidence": integer 0-100,
  "riskLevel": "Low" or "Medium" or "High" or "Extreme",
  "expectedMove": string like "+2-4%" or "-1.5-3%",
  "momentumStrength": "Weak" or "Moderate" or "Strong" or "Very Strong",
  "entryZone": string like "$X.XX - $X.XX",
  "exitZone": string like "$X.XX - $X.XX",
  "stopLoss": string like "$X.XX",
  "rsi": integer estimate 0-100,
  "macdSignal": "Bullish cross" or "Bearish cross" or "Flat" or "Diverging",
  "vwapPosition": "Above VWAP" or "Below VWAP" or "At VWAP",
  "unusualFlow": "Yes" or "No",
  "reasoning": "2-3 sentences, trader-focused, specific to this data",
  "avoid": true or false,
  "avoidReason": "1 sentence — why to avoid or why it is a solid setup"
}`;

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      messages: [{ role: 'user', content: prompt }]
    })
  });

  const data = await resp.json();
  const raw = data.content?.map(b => b.text || '').join('') || '';
  const clean = raw.replace(/```json|```/g, '').trim();
  return JSON.parse(clean);
}

function renderCard(ticker, d, r) {
  const isBull = r.trend === 'Bullish';
  const isBear = r.trend === 'Bearish';
  const trendClass = isBull ? 'bull' : isBear ? 'bear' : 'neutral';
  const trendArrow = isBull ? '↑' : isBear ? '↓' : '→';
  const priceColor = d.change >= 0 ? 'var(--green)' : 'var(--red)';
  const priceSign = d.change >= 0 ? '+' : '';
  const confColor = r.confidence >= 70 ? 'var(--green)' : r.confidence >= 50 ? 'var(--amber)' : 'var(--red)';

  const momLevels = { 'Weak': 1, 'Moderate': 2, 'Strong': 3, 'Very Strong': 4 };
  const momFilled = momLevels[r.momentumStrength] || 1;
  const momClass = isBull ? 'active-bull' : isBear ? 'active-bear' : 'active-neutral';
  const momDots = Array.from({ length: 4 }, (_, i) =>
    `<span class="mom-dot ${i < momFilled ? momClass : ''}"></span>`).join('');

  const rsiClass = r.rsi > 70 ? 'red' : r.rsi < 30 ? 'green' : 'amber';
  const rsiLabel = r.rsi > 70 ? 'Overbought' : r.rsi < 30 ? 'Oversold' : 'Neutral';
  const macdClass = r.macdSignal.includes('Bull') ? 'green' : r.macdSignal.includes('Bear') ? 'red' : 'amber';
  const vwapClass = r.vwapPosition.includes('Above') ? 'green' : r.vwapPosition.includes('Below') ? 'red' : 'amber';
  const pcClass = d.pc && d.pc < 0.8 ? 'green' : d.pc && d.pc > 1.2 ? 'red' : 'amber';
  const ivClass = d.ivSkew < -2 ? 'green' : d.ivSkew > 2 ? 'red' : 'amber';
  const riskClass = r.riskLevel === 'Low' ? 'green' : r.riskLevel === 'Medium' ? 'amber' : 'red';

  return `
    <div class="trade-card">
      <div class="card-top">
        <div class="card-ticker-block">
          <span class="card-ticker">${ticker}</span>
          <span class="card-price" style="color:${priceColor}">
            ${d.price ? '$' + d.price.toFixed(2) : '—'}
            <span class="card-change">${d.change !== null ? priceSign + d.change + '%' : ''}</span>
          </span>
        </div>
        <span class="trend-badge ${trendClass}">${trendArrow} ${r.trend}</span>
      </div>

      <div class="conf-section">
        <span class="conf-label">Confidence</span>
        <div class="conf-bar-wrap">
          <div class="conf-bar-fill" style="width:${r.confidence}%;background:${confColor}"></div>
        </div>
        <span class="conf-pct" style="color:${confColor}">${r.confidence}%</span>
      </div>

      <div class="metrics-grid">
        <div class="metric-cell">
          <div class="metric-label">Risk level</div>
          <div class="metric-val ${riskClass}">${r.riskLevel}</div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">Expected move</div>
          <div class="metric-val ${isBull ? 'green' : isBear ? 'red' : 'amber'}">${r.expectedMove}</div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">Momentum</div>
          <div class="metric-val dim">${r.momentumStrength}<span class="mom-dots">${momDots}</span></div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">RSI (est)</div>
          <div class="metric-val ${rsiClass}">${r.rsi} · ${rsiLabel}</div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">MACD signal</div>
          <div class="metric-val ${macdClass}">${r.macdSignal}</div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">VWAP position</div>
          <div class="metric-val ${vwapClass}">${r.vwapPosition}</div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">Put/call ratio</div>
          <div class="metric-val ${pcClass}">${d.pc ?? 'N/A'}</div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">IV skew</div>
          <div class="metric-val ${ivClass}">${d.ivSkew >= 0 ? '+' : ''}${d.ivSkew}%</div>
        </div>
        <div class="metric-cell">
          <div class="metric-label">Unusual flow</div>
          <div class="metric-val ${r.unusualFlow === 'Yes' ? 'green' : 'dim'}">${r.unusualFlow} ${d.unusualCount > 0 ? '(' + d.unusualCount + ' contracts)' : ''}</div>
        </div>
      </div>

      <div class="zones-row">
        <div class="zone-cell zone-entry">
          <div class="zone-label">⊕ Entry zone</div>
          <div class="zone-val">${r.entryZone}</div>
        </div>
        <div class="zone-cell zone-exit">
          <div class="zone-label">◎ Quick exit target</div>
          <div class="zone-val">${r.exitZone}</div>
        </div>
        <div class="zone-cell zone-stop">
          <div class="zone-label">⊘ Stop loss</div>
          <div class="zone-val">${r.stopLoss}</div>
        </div>
      </div>

      <div class="ai-section">
        <div class="ai-label">AI reasoning</div>
        <div class="ai-text">${r.reasoning}</div>
        <div class="avoid-box ${r.avoid ? 'yes' : 'no'}">
          <strong>${r.avoid ? 'Would avoid:' : 'Viable setup:'}</strong> ${r.avoidReason}
        </div>
      </div>

      <div class="card-footer">
        <span>Live data via Polygon.io · Analysis by Claude · Not financial advice</span>
        <span class="timestamp">${nowStr()}</span>
      </div>
    </div>
  `;
}

function saveToHistory(ticker, d, r) {
  tradeHistory.unshift({
    ticker,
    trend: r.trend,
    confidence: r.confidence,
    price: d.price,
    change: d.change,
    time: nowStr(),
    ts: Date.now()
  });
  if (tradeHistory.length > 20) tradeHistory = tradeHistory.slice(0, 20);
  localStorage.setItem('scalpiq_history', JSON.stringify(tradeHistory));
  renderHistory();
}

function renderHistory() {
  const section = document.getElementById('historySection');
  const list = document.getElementById('historyList');
  if (tradeHistory.length === 0) { section.style.display = 'none'; return; }
  section.style.display = 'block';
  list.innerHTML = tradeHistory.map(h => {
    const tClass = h.trend === 'Bullish' ? 'bull' : h.trend === 'Bearish' ? 'bear' : 'neutral';
    const sign = h.change >= 0 ? '+' : '';
    return `
      <div class="history-item" onclick="quickTicker('${h.ticker}')">
        <span class="hi-ticker">${h.ticker}</span>
        <span class="hi-trend ${tClass}">${h.trend}</span>
        <span class="hi-conf">${h.confidence}% conf</span>
        <span class="hi-price">${h.price ? '$' + h.price.toFixed(2) : '—'} ${h.change !== null ? '(' + sign + h.change + '%)' : ''}</span>
        <span class="hi-time">${h.time}</span>
      </div>
    `;
  }).join('');
}

function clearHistory() {
  tradeHistory = [];
  localStorage.removeItem('scalpiq_history');
  renderHistory();
}

async function runAnalysis() {
  const ticker = document.getElementById('tickerInput').value.trim().toUpperCase();
  if (!ticker) return;

  const btn = document.getElementById('analyzeBtn');
  btn.disabled = true;
  btn.querySelector('.btn-text').textContent = 'Fetching…';

  const outputSection = document.getElementById('outputSection');
  const output = document.getElementById('output');
  outputSection.classList.remove('hidden');

  output.innerHTML = `
    <div class="loading-card">
      <div class="loading-ticker">${ticker}</div>
      <div class="loading-text">Pulling live options data<span class="loading-dots"></span></div>
    </div>
  `;

  try {
    const d = await fetchPolygonData(ticker);

    output.innerHTML = `
      <div class="loading-card">
        <div class="loading-ticker">${ticker}</div>
        <div class="loading-text">Running AI momentum analysis<span class="loading-dots"></span></div>
      </div>
    `;

    const r = await fetchAIAnalysis(ticker, d);
    output.innerHTML = renderCard(ticker, d, r);
    saveToHistory(ticker, d, r);
    outputSection.scrollIntoView({ behavior: 'smooth', block: 'start' });

  } catch (err) {
    output.innerHTML = `<div class="error-card">⚠ ${err.message}</div>`;
  }

  btn.disabled = false;
  btn.querySelector('.btn-text').textContent = 'Analyze';
}

function quickTicker(ticker) {
  document.getElementById('tickerInput').value = ticker;
  runAnalysis();
}

document.getElementById('tickerInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') runAnalysis();
});

updateClock();
updateMarketStatus();
setInterval(updateClock, 1000);
setInterval(updateMarketStatus, 30000);
renderHistory();
