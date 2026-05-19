#!/usr/bin/env node
/**
 * suite-status.cjs — Read v2 Suite values + compute Module C in Node
 *
 * v2 Suite (Patched Rules + Mod A + Mod B) runs on the chart.
 * Module C (regime, news blackout, Bayesian) is computed here from OHLCV
 * fetched via the CLI — works around TV's chart-instance limits.
 *
 * Usage:  node suite-status.cjs [--symbol BTCUSD] [--timeframe 5]
 */

const { execSync } = require('child_process');
const fs = require('fs');

// ─── CLI args ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : def;
};
const SYMBOL    = flag('symbol');
const TIMEFRAME = flag('timeframe');
const BAR_COUNT = parseInt(flag('bars', '200'));
const CLI       = 'node src/cli/index.js';

const sh = c => execSync(c, { encoding: 'utf8' });

// ─── 1. Switch symbol/TF (optional) ─────────────────────────────────────────
if (SYMBOL)    sh(`${CLI} symbol ${SYMBOL}`);
if (TIMEFRAME) sh(`${CLI} timeframe ${TIMEFRAME}`);

// ─── 2. Read v2 Suite values from chart ─────────────────────────────────────
const stateRaw  = sh(`${CLI} state`);
const state     = JSON.parse(stateRaw);
const valuesRaw = sh(`${CLI} values`);
const vals      = JSON.parse(valuesRaw);

const suite = vals.studies.find(s => s.name.includes('Suite') || s.name.includes('Trading'));
const v = suite ? suite.values : {};

// ─── 3. Fetch OHLCV for Module C calculations ───────────────────────────────
const ohlcvRaw = sh(`${CLI} ohlcv --count ${BAR_COUNT}`);
const ohlcv = JSON.parse(ohlcvRaw);
const bars = ohlcv.bars || [];
if (!bars.length) { console.error('[!] No OHLCV bars'); process.exit(1); }

// ─── 4. Compute ADX (Wilder's) ──────────────────────────────────────────────
function computeADX(bars, len = 14) {
  if (bars.length < len * 2) return { adx: NaN, plusDI: NaN, minusDI: NaN };

  const tr = [], plusDM = [], minusDM = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high, l = bars[i].low, ph = bars[i-1].high, pl = bars[i-1].low, pc = bars[i-1].close;
    tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    const upMove = h - ph, dnMove = pl - l;
    plusDM.push(upMove > dnMove && upMove > 0 ? upMove : 0);
    minusDM.push(dnMove > upMove && dnMove > 0 ? dnMove : 0);
  }

  // Wilder smoothing
  const smooth = (arr, period) => {
    const out = []; let s = 0;
    for (let i = 0; i < period; i++) s += arr[i];
    out[period - 1] = s;
    for (let i = period; i < arr.length; i++) {
      out[i] = out[i-1] - out[i-1] / period + arr[i];
    }
    return out;
  };
  const sTR = smooth(tr, len);
  const sPlusDM = smooth(plusDM, len);
  const sMinusDM = smooth(minusDM, len);

  const plusDI = []; const minusDI = []; const dx = [];
  for (let i = len - 1; i < tr.length; i++) {
    plusDI[i] = (sPlusDM[i] / sTR[i]) * 100;
    minusDI[i] = (sMinusDM[i] / sTR[i]) * 100;
    const sum = plusDI[i] + minusDI[i];
    dx[i] = sum > 0 ? (Math.abs(plusDI[i] - minusDI[i]) / sum) * 100 : 0;
  }

  // ADX = smoothed DX
  const adxArr = []; let adxSum = 0;
  for (let i = len - 1; i < len - 1 + len; i++) adxSum += dx[i] || 0;
  adxArr[2 * len - 2] = adxSum / len;
  for (let i = 2 * len - 1; i < dx.length; i++) {
    adxArr[i] = (adxArr[i-1] * (len - 1) + (dx[i] || 0)) / len;
  }

  const last = adxArr.length - 1;
  return { adx: adxArr[last], plusDI: plusDI[last], minusDI: minusDI[last] };
}

// ─── 5. Compute ATR percentile ──────────────────────────────────────────────
function computeATR(bars, len = 14) {
  const trs = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high, l = bars[i].low, pc = bars[i-1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  // Wilder ATR
  const atrs = [];
  let a = trs.slice(0, len).reduce((s, x) => s + x, 0) / len;
  atrs.push(a);
  for (let i = len; i < trs.length; i++) {
    a = (a * (len - 1) + trs[i]) / len;
    atrs.push(a);
  }
  return atrs;
}

function percentile(arr, val) {
  const below = arr.filter(x => x < val).length;
  return below / arr.length;
}

// ─── 6. News blackout check ─────────────────────────────────────────────────
// Hardcoded high-impact events (UTC times; converted to ET on the fly)
const NEWS_EVENTS = [
  { date: '2026-05-20', et: '14:00', name: 'FOMC' },
  { date: '2026-05-22', et: '08:30', name: 'NFP' },
  { date: '2026-05-27', et: '08:30', name: 'CPI' },
  { date: '2026-06-17', et: '14:00', name: 'FOMC' },
];

function checkNewsBlackout(blackoutMin = 15) {
  const now = new Date();
  // ET = UTC - 4 in May (EDT)
  const etHour = (now.getUTCHours() - 4 + 24) % 24;
  const etMin  = now.getUTCMinutes();
  const todayET = `${now.getUTCFullYear()}-${String(now.getUTCMonth()+1).padStart(2,'0')}-${String(now.getUTCDate()).padStart(2,'0')}`;
  const nowMin = etHour * 60 + etMin;
  for (const ev of NEWS_EVENTS) {
    if (ev.date !== todayET) continue;
    const [h, m] = ev.et.split(':').map(Number);
    const evMin = h * 60 + m;
    if (Math.abs(nowMin - evMin) <= blackoutMin) return ev;
  }
  return null;
}

// ─── 7. Bayesian state (persisted to file) ──────────────────────────────────
const STATE_FILE = '.suite-bayesian.json';
let bayesian = { long: [], short: [] };
if (fs.existsSync(STATE_FILE)) {
  try { bayesian = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) {}
}

function hitRate(arr) {
  if (!arr.length) return 0.5;
  const wins = arr.filter(x => x === 1).length;
  return wins / arr.length;
}

// ─── 8. Compute Module C ────────────────────────────────────────────────────
const adxR = computeADX(bars);
const atrs = computeATR(bars);
const lastATR = atrs[atrs.length - 1];
const atrPct = atrs.length > 20 ? percentile(atrs.slice(-100), lastATR) : 0.5;
const regime = adxR.adx >= 20 ? 'TREND' : adxR.adx <= 15 ? 'CHOP' : 'MID';
const volRegime = atrPct < 0.25 ? 'DEAD' : atrPct > 0.90 ? 'PANIC' : 'OK';
const newsEv = checkNewsBlackout();

const longHit  = hitRate(bayesian.long);
const shortHit = hitRate(bayesian.short);

// Final verdict
const blockReasons = [];
if (regime === 'CHOP') blockReasons.push('chop regime (ADX ' + adxR.adx.toFixed(1) + ')');
if (volRegime === 'PANIC') blockReasons.push('panic vol (' + (atrPct * 100).toFixed(0) + '%ile)');
if (newsEv) blockReasons.push('news blackout (' + newsEv.name + ')');
if (bayesian.long.length >= 10 && longHit < 0.45) blockReasons.push('long hit rate ' + (longHit * 100).toFixed(0) + '%');
if (bayesian.short.length >= 10 && shortHit < 0.45) blockReasons.push('short hit rate ' + (shortHit * 100).toFixed(0) + '%');

// ─── 9. Render ──────────────────────────────────────────────────────────────
function fmt(val) { return val === undefined || val === null ? '—' : val; }

console.log('');
console.log('═'.repeat(64));
console.log('  TRADING SUITE — LIVE STATUS (v2 chart + Module C node)');
console.log('═'.repeat(64));

console.log(`\n📋 ${state.symbol} @ ${state.resolution}m | indicator: ${suite?.name || '?'}`);

console.log('\n🧮 Patched Rules');
console.log('─'.repeat(64));
for (const [k, val] of [
  ['RSI', v['RSI']], ['Bull FVG', v['Bull FVG']], ['Bear FVG', v['Bear FVG']],
  ['LONG', v['LONG']], ['SHORT', v['SHORT']],
  ['PDH', v['PDH']], ['PDL', v['PDL']],
]) if (val !== undefined) console.log('  ' + k.padEnd(20) + fmt(val));

console.log('\n💧 Module A — Liquidity (from chart)');
console.log('─'.repeat(64));
for (const [k, val] of [
  ['In Premium', v['InPremium']], ['In Discount', v['InDiscount']],
  ['Swing Hi/Lo', `${fmt(v['SwingHi'])} / ${fmt(v['SwingLo'])}`],
  ['Range Mid', v['RangeMid']],
  ['Inducement Hi/Lo', `${fmt(v['InducementHi'])} / ${fmt(v['InducementLo'])}`],
  ['Res/Sup touches', `${fmt(v['ResTouchCount'])} / ${fmt(v['SupTouchCount'])}`],
]) console.log('  ' + k.padEnd(20) + fmt(val));

console.log('\n🪤 Module B — Traps (from chart)');
console.log('─'.repeat(64));
for (const [k, val] of [
  ['Trap active ↑/↓', `${fmt(v['TrapActiveUp'])} / ${fmt(v['TrapActiveDn'])}`],
  ['Failed break ↑/↓', `${fmt(v['FailedBreakUp'])} / ${fmt(v['FailedBreakDn'])}`],
  ['Vacuum ↑/↓', `${fmt(v['VacuumUp'])} / ${fmt(v['VacuumDn'])}`],
  ['Sweep fail ↑/↓', `${fmt(v['SweepFailUp'])} / ${fmt(v['SweepFailDn'])}`],
  ['EOD pin window', v['EodPinWindow']],
  ['Volume Z', v['VolumeZ']],
  ['Buy/Sell stop zones', `${fmt(v['BuyStopZone'])} / ${fmt(v['SellStopZone'])}`],
]) console.log('  ' + k.padEnd(20) + fmt(val));

console.log('\n🧠 Module C — Smart Filter (computed in Node)');
console.log('─'.repeat(64));
console.log('  ADX                 ' + adxR.adx.toFixed(2) + ` (${regime})`);
console.log('  +DI / −DI           ' + adxR.plusDI.toFixed(2) + ' / ' + adxR.minusDI.toFixed(2));
console.log('  ATR percentile      ' + (atrPct * 100).toFixed(1) + `% (${volRegime})`);
console.log('  News blackout       ' + (newsEv ? `🚫 ${newsEv.name} @ ${newsEv.et} ET` : 'OK'));
console.log('  Long hit rate       ' + (longHit * 100).toFixed(1) + '% (' + bayesian.long.length + ' trades)');
console.log('  Short hit rate      ' + (shortHit * 100).toFixed(1) + '% (' + bayesian.short.length + ' trades)');

console.log('\n' + '═'.repeat(64));
console.log('  🎯 VERDICT');
console.log('═'.repeat(64));
if (blockReasons.length === 0) {
  console.log('  ✅ ALL FILTERS GREEN — strategy signals are OK to act on');
} else {
  console.log('  🚫 BLOCKED by:');
  for (const r of blockReasons) console.log('     • ' + r);
}

const longRaw  = parseFloat(v['LONG'])  || 0;
const shortRaw = parseFloat(v['SHORT']) || 0;
const longFilt = parseFloat(v['LONG_filtered'])  || 0;
const shortFilt = parseFloat(v['SHORT_filtered']) || 0;
const longFinal  = longFilt  > 0 && blockReasons.length === 0;
const shortFinal = shortFilt > 0 && blockReasons.length === 0;

console.log('');
console.log('  Raw LONG / SHORT:       ' + longRaw + ' / ' + shortRaw);
console.log('  Trap-filtered:          ' + longFilt + ' / ' + shortFilt);
console.log('  Module C FINAL:         ' + (longFinal ? '🟢 LONG FIRE' : '—') + ' / ' + (shortFinal ? '🔴 SHORT FIRE' : '—'));
console.log('');

// ─── 10. Bayesian recording (optional) ──────────────────────────────────────
// To record a trade outcome: pass --record long|short [--win|--loss]
const recIdx = args.indexOf('--record');
if (recIdx >= 0) {
  const side = args[recIdx + 1]; // long or short
  const outcome = args.includes('--win') ? 1 : args.includes('--loss') ? 0 : null;
  if ((side === 'long' || side === 'short') && outcome !== null) {
    bayesian[side].push(outcome);
    if (bayesian[side].length > 50) bayesian[side] = bayesian[side].slice(-50);
    fs.writeFileSync(STATE_FILE, JSON.stringify(bayesian, null, 2));
    console.log(`📝 Recorded ${side} ${outcome === 1 ? 'WIN' : 'LOSS'}. New hit rate: ${(hitRate(bayesian[side]) * 100).toFixed(1)}%`);
  } else {
    console.error('Usage: --record long|short --win|--loss');
  }
}
