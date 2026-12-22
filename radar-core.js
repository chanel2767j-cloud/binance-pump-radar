/* 바이낸스 선물 급등 레이더 — 지표 계산·점수 코어 (DOM 의존 없음, 브라우저/quickjs 공용) */
(function (root) {
  'use strict';
  var RC = {};

  /* ─────────────────────────────────────────────────────────────
     v7: 거래소 바로가기 · 레퍼럴 코드 설정 (여기 한 곳만 고치면 됩니다)
     나중에 레퍼럴 코드/링크만 여기 넣으면 모든 코인 거래 버튼에 자동 적용됩니다.
     - code를 ''로 비워 두면 레퍼럴 파라미터 없이 깔끔한 기본 링크만 엽니다.
     - binance: code '12345678' → https://www.binance.com/en/futures/BTCUSDT?ref=12345678
     - bybit:   code 'ABCDE'    → https://www.bybit.com/trade/usdt/BTCUSDT?affiliate_id=ABCDE
       (바이비트 제휴 형식이 ref라면 param을 'ref'로 바꾸면 됩니다) ─────────────────────── */
  const REFERRAL_CONFIG = {
    binance: { code: '', param: 'ref' },           // 예: code: '12345678' -> ?ref=12345678
    bybit:   { code: '', param: 'affiliate_id' }   // 예: code: 'ABCDE' -> ?affiliate_id=ABCDE (또는 ref)
  };
  RC.REFERRAL_CONFIG = REFERRAL_CONFIG;

  /* 거래소('binance'|'bybit') + 심볼 → USDT 무기한 선물 직접 거래 페이지 URL.
     심볼은 1000PEPEUSDT 같은 1000배 계약, 币安人生USDT 같은 중국어 티커도
     encodeURIComponent로 그대로 안전하게 인코딩한다. code가 비어 있으면 쿼리 없음. */
  RC.tradeUrl = function (exchange, symbol) {
    var ex = String(exchange || '').toLowerCase() === 'bybit' ? 'bybit' : 'binance';
    var sym = encodeURIComponent(String(symbol == null ? '' : symbol).trim());
    var cfg = REFERRAL_CONFIG[ex] || {};
    var url = (ex === 'bybit')
      ? ('https://www.bybit.com/trade/usdt/' + sym)
      : ('https://www.binance.com/en/futures/' + sym);
    var code = cfg.code == null ? '' : String(cfg.code).trim();
    if (code) {
      var param = String(cfg.param || (ex === 'bybit' ? 'affiliate_id' : 'ref')).trim();
      url += (url.indexOf('?') === -1 ? '?' : '&') + encodeURIComponent(param) + '=' + encodeURIComponent(code);
    }
    return url;
  };

  function clamp(x, a, b) {
    a = (a === undefined) ? 0 : a; b = (b === undefined) ? 1 : b;
    return x < a ? a : (x > b ? b : x);
  }
  function ramp(x, a, b) { return a === b ? 0 : clamp((x - a) / (b - a)); }
  function fin(v) { var n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : null; }
  function mean(arr) { if (!arr.length) return 0; var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s / arr.length; }
  function sum(arr) { var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s; }

  RC.clamp = clamp; RC.ramp = ramp; RC.mean = mean;

  /* 같은 심볼의 후보가 여러 개면(예: 이름이 같은 토큰) 바이낸스 가격과 가장 가까운 쪽을 고른다 */
  RC.pickByPrice = function (cands, price, getPrice, getRank) {
    if (!cands || !cands.length) return null;
    if (cands.length === 1) return cands[0];
    var best = null, bs = 1e18;
    for (var i = 0; i < cands.length; i++) {
      var p = getPrice ? +getPrice(cands[i]) : 0;
      var s = (p > 0 && price > 0) ? Math.abs(Math.log(p / price)) : 5;
      s += ((getRank ? +getRank(cands[i]) : 0) || 99999) * 1e-9;
      if (s < bs) { bs = s; best = cands[i]; }
    }
    return best;
  };

  /* ── 캔들 파싱: [openTime, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBase, takerBuyQuote, ignore] */
  RC.parseK = function (raw) {
    var out = [];
    if (!Array.isArray(raw)) return out;
    for (var i = 0; i < raw.length; i++) {
      var k = raw[i];
      if (!Array.isArray(k) || k.length < 11) continue;
      out.push({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], qv: +k[7], n: +k[8], tbq: +k[10] });
    }
    return out;
  };

  RC.emaArr = function (vals, n) {
    if (!vals.length) return [];
    var k = 2 / (n + 1), out = [vals[0]];
    for (var i = 1; i < vals.length; i++) out.push(vals[i] * k + out[i - 1] * (1 - k));
    return out;
  };

  RC.rsi = function (closes, n) {
    n = n || 14;
    if (!closes || closes.length <= n) return 50;
    var i, d, gains = 0, losses = 0;
    for (i = 1; i <= n; i++) { d = closes[i] - closes[i - 1]; if (d > 0) gains += d; else losses -= d; }
    var ag = gains / n, al = losses / n;
    for (i = n + 1; i < closes.length; i++) {
      d = closes[i] - closes[i - 1];
      ag = (ag * (n - 1) + (d > 0 ? d : 0)) / n;
      al = (al * (n - 1) + (d < 0 ? -d : 0)) / n;
    }
    if (al === 0) return ag === 0 ? 50 : 100;
    return 100 - 100 / (1 + ag / al);
  };

  /* 볼린저 밴드 폭(%) 배열: (4*표준편차/평균) */
  function bbwSeries(closes, n) {
    n = n || 20;
    var out = [];
    if (closes.length <= n) return out;
    for (var i = n; i <= closes.length; i++) {
      var w = closes.slice(i - n, i), m = mean(w), v = 0;
      for (var j = 0; j < n; j++) { var d = w[j] - m; v += d * d; }
      var sd = Math.sqrt(v / n);
      out.push(m ? 4 * sd / m : 0);
    }
    return out;
  }

  /* ATR% (최근 n개 캔들 기준) */
  function atrPct(H, n) {
    n = n || 14;
    if (H.length <= n) return 0.02;
    var trs = [];
    for (var i = 1; i < H.length; i++) {
      var pc = H[i - 1].c;
      trs.push(Math.max(H[i].h - H[i].l, Math.abs(H[i].h - pc), Math.abs(H[i].l - pc)));
    }
    var a = sum(trs.slice(0, n)) / n;
    for (var j = n; j < trs.length; j++) a = (a * (n - 1) + trs[j]) / n;
    return a;
  }

  function pctRank(series, v) {
    if (!series.length) return 0.5;
    var c = 0;
    for (var i = 0; i < series.length; i++) if (series[i] < v) c++;
    return c / series.length;
  }

  /* ── 시세·캔들에서 지표 계산 */
  RC.computeMetrics = function (rawH, rawD, ticker, prem, oiHist) {
    var H = RC.parseK(rawH), D = RC.parseK(rawD);
    var m = { barsH: H.length, barsD: D.length };
    if (H.length < 10) return m;

    var closes = [], highs = [], lows = [], qvs = [], tbqs = [], trs = [];
    for (var i = 0; i < H.length; i++) {
      closes.push(H[i].c); highs.push(H[i].h); lows.push(H[i].l);
      qvs.push(H[i].qv); tbqs.push(H[i].tbq); trs.push(H[i].n);
    }
    var n = H.length, last = n - 1;
    var tPrice = ticker ? fin(ticker.lastPrice) : null;
    var price = (tPrice && tPrice > 0) ? tPrice : closes[last];
    m.price = price;

    /* 24h 변동·거래대금·거래건수 */
    var qv24 = ticker ? fin(ticker.quoteVolume) : null;
    if (qv24 === null) qv24 = sum(qvs.slice(-24));
    m.qv24 = qv24;
    m.chg24 = ticker ? (fin(ticker.priceChangePercent) || 0) / 100 : (closes.length > 25 ? price / closes[n - 25] - 1 : price / closes[0] - 1);
    m.high24 = ticker ? fin(ticker.highPrice) : Math.max.apply(null, highs.slice(-24));
    m.low24 = ticker ? fin(ticker.lowPrice) : Math.min.apply(null, lows.slice(-24));

    /* 기간 수익률 */
    m.r1 = price / closes[last - 1] - 1;
    m.r6 = price / closes[Math.max(0, n - 7)] - 1;
    m.r24 = price / closes[Math.max(0, n - 25)] - 1;
    m.r3d = price / closes[Math.max(0, n - 73)] - 1;
    m.r7d = price / closes[Math.max(0, n - 169)] - 1;

    /* v6: 카드 표시용 실제 3일(72시간 전 종가 대비)·7일(168시간 전 종가 대비) 등락률.
       상장 이력이 72시간/168시간에 못 미치면 null 로 두어 화면에서 '—' 로 정직하게 표시한다(지어내지 않음).
       1시간 캔들 마지막 봉은 진행 중인 현재 시간봉이므로 n-73(72시간 전 개장 봉의 종가)·n-169(168시간 전 개장 봉의 종가)가 기준점. */
    m.ref3d = (n >= 73) ? closes[n - 73] : null;
    m.ref7d = (n >= 169) ? closes[n - 169] : null;
    m.chg3d = (m.ref3d > 0) ? (price / m.ref3d - 1) : null;
    m.chg7d = (m.ref7d > 0) ? (price / m.ref7d - 1) : null;

    /* RSI */
    m.rsi1h = RC.rsi(closes.slice(-80), 14);
    var dCloses = D.map(function (x) { return x.c; });
    m.rsi1d = dCloses.length > 20 ? RC.rsi(dCloses, 14) : 50;

    /* 이동평균·정배열·골든크로스 */
    var e7 = RC.emaArr(closes, 7), e25 = RC.emaArr(closes, 25), e99 = n >= 60 ? RC.emaArr(closes, 99) : null;
    m.ema7 = e7[last]; m.ema25 = e25[last]; m.ema99 = e99 ? e99[last] : null;
    m.align = !!(e7[last] > e25[last] && (!e99 || e25[last] > e99[last]));
    m.aboveE25 = price > e25[last];
    m.aboveE25v = e25[last] ? price / e25[last] - 1 : 0;
    m.gc = false;
    for (var gi = Math.max(1, n - 24); gi < n; gi++) {
      if (e7[gi - 1] <= e25[gi - 1] && e7[gi] > e25[gi]) { m.gc = true; break; }
    }

    /* 변동성 수축·확장 */
    var bws = bbwSeries(closes.slice(-140), 20);
    m.bbw = bws.length ? bws[bws.length - 1] : 0.05;
    m.bbwRank = bws.length > 5 ? pctRank(bws.slice(0, -1), m.bbw) : 0.5;
    m.atr1 = atrPct(H.slice(-48), 14) / price;
    var hi24 = Math.max.apply(null, highs.slice(-24)), lo24 = Math.min.apply(null, lows.slice(-24));
    m.pos24 = hi24 > lo24 ? (price - lo24) / (hi24 - lo24) : 0.5;
    var rng24 = (hi24 - lo24) / price;
    var prevH = highs.slice(Math.max(0, n - 96), Math.max(1, n - 24));
    var prevL = lows.slice(Math.max(0, n - 96), Math.max(1, n - 24));
    var rngPrev = (Math.max.apply(null, prevH) - Math.min.apply(null, prevL)) / price;
    m.comp = rngPrev ? rng24 / rngPrev : 1;
    var hr = [];
    for (var hi = 0; hi < n; hi++) hr.push((highs[hi] - lows[hi]) / closes[hi]);
    var expNow = mean(hr.slice(-2)), expPrev = mean(hr.slice(-26, -2));
    m.exp = expPrev ? expNow / expPrev : 1;

    /* 돌파 */
    var prior48 = Math.max.apply(null, highs.slice(Math.max(0, n - 54), Math.max(1, n - 6)));
    m.brk48 = prior48 ? price / prior48 - 1 : 0;
    var prior7 = Math.max.apply(null, highs.slice(0, Math.max(1, n - 6)));
    m.brk7 = prior7 ? price / prior7 - 1 : 0;

    /* 거래량 급증·체결 압력 */
    var mall = mean(qvs);
    m.volSurge6 = mall ? mean(qvs.slice(-6)) / mall : 1;
    var prevQ = qvs.slice(0, Math.max(1, n - 24));
    m.volSurge24 = prevQ.length && mean(prevQ) ? mean(qvs.slice(-24)) / mean(prevQ) : 1;
    m.volLast2 = mall ? mean(qvs.slice(-2)) / mall : 1;
    var q24 = sum(qvs.slice(-24));
    m.tbRatio = q24 ? sum(tbqs.slice(-24)) / q24 : 0.5;
    var tr24 = sum(trs.slice(-24));
    m.trades24 = tr24;
    var trPrev = trs.slice(0, Math.max(1, n - 24));
    m.tradesSurge = (trPrev.length && mean(trPrev) > 0) ? mean(trs.slice(-24)) / mean(trPrev) : 1;

    /* 파생: 펀딩비·마크 프리미엄 */
    m.funding = prem ? (fin(prem.lastFundingRate) || 0) : 0;
    var mk = prem ? fin(prem.markPrice) : null, ix = prem ? fin(prem.indexPrice) : null;
    m.markPremium = (mk && ix) ? mk / ix - 1 : 0;

    /* 미결제약정(OI) 24h/6h 변화 */
    m.oiChg24 = null; m.oiChg6 = null; m.oiVal = null; m.cmcSupply = null;
    if (Array.isArray(oiHist) && oiHist.length > 1) {
      var o0 = fin(oiHist[0].sumOpenInterestValue), oL = fin(oiHist[oiHist.length - 1].sumOpenInterestValue);
      if (o0 && oL) {
        m.oiVal = oL; m.oiChg24 = oL / o0 - 1;
        if (oiHist.length > 7) {
          var o7 = fin(oiHist[oiHist.length - 7].sumOpenInterestValue);
          if (o7) m.oiChg6 = oL / o7 - 1;
        }
      }
      var cs = fin(oiHist[oiHist.length - 1].CMCCirculatingSupply);
      if (cs) m.cmcSupply = cs;
    }

    /* 일봉 추세 */
    m.dRet7 = null; m.dRet30 = null; m.dAlign = false; m.dHi30 = null;
    if (D.length > 5) {
      m.dRet7 = D.length > 8 ? D[D.length - 1].c / D[D.length - 8].c - 1 : D[D.length - 1].c / D[0].c - 1;
      var d30 = D.slice(-30);
      m.dRet30 = D[D.length - 1].c / d30[0].c - 1;
      var de20 = RC.emaArr(dCloses, 20), de50 = dCloses.length >= 50 ? RC.emaArr(dCloses, 50) : null;
      m.dAlign = !!(dCloses[dCloses.length - 1] > de20[de20.length - 1] && (!de50 || de20[de20.length - 1] > de50[de50.length - 1]));
      m.dHi30 = D[D.length - 1].c / Math.max.apply(null, d30.map(function (x) { return x.h; })) - 1;
    }
    return m;
  };

  /* ── 하위 컴포넌트 점수 (0~1) ─────────────────────────── */
  function rsiZone(r) {
    if (r >= 50 && r <= 68) return 1.0;
    if (r >= 40 && r < 50) return 0.55;
    if (r >= 30 && r < 40) return 0.45;
    if (r < 30) return 0.35;
    if (r > 68 && r <= 76) return 0.55;
    return 0.25;
  }

  /* 차트·추세 (기간별 가중) */
  RC.momentum = function (m, h) {
    var r24 = ramp(m.r24, -0.12, 0.15);
    if (m.r24 > 0.5) r24 *= Math.max(0.6, 1 - (m.r24 - 0.5) * 0.4);
    var r3 = ramp(m.r3d, -0.20, 0.30);
    var r7 = ramp(m.r7d, -0.25, 0.40);
    var al = m.align ? 1 : 0.15;
    var ab = m.aboveE25 ? 0.5 : 0;
    var tr = ramp(m.aboveE25v, -0.03, 0.03);
    var gc = m.gc ? 0.9 : 0.2;
    var rz1 = rsiZone(m.rsi1h), rz2 = rsiZone(m.rsi1d);
    var d7 = ramp(m.dRet7 == null ? 0 : m.dRet7, -0.15, 0.25);
    var d30 = ramp(m.dRet30 == null ? 0 : m.dRet30, -0.25, 0.40);
    var da = m.dAlign ? 1 : 0.2;
    if (h === '3d') return 0.18 * r24 + 0.20 * r3 + 0.09 * r7 + 0.15 * al + 0.06 * ab + 0.08 * tr + 0.05 * gc + 0.11 * rz2 + 0.08 * da;
    if (h === '7d') return 0.07 * r24 + 0.13 * r3 + 0.20 * r7 + 0.15 * al + 0.04 * ab + 0.06 * tr + 0.03 * gc + 0.10 * rz2 + 0.10 * da + 0.12 * d30;
    return 0.26 * r24 + 0.13 * r3 + 0.07 * r7 + 0.16 * al + 0.08 * ab + 0.10 * tr + 0.07 * gc + 0.13 * rz1;
  };

  /* 거래량 급증·매수 우위·회전율 */
  RC.volumeScore = function (m) {
    var s6 = ramp(m.volSurge6, 0.7, 3.0);
    var s24 = ramp(m.volSurge24, 0.7, 4.0);
    var s2 = ramp(m.volLast2, 0.7, 3.0);
    var tb = ramp(m.tbRatio, 0.46, 0.58);
    var to = ramp(m.turnover == null ? 0 : m.turnover, 0.02, 0.5);
    return 0.30 * s6 + 0.25 * s24 + 0.15 * s2 + 0.15 * tb + 0.15 * to;
  };

  /* 변동성 수축 후 확장·돌파 */
  RC.volatilityScore = function (m) {
    var sq = 1 - (m.bbwRank == null ? 0.5 : m.bbwRank);
    var comp = 1 - ramp(m.comp == null ? 1 : m.comp, 0.35, 1.2);
    var ex = ramp(m.exp == null ? 1 : m.exp, 0.8, 2.5);
    var brk = ramp(m.brk48 == null ? -1 : m.brk48, -0.02, 0.03);
    var atr = ramp(m.atr1 == null ? 0.01 : m.atr1, 0.008, 0.035);
    return 0.30 * sq + 0.20 * comp + 0.20 * ex + 0.15 * brk + 0.15 * atr;
  };

  /* 롱/숏 압력 대용: 펀딩비·OI 변화·마크 프리미엄 */
  RC.derivScore = function (m) {
    var f = m.funding || 0;
    var fS = clamp(0.55 - f / 0.0005 * 0.45, 0.15, 1.0);
    var oi = m.oiChg24, oiS = (oi == null) ? 0.5 : clamp(0.30 + ramp(oi, -0.15, 0.30) * 0.70, 0, 1);
    var oi6 = m.oiChg6, oi6S = (oi6 == null) ? 0.5 : clamp(0.30 + ramp(oi6, -0.08, 0.20) * 0.70, 0, 1);
    var premS = clamp(0.55 - (m.markPremium || 0) / 0.005 * 0.35, 0.2, 0.9);
    return 0.35 * fS + 0.35 * oiS + 0.15 * oi6S + 0.15 * premS;
  };

  /* 시총·유통 구조 */
  RC.marketScore = function (m, thrUsd) {
    var mcap = m.mcapUsd || 0;
    var size = 0.5;
    if (mcap > 0 && thrUsd > 2e6) {
      var lr = mcap > 2e6 ? Math.log(mcap / 2e6) / Math.log(thrUsd / 2e6) : 0;
      size = clamp(1 - lr, 0, 1);
    }
    var fr = (m.fdvUsd && mcap) ? m.fdvUsd / mcap : 1;
    var fl = clamp(0.4 + (fr - 1) * 0.4, 0.4, 0.85);
    if (fr > 5) fl = 0.45;
    var to = ramp(m.turnover == null ? 0 : m.turnover, 0.02, 0.5);
    return 0.45 * size + 0.30 * fl + 0.25 * to;
  };

  /* 관심도·활동 (거래건수 급증 + 거래대금 변화 + CoinGecko 감정투표) */
  RC.attentionScore = function (m) {
    var tsS = ramp(m.tradesSurge == null ? 1 : m.tradesSurge, 0.7, 6.0);
    var vcS = ramp(m.volChg24 == null ? 0 : m.volChg24, 0, 300);
    var toS = ramp(m.turnover == null ? 0 : m.turnover, 0.02, 0.5);
    var sentS = (m.sent == null) ? 0.5 : ramp(m.sent, 30, 95);
    return 0.35 * tsS + 0.30 * vcS + 0.15 * toS + 0.20 * sentS;
  };

  /* 개발자 활동 (GitHub 최근 푸시·스타 + 오픈소스 여부·개발 상태) */
  RC.ghScoreFrom = function (pushedAt, stars, now) {
    now = now || Date.now();
    var days = (now - pushedAt) / 86400000;
    var s = days < 30 ? 1 : days < 90 ? 0.75 : days < 180 ? 0.5 : days < 365 ? 0.25 : 0.1;
    s += Math.min(0.2, Math.log10(1 + (stars || 0)) / 10);
    return clamp(s, 0, 1);
  };

  RC.devScore = function (m) {
    var ghS;
    if (m.ghFetched) ghS = m.ghScore;
    else if (m.hasGh) ghS = 0.45;
    else ghS = 0.35;
    var openS = m.openSource === true ? 1.0 : (m.openSource === false ? 0.4 : 0.45);
    var st = m.devStatus;
    var stS = (st === 'Working product' || st === 'Active') ? 1.0 : (st ? 0.55 : 0.45);
    return 0.55 * ghS + 0.20 * openS + 0.25 * stS;
  };

  /* ── 확률 추정(지표 가중 점수 → sigmoid, 참고용) ───────── */
  function sig(z) { return 1 / (1 + Math.exp(-z)); }
  RC.probMode1 = function (s) { return 0.5 + 26 * sig((s - 67) / 8.5); };              /* 24h +30% 확률 추정 */
  RC.probMode2 = function (s, h) {
    if (h === '3d') return 1.2 + 32 * sig((s - 60) / 8.5);
    if (h === '7d') return 3.0 + 46 * sig((s - 55) / 9.0);
    return 0.6 + 24 * sig((s - 63) / 8.0);
  };

  RC.W_MODE2 = {
    '24h': { momentum: 0.22, volume: 0.20, volatility: 0.15, deriv: 0.13, market: 0.10, attention: 0.10, dev: 0.10 },
    '3d':  { momentum: 0.20, volume: 0.17, volatility: 0.14, deriv: 0.13, market: 0.11, attention: 0.12, dev: 0.13 },
    '7d':  { momentum: 0.17, volume: 0.15, volatility: 0.13, deriv: 0.11, market: 0.12, attention: 0.14, dev: 0.18 }
  };
  RC.W_MODE1 = { momentum: 0.30, volume: 0.30, volatility: 0.22, deriv: 0.18 };

  /* 모드 1: 차트·거래량·변동성·파생만 사용 (24h) */
  RC.scoreMode1 = function (m) {
    var parts = {
      momentum: RC.momentum(m, '24h'),
      volume: RC.volumeScore(m),
      volatility: RC.volatilityScore(m),
      deriv: RC.derivScore(m)
    };
    var W = RC.W_MODE1;
    var score = 100 * (W.momentum * parts.momentum + W.volume * parts.volume + W.volatility * parts.volatility + W.deriv * parts.deriv);
    return { score: score, prob: RC.probMode1(score), parts: parts };
  };

  /* 모드 2: 종합 (기간별 가중) */
  RC.scoreMode2 = function (m, h, thrUsd) {
    var parts = {
      momentum: RC.momentum(m, h),
      volume: RC.volumeScore(m),
      volatility: RC.volatilityScore(m),
      deriv: RC.derivScore(m),
      market: RC.marketScore(m, thrUsd),
      attention: RC.attentionScore(m),
      dev: RC.devScore(m)
    };
    var W = RC.W_MODE2[h] || RC.W_MODE2['24h'];
    var score = 100 * (W.momentum * parts.momentum + W.volume * parts.volume + W.volatility * parts.volatility +
      W.deriv * parts.deriv + W.market * parts.market + W.attention * parts.attention + W.dev * parts.dev);
    return { score: score, prob: RC.probMode2(score, h), parts: parts };
  };

  /* 점수 분해 라벨 (모드 1은 4항목, 모드 2는 7항목) */
  RC.PART_LABELS = {
    momentum: '차트·추세', volume: '거래량 급증', volatility: '변동성·돌파', deriv: '펀딩·미결제약정',
    market: '시총·유통', attention: '관심도·활동', dev: '개발·기본'
  };
  RC.PART_KEYS1 = ['momentum', 'volume', 'volatility', 'deriv'];
  RC.PART_KEYS2 = ['momentum', 'volume', 'volatility', 'deriv', 'market', 'attention', 'dev'];

  /* 핵심 근거 문구(실제 지표에서만 생성) */
  RC.reasons = function (m, mode, horizon) {
    var out = [];
    function add(cond, txt) { if (cond && out.length < 5) out.push(txt); }
    function pct(v, d) { return (v >= 0 ? '+' : '') + (v * 100).toFixed(d == null ? 1 : d) + '%'; }
    var c24 = (m.chg24 != null && isFinite(m.chg24)) ? m.chg24 : m.r24;
    add(m.volSurge6 >= 1.6, '거래량(6h) 평균 대비 ×' + m.volSurge6.toFixed(1));
    add(m.volSurge24 >= 1.8, '24h 거래량 평균 대비 ×' + m.volSurge24.toFixed(1));
    add(c24 >= 0.05, '24h ' + pct(c24));
    add(m.r3d >= 0.12, '3일 ' + pct(m.r3d));
    add(m.r7d >= 0.2, '7일 ' + pct(m.r7d));
    add(m.align, '시간봉 이평 정배열');
    add(m.gc, 'EMA7/25 골든크로스');
    add(m.brk48 > 0, '48시간 고점 돌파');
    add(m.bbwRank <= 0.3, '변동성 수축(스퀴즈)');
    add(m.exp >= 1.5, '최근 2시간 변동성 확장 ×' + m.exp.toFixed(1));
    add(m.funding < -0.0001, '펀딩비 음수 ' + (m.funding * 100).toFixed(3) + '% (숏 과열)');
    add(m.oiChg24 != null && m.oiChg24 > 0.08, '미결제약정 24h ' + pct(m.oiChg24, 0));
    add(m.tbRatio >= 0.55, '매수 체결 비중 ' + (m.tbRatio * 100).toFixed(0) + '%');
    add(m.tradesSurge >= 1.6, '거래건수 평균 대비 ×' + m.tradesSurge.toFixed(1));
    add(m.turnover >= 0.25, '거래대금/시총 ' + (m.turnover * 100).toFixed(0) + '%');
    add(m.rsi1h >= 55 && m.rsi1h <= 70, 'RSI(1h) ' + m.rsi1h.toFixed(0) + ' 상승 모멘텀');
    add(m.rsi1d >= 55, 'RSI(1d) ' + m.rsi1d.toFixed(0));
    if (mode === 2) {
      add(m.dAlign, '일봉 이평 정배열');
      add(m.mcapUsd != null, '시총 ' + Math.round(m.mcapUsd * (m.fx || 1342) / 1e8) + '억원');
    }
    if (!out.length) out.push('뚜렷한 급등 신호 약함');
    return out;
  };

  /* 후보 필터·랭킹 */
  RC.rank = function (records, mode, horizon, thresholdKrw, fx) {
    var thrUsd = thresholdKrw / fx;
    var list = [];
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (!r || !(r.mcapUsd > 0) || r.mcapUsd >= thrUsd) continue;
      if (!(r.price > 0) || r.barsH < 10) continue;
      var s = (mode === 1) ? RC.scoreMode1(r) : RC.scoreMode2(r, horizon, thrUsd);
      list.push({ rec: r, score: s.score, prob: s.prob, parts: s.parts });
    }
    list.sort(function (a, b) { return b.score - a.score; });
    return list;
  };

  /* ── v2: 초입(과열 제외) 필터 ───────────────────────────
     entry  = 초입만  : 24h +15% 미만 (+ 3일 탭은 3일 +30% 미만, 7일 탭은 7일 +50% 미만도 제외)
     bottom = 바닥권  : 24h +5% 미만  (+ 3일 +10% 미만, 7일 +20% 미만)
     all    = 전체    : 필터 없음 */
  RC.FILTERS = {
    entry:  { key: 'entry',  label: '초입만', short: '+15% 미만', chg24: 0.15, r3d: 0.30, r7d: 0.50 },
    bottom: { key: 'bottom', label: '바닥권', short: '+5% 미만',  chg24: 0.05, r3d: 0.10, r7d: 0.20 },
    all:    { key: 'all',    label: '전체',   short: '필터 없음', chg24: null }
  };
  RC.filterText = function (key, horizon) {
    var f = RC.FILTERS[key] || RC.FILTERS.entry;
    if (!f.chg24) return '전체';
    var parts = ['24h +' + Math.round(f.chg24 * 100) + '% 미만'];
    if (horizon === '3d') parts.push('3일 +' + Math.round(f.r3d * 100) + '% 미만');
    if (horizon === '7d') parts.push('7일 +' + Math.round(f.r7d * 100) + '% 미만');
    return parts.join(' · ');
  };
  RC.filterCheck = function (r, key, horizon) {
    var f = RC.FILTERS[key] || RC.FILTERS.entry;
    if (!f.chg24) return { pass: true };
    var c24 = r.chg24 || 0;
    if (c24 >= f.chg24) return { pass: false, why: '24h', val: c24 };
    if (horizon === '3d' && r.r3d != null && r.r3d >= f.r3d) return { pass: false, why: '3d', val: r.r3d };
    if (horizon === '7d' && r.r7d != null && r.r7d >= f.r7d) return { pass: false, why: '7d', val: r.r7d };
    return { pass: true };
  };
  /* 정렬된 후보 목록(ranked)에서 필터 통과분만 추리고 제외분을 따로 모은다 — 남은 후보로 상위 10개를 다시 1~10위로 채운다 */
  RC.filterRanked = function (ranked, key, horizon) {
    var f = RC.FILTERS[key] || RC.FILTERS.entry;
    if (!f.chg24) return { list: ranked.slice(), excluded: [], total: ranked.length };
    var list = [], excluded = [];
    for (var i = 0; i < ranked.length; i++) {
      var c = RC.filterCheck(ranked[i].rec, key, horizon);
      if (c.pass) list.push(ranked[i]);
      else excluded.push({ item: ranked[i], why: c.why, val: c.val });
    }
    return { list: list, excluded: excluded, total: ranked.length };
  };

  /* ── v2: 락업(미유통) 물량 계산 ───────────────────────────
     유통량 = supCirc(없으면 시총/현재가), 상한 = 최대발행량(없으면 총발행량).
     미유통 = 상한 − 유통량. 단위는 기초 자산 토큰이고, 1000X/1000000X 접두 선물은 계약 1개가
     기초 1000/100만 개이므로 수량 환산 시 나눈다. 자료가 없거나 유통>상한이면 null / mismatch. */
  RC.supplyInfo = function (r, fx) {
    var base = String(r.base || r.sym || '');
    var mult = /^1000000/.test(base) ? 1e6 : (/^1000/.test(base) ? 1e3 : 1);
    var circ = +r.supCirc || 0, total = +r.supTotal || 0, max = +r.supMax || 0;
    if (!(circ > 0) || !(max > 0 || total > 0)) return null;
    var upper = max > 0 ? max : total;
    var basis = max > 0 ? 'max' : 'total';
    if (circ > upper * 1.02) {
      if (total >= circ * 0.98) { upper = total; basis = 'total'; }
      else return { mismatch: true, circ: circ, total: total, max: max };
    }
    var circPct = Math.min(1, circ / upper);
    var nonCirc = Math.max(0, upper - circ);
    var price = +r.price || 0;
    var nonCircKrw = (fx > 0 && price > 0) ? (nonCirc / mult) * price * fx : 0;
    var fdvMult = null;
    if (r.fdvUsd && r.mcapUsd) fdvMult = r.fdvUsd / r.mcapUsd;
    else if (r.mcapUsd && price > 0) fdvMult = (upper / mult * price) / r.mcapUsd;
    return {
      circ: circ, total: total, max: max, upper: upper, basis: basis, mult: mult,
      circPct: circPct, nonCircPct: 1 - circPct, nonCirc: nonCirc, nonCircKrw: nonCircKrw, fdvMult: fdvMult
    };
  };

  /* 초보용 요약 한 줄 */
  RC.summaryLine = function (r) {
    return (r.name || r.sym) + ' · 시총 ' + (r.mcapKrwEok != null ? Math.round(r.mcapKrwEok) + '억' : '-') + ' · 24h ' + ((r.chg24 || 0) * 100).toFixed(1) + '%';
  };

  /* ── v10: 상장폐지 위험도 참고 지표 (0~95%) ─────────────────────────────
     바이낸스 공식 상폐 예고가 아니라, 앱이 이미 받아온 공개 실측치만으로 계산하는 합성 위험 점수.
     · 24h 거래대금(유동성) · 시총 규모 · 최근 낙폭/고점 대비 · 미유통(락업) 희석
     · 미결제약정(OI)/시총 · 개발·커뮤니티 활동(자료 있을 때만)
     자료가 없는 항목은 0으로 지어내지 않고 빼며, 남은 항목의 가중치를 다시 1로 맞춘다. */
  function logInterp(x, pts) {
    if (!(x > 0)) return pts[0][1];
    if (x <= pts[0][0]) return pts[0][1];
    var lastP = pts[pts.length - 1];
    if (x >= lastP[0]) return lastP[1];
    for (var i = 1; i < pts.length; i++) {
      if (x <= pts[i][0]) {
        var x0 = pts[i - 1][0], y0 = pts[i - 1][1], x1 = pts[i][0], y1 = pts[i][1];
        var t = (x0 > 0) ? (Math.log(x) - Math.log(x0)) / (Math.log(x1) - Math.log(x0)) : (x - x0) / (x1 - x0);
        return y0 + (y1 - y0) * t;
      }
    }
    return lastP[1];
  }
  /* 위험 점수 곡선 (x = 실측값, y = 위험 0~1). 거래대금·시총·OI 비율은 로그 보간. */
  var DR_LIQ = [[5e5, 1.0], [1e6, 0.96], [2e6, 0.88], [5e6, 0.68], [10e6, 0.48], [20e6, 0.28], [30e6, 0.16], [60e6, 0.08], [200e6, 0.04]];
  var DR_MCAP = [[10, 0.99], [30, 0.97], [80, 0.86], [120, 0.66], [200, 0.42], [300, 0.28], [500, 0.16], [1000, 0.08], [3000, 0.04]];
  var DR_OI = [[0.0005, 1.0], [0.002, 0.97], [0.005, 0.88], [0.01, 0.72], [0.02, 0.52], [0.03, 0.38], [0.05, 0.22], [0.10, 0.10], [0.20, 0.05], [0.5, 0.03]];
  var DR_UNLOCK = [[0.001, 0.03], [0.20, 0.04], [0.40, 0.06], [0.55, 0.15], [0.70, 0.35], [0.80, 0.55], [0.90, 0.75], [0.97, 0.90], [1.0, 0.95]];

  function fmtUsdShort(usd) {
    if (!(usd > 0)) return '$0';
    if (usd >= 1e9) return '$' + (usd / 1e9).toFixed(2) + 'B';
    if (usd >= 1e6) return '$' + (usd / 1e6).toFixed(1) + 'M';
    if (usd >= 1e3) return '$' + (usd / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(usd);
  }
  function fmtEokShort(eok) {
    if (!(eok > 0)) return '0억';
    if (eok >= 10000) return (eok / 10000).toFixed(2) + '조';
    if (eok >= 100) return String(Math.round(eok)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '억';
    return eok.toFixed(1) + '억';
  }
  function pctSigned(v) { return (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%'; }

  /* 위험 등급: <25% 낮음(초록 #34d399) · 25~54% 주의(호박 #fbbf24) · >=55% 높음(장미 #f87171) */
  RC.DELIST_TIERS = [
    { key: 'low', label: '낮음', color: '#34d399' },
    { key: 'mid', label: '주의', color: '#fbbf24' },
    { key: 'high', label: '높음', color: '#f87171' }
  ];
  RC.delistTier = function (pct) {
    if (!(pct >= 25)) return RC.DELIST_TIERS[0];
    if (pct < 55) return RC.DELIST_TIERS[1];
    return RC.DELIST_TIERS[2];
  };

  RC.delistRisk = function (r, fx) {
    fx = (fx > 0) ? fx : 1342;
    if (!r) return { pct: 0, tier: 'low', tierLabel: '낮음', color: '#34d399', raw: 0, factors: [] };
    var factors = [];

    /* 1) 24h 거래대금(유동성) — <$2M 매우 높음 / <$5M 높음 / <$10M 보통 / >$30M 낮음 (가중 30%) */
    var qv = fin(r.qv24);
    if (qv != null && qv >= 0) {
      var liqS = logInterp(Math.max(qv, 5e5), DR_LIQ);
      factors.push({ key: 'liq', label: '24h 거래대금', score: liqS, weight: 0.30,
        value: fmtUsdShort(qv) + ' / 24h' + (qv < 2e6 ? ' · 매우 적음' : qv < 5e6 ? ' · 적음' : qv < 1e7 ? ' · 보통' : (qv > 3e7 ? ' · 풍부' : '')) });
    }

    /* 2) 시총 규모 — <80억 / <120억 / <200억 원화 (가중 25%) */
    var mcapUsd = fin(r.mcapUsd);
    var eok = (mcapUsd > 0) ? (mcapUsd * fx / 1e8) : 0;
    if (eok > 0) {
      var mcS = logInterp(Math.max(eok, 10), DR_MCAP);
      factors.push({ key: 'mcap', label: '시총 규모', score: mcS, weight: 0.25,
        value: fmtEokShort(eok) + (eok < 80 ? ' · 매우 작음' : eok < 120 ? ' · 작음' : eok < 200 ? ' · 소형' : '') });
    }

    /* 3) 추세·낙폭 — 7일/3일/24h 하락 폭 + 48h·7일·30일 고점 대비 거리 (가중 20%) */
    var c7 = (r.chg7d != null && isFinite(r.chg7d)) ? +r.chg7d : ((r.r7d != null && isFinite(r.r7d)) ? +r.r7d : null);
    var c3 = (r.chg3d != null && isFinite(r.chg3d)) ? +r.chg3d : ((r.r3d != null && isFinite(r.r3d)) ? +r.r3d : null);
    var c24 = (r.chg24 != null && isFinite(r.chg24)) ? +r.chg24 : null;
    var brk7 = fin(r.brk7), brk48 = fin(r.brk48), dHi30 = fin(r.dHi30);
    var tSubs = [];
    if (c7 != null) tSubs.push([ramp(-c7, 0.10, 0.55), 0.28]);
    if (c3 != null) tSubs.push([ramp(-c3, 0.08, 0.45), 0.18]);
    if (c24 != null) tSubs.push([ramp(-c24, 0.08, 0.35), 0.10]);
    if (brk7 != null) tSubs.push([ramp(-brk7, 0.08, 0.60), 0.20]);
    if (brk48 != null) tSubs.push([ramp(-brk48, 0.06, 0.45), 0.10]);
    if (dHi30 != null) tSubs.push([ramp(-dHi30, 0.10, 0.65), 0.14]);
    if (tSubs.length) {
      var tw = 0, ts = 0;
      for (var ti = 0; ti < tSubs.length; ti++) { ts += tSubs[ti][0] * tSubs[ti][1]; tw += tSubs[ti][1]; }
      var bits = [];
      if (c24 != null) bits.push('24h ' + pctSigned(c24));
      if (c3 != null) bits.push('3일 ' + pctSigned(c3));
      if (c7 != null) bits.push('7일 ' + pctSigned(c7));
      var pk = null;
      if (brk7 != null) pk = brk7;
      if (brk48 != null && (pk == null || brk48 < pk)) pk = brk48;
      if (dHi30 != null && (pk == null || dHi30 < pk)) pk = dHi30;
      if (pk != null && pk < 0) bits.push('고점比 ' + pctSigned(pk));
      factors.push({ key: 'trend', label: '최근 낙폭', score: ts / tw, weight: 0.20, value: bits.join(' · ') });
    }

    /* 4) 미유통(락업) 희석 압력 — 미유통 >70%면 더 커지는 보조 가중 (가중 10%) */
    var sup = RC.supplyInfo(r, fx);
    if (sup && !sup.mismatch && sup.nonCircPct >= 0) {
      var nc = sup.nonCircPct;
      var unS = logInterp(Math.max(nc, 0.001), DR_UNLOCK);
      var unVal = '미유통 ' + (nc * 100).toFixed(1) + '%';
      if (sup.fdvMult != null && sup.fdvMult > 0) unVal += ' · FDV/시총 ' + sup.fdvMult.toFixed(2) + '배';
      factors.push({ key: 'unlock', label: '미유통 희석', score: unS, weight: 0.10, value: unVal });
    }

    /* 5) 미결제약정(OI)/시총 비율 저조 — 선물 거래가 죽어 있으면 위험 (가중 8%) */
    var oiVal = fin(r.oiVal);
    if (oiVal > 0 && mcapUsd > 0) {
      var ratio = oiVal / mcapUsd;
      var oiS = logInterp(Math.max(ratio, 0.0005), DR_OI);
      var oiChg = fin(r.oiChg24);
      if (oiChg != null) oiS = 0.85 * oiS + 0.15 * ramp(-oiChg, 0.10, 0.45);
      var oiValTxt = 'OI/시총 ' + (ratio * 100).toFixed(2) + '%' + (oiChg != null ? ' · OI 24h ' + pctSigned(oiChg) : '');
      factors.push({ key: 'oi', label: '미결제약정(OI)', score: clamp(oiS, 0, 1), weight: 0.08, value: oiValTxt });
    }

    /* 6) 개발·커뮤니티 활동 저조 — 자료가 있을 때만 (가중 7%) */
    var dSubs = [], dBits = [];
    var now = Date.now();
    if (r.ghFetched && r.ghPushedAt) {
      var days = Math.max(0, (now - r.ghPushedAt) / 86400000);
      var ghS = r.ghArchived ? 0.9 : (days > 365 ? 0.95 : days > 180 ? 0.75 : days > 90 ? 0.5 : days > 30 ? 0.25 : 0.05);
      dSubs.push([ghS, 0.45]);
      dBits.push(r.ghArchived ? 'GitHub 아카이브됨' : 'GitHub 최근 푸시 ' + Math.round(days) + '일 전');
    } else if (r.ghRepo) {
      dSubs.push([0.5, 0.30]); dBits.push('GitHub 저장소 확인');
    }
    if (r.devStatus) {
      var ds = String(r.devStatus);
      var dsS = /inactive|discontinued|dead|abandon/i.test(ds) ? 0.9 : /working product|active|live/i.test(ds) ? 0.1 : 0.35;
      dSubs.push([dsS, 0.25]); dBits.push('개발 상태 ' + ds);
    }
    if (r.openSource !== undefined && r.openSource !== null) {
      dSubs.push([r.openSource === true ? 0.15 : 0.5, 0.15]); dBits.push(r.openSource === true ? '오픈소스 예' : '오픈소스 아니오');
    }
    if (r.sent != null && isFinite(r.sent)) {
      var st = +r.sent;
      dSubs.push([clamp(1 - ramp(st, 35, 80), 0.05, 0.9), 0.15]); dBits.push('긍정 투표 ' + st.toFixed(0) + '%');
    }
    if (dSubs.length) {
      var dw = 0, dsum = 0;
      for (var di = 0; di < dSubs.length; di++) { dsum += dSubs[di][0] * dSubs[di][1]; dw += dSubs[di][1]; }
      factors.push({ key: 'dev', label: '개발·커뮤니티', score: dsum / dw, weight: 0.07, value: dBits.join(' · ') });
    }

    /* 가중 평균 → 0~95% (자료가 있는 항목만으로 가중치를 다시 1로 맞춤) */
    var wsum = 0, raw = 0;
    for (var fi = 0; fi < factors.length; fi++) { wsum += factors[fi].weight; raw += factors[fi].score * factors[fi].weight; }
    raw = wsum > 0 ? raw / wsum : 0.5;
    for (var fj = 0; fj < factors.length; fj++) factors[fj].weight = wsum > 0 ? factors[fj].weight / wsum : 0;
    var pct = Math.round(clamp(raw, 0, 1) * 95);
    var tier = RC.delistTier(pct);
    return { pct: pct, tier: tier.key, tierLabel: tier.label, color: tier.color, raw: raw, factors: factors };
  };

  root.RadarCore = RC;
  if (typeof module !== 'undefined' && module.exports) module.exports = RC;
})(typeof window !== 'undefined' ? window : globalThis);
