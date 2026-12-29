/* 쭈식관리 v3 · NH 자동 동기화 + 손익/세금 참고 + 보유점검
   index.html의 기존 <script> 뒤에서 로드하는 추가 파일입니다.
   주문 실행 기능은 포함하지 않습니다.
*/
(function () {
  'use strict';
  if (typeof vHold !== 'function' || typeof nhSync !== 'function' || typeof pull !== 'function') {
    console.error('쭈식관리 본체를 먼저 로드해야 portfolio-upgrade.js를 사용할 수 있습니다.');
    return;
  }

  const AUTO_WINDOW_MS = 5 * 60 * 1000;
  const AUTO_RETRY_MS = 3 * 60 * 1000;
  const TODAY_YEAR = () => today().slice(0, 4);
  let autoEnabled = true;
  let lastAutoTry = 0;
  let autoMessage = '';
  let pnlBusy = false;
  let brokerPnl = { ok: false, at: 0, year: '', usd: null, rows: 0, monthly: [] };
  try {
    autoEnabled = localStorage.getItem('avgcost.nhAutoEnabled') !== '0';
    lastAutoTry = Number(localStorage.getItem('avgcost.nhAutoTried') || 0);
    const saved = JSON.parse(localStorage.getItem('avgcost.brokerPnl') || 'null');
    if (saved && saved.ok && saved.year) brokerPnl = saved;
  } catch (_) {}

  // 신규 잔고 조회는 기존 sync 함수와 구별한다. 실제 데이터 반영은 Apps Script에서만 한다.
  const manualNH = nhSync;
  nhSync = async function (automatic) {
    if (!automatic) return manualNH();
    if (!autoEnabled || !syncOn() || SY.ro || SY.dirty || busy || nhBusy || conflict || S.sample) return;
    nhBusy = true;
    autoMessage = '나무증권 자동 조회 중…';
    render();
    try {
      const r = await api('GET', null, '&action=nhsync&mode=auto');
      if (!r.ok) throw new Error(r.message || r.error || '나무증권 API 오류');
      autoMessage = r.skipped ? '최근 확인한 나무증권 잔고를 유지합니다.' : '나무증권 잔고·체결내역 갱신 완료';
      if (r.viewWarning) autoMessage += ' / ' + r.viewWarning;
      nhBusy = false;
      if (r.reason === 'running') {
        setTimeout(() => { if (!SY.dirty && !busy) pull(); }, 15000);
      } else {
        await pull();
      }
    } catch (e) {
      // 조회 실패 시 기존 보유/거래내역에 절대로 새 값을 덮어쓰지 않는다.
      autoMessage = '자동 조회 실패 — 기존 잔고 보존: ' + String(e.message || e).slice(0, 95);
    } finally {
      nhBusy = false;
      render();
    }
  };

  function maybeAutoNH() {
    if (!autoEnabled || !syncOn() || SY.ro || SY.dirty || busy || nhBusy || conflict || S.sample) return;
    const now = Date.now(), lastSync = Number(S.nhAt || 0);
    if (lastSync && now - lastSync < AUTO_WINDOW_MS) return;
    if (lastAutoTry && now - lastAutoTry < AUTO_RETRY_MS) return;
    lastAutoTry = now;
    try { localStorage.setItem('avgcost.nhAutoTried', String(now)); } catch (_) {}
    nhSync(true);
  }

  // 구글시트 pull이 끝나고 잔고를 확인한다. 앱 실행·백그라운드 복귀에도 적용된다.
  const originalPull = pull;
  pull = async function () {
    const r = await originalPull();
    setTimeout(maybeAutoNH, 150);
    return r;
  };

  async function fetchBrokerPnl(force) {
    if (!syncOn() || SY.ro || pnlBusy) return;
    const year = TODAY_YEAR();
    if (!force && brokerPnl.ok && String(brokerPnl.year) === year && Date.now() - brokerPnl.at < 4 * 60 * 60 * 1000) return;
    pnlBusy = true;
    render();
    try {
      const r = await api('GET', null, '&action=nhpnl&year=' + encodeURIComponent(year));
      if (!r.ok) throw new Error(r.message || r.error || '기간손익 조회 실패');
      brokerPnl = r;
      try { localStorage.setItem('avgcost.brokerPnl', JSON.stringify(r)); } catch (_) {}
      autoMessage = '';
    } catch (e) {
      autoMessage = 'NH 기간손익 조회 실패: ' + String(e.message || e).slice(0, 90);
    } finally { pnlBusy = false; render(); }
  }

  function annualAppPL(year) {
    let amount = 0, sells = 0;
    Object.keys(S.stocks || {}).forEach(function (ticker) {
      const st = S.stocks[ticker];
      if (!st || !Array.isArray(st.tx)) return;
      calc(st).rows.forEach(function (x) {
        if (x.t !== 'sell' || !String(x.d || '').startsWith(String(year))) return;
        // nh-adj는 실제 체결이 아닌 보정거래. 공제 및 세금에 절대로 사용하지 않는다.
        if (x.src === 'nh-adj' || x.src === 'nh-open') return;
        if (typeof x.rp === 'number' && isFinite(x.rp)) { amount += x.rp; sells++; }
      });
    });
    return { usd: amount, sells: sells };
  }

  function safetyPoints() {
    const positions = Object.keys(S.stocks || {}).map(function (ticker) {
      const c = calc(S.stocks[ticker]);
      return { ticker: ticker, qty: c.sh, value: c.val, plp: c.plp };
    }).filter(function (x) { return x.qty > 0 && x.value > 0; });
    const assets = positions.reduce(function (a, x) { return a + x.value; }, 0) + cashUsd();
    const stockValue = positions.reduce(function (a, x) { return a + x.value; }, 0);
    const points = [];
    const top = positions.slice().sort(function (a,b) { return b.value-a.value; })[0];
    if (top && assets > 0 && top.value / assets >= 0.25)
      points.push(top.ticker + ' 비중 ' + (100*top.value/assets).toFixed(1) + '%: 단일 종목 집중 점검');
    const leveraged = positions.filter(function (x) { return /^(TQQQ|SQQQ|SOXL|SOXS|TMF|UPRO|SPXL)$/.test(x.ticker); });
    const leveragedValue = leveraged.reduce(function (a,x){return a+x.value;},0);
    if (assets > 0 && leveragedValue / assets >= 0.04)
      points.push('레버리지 ETF 합계 ' + (100*leveragedValue/assets).toFixed(1) + '%: 변동성·손실 확대 가능성 점검');
    const losers = positions.filter(function(x){return x.plp <= -20;}).sort(function(a,b){return a.plp-b.plp;});
    if (losers.length) points.push(losers.slice(0,3).map(function(x){return x.ticker+' '+x.plp.toFixed(1)+'%';}).join(', ')+' : 손실 원인·투자 가정 재점검');
    if (assets && cashUsd()/assets < 0.05)
      points.push('현금 비중 ' + (100*cashUsd()/assets).toFixed(1) + '%: 신규매수 여력 확인');
    if (S.nhAt && Date.now() - S.nhAt > 24*60*60*1000)
      points.push('나무증권 마지막 반영이 24시간 이상 지났습니다.');
    if (!points.length) points.push('현재 보유비중·레버리지·평가손실 기준으로 즉시 점검할 임계값은 없습니다.');
    return { points: points.slice(0,3), assets:assets, stockValue:stockValue };
  }

  function insights() {
    const year = TODAY_YEAR();
    const app = annualAppPL(year), safety = safetyPoints();
    const brokerReady = brokerPnl.ok && String(brokerPnl.year) === year;
    const brokerText = brokerReady ? usd(brokerPnl.usd) : '—';
    const t = S.taxBasisKrw && Object.prototype.hasOwnProperty.call(S.taxBasisKrw, year) ? Number(S.taxBasisKrw[year]) : null;
    const hasOfficial = t !== null && isFinite(t);
    const tax = hasOfficial ? Math.max(0, t - 2500000) * 0.22 : null;
    const nhAtText = S.nhAt ? new Date(S.nhAt).toLocaleString('ko-KR', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '없음';
    let html = '<section class="card portfolio-upgrade" style="margin:12px 0"><div class="split">' +
      '<h2 style="margin:0">' + year + '년 손익 · 운용 점검</h2><span class="tag">NH 연동</span></div>' +
      '<div class="row2" style="margin-top:12px">' +
      '<div class="kv"><div class="label">앱 이동평균 실현손익</div><div class="v num ' + cls(app.usd) + '">' + usd(app.usd) + '</div>' +
      '<div class="note">실제 매도 ' + app.sells + '건 · 참고</div></div>' +
      '<div class="kv"><div class="label">NH 기간 실현손익(USD)</div><div class="v num ' + (brokerReady ? cls(brokerPnl.usd) : '') + '">' + brokerText + '</div>' +
      '<div class="note">' + (brokerReady ? brokerPnl.rows + '행 · ' + new Date(brokerPnl.at).toLocaleDateString('ko-KR') : '조회 후 표시') + '</div></div></div>';
    if (brokerReady) {
      const diff = app.usd - brokerPnl.usd;
      html += '<div class="note" style="margin-top:9px">앱과 NH 손익 차이: <b class="num ' + cls(diff) + '">' + usd(diff) +
        '</b> · 실제 세금신고용 손익과는 다를 수 있습니다.</div>';
    }
    html += '<div class="row2" style="margin-top:10px"><button type="button" class="ghost" id="nhPnlGo">' +
      (pnlBusy ? '조회 중…' : brokerReady ? 'NH 손익 새로고침' : 'NH 실현손익 조회') + '</button>' +
      '<button class="ghost" type="button" id="nhQuickRefresh">잔고 새로고침</button></div>' +
      '<div class="note" style="margin-top:8px">나무증권 최근 반영: ' + nhAtText + '</div>';
    if (autoMessage) html += '<div class="note qwarn" style="margin-top:5px">' + esc(autoMessage) + '</div>';
    html += '<div style="border-top:1px solid var(--line);margin:14px 0 10px"></div>' +
      '<div class="label">보유현황 기반 점검 우선순위</div>' +
      safety.points.map(function(p,i){return '<p class="note" style="margin:7px 0">' + (i+1) + '. ' + esc(p) + '</p>';}).join('');
    html += '<details class="tax-details" style="margin-top:12px"><summary style="cursor:pointer;font-weight:700;font-size:13px">연간 양도소득세 참고 계산 펼치기</summary>' +
      '<p class="note">NH의 달러 실현손익을 단순 환산하면 신고 금액과 다릅니다. 증권사의 원화 양도소득금액 계산자료를 입력해야 합니다.</p>' +
      '<label class="f">' + year + '년 공식 양도소득금액(원)<input type="number" step="1" id="nhTaxBasis" inputmode="numeric" placeholder="증권사 원화 계산자료의 금액" value="' + (hasOfficial?t:'') + '"></label>' +
      '<button type="button" class="ghost" id="nhTaxSave" style="margin-top:8px">금액 저장·계산</button>' +
      '<div class="note" style="margin-top:10px">' + (hasOfficial ? '기본공제 250만원 적용한 일반적 예상 세액: <b>' + Math.round(tax).toLocaleString('ko-KR') + '원</b> (20% + 지방세 2%)' : '원화 양도소득금액을 입력하면 참고 세액을 계산합니다.') + '</div>' +
      '<p class="note">여러 증권사·과세대상 국내주식 손익통산, 적용 환율, 실제 필요경비에 따라 달라집니다. 신고자료와 최종 확인하세요.</p>' +
      '</details></section>';
    return html;
  }

  const originalHold = vHold;
  vHold = function () {
    const h = originalHold();
    const at = '<div class="lhead">';
    return h.includes(at) ? h.replace(at, insights() + at) : h + insights();
  };

  // 설정의 자동조회 토글은 기기별로 적용됩니다.
  const originalSettings = vSet;
  vSet = function () {
    const html = originalSettings();
    const section = '<div class="card stack"><h2 style="margin:0">나무증권 자동조회</h2>' +
      '<label style="display:flex;gap:8px;align-items:center;font-size:14px">' +
      '<input id="nhAutoEnable" type="checkbox" style="width:auto" ' + (autoEnabled ? 'checked' : '') + '> 앱 실행·복귀 시 자동으로 보유·체결내역 확인</label>' +
      '<p class="note">최근 5분 이내 정상 갱신 시 생략하며, API 오류나 수량 불일치 시 기존 잔고를 유지합니다. 매매 직후 즉시 체결 알림은 아닙니다.</p>' +
      '</div>';
    const before = '<div class="card stack">\n    <h2 style="margin:0">다른 기기 연결</h2>';
    return html.includes(before) ? html.replace(before,section+'\n  '+before) : section+html;
  };

  document.addEventListener('click', function(e){
    const b=e.target.closest('button');if(!b)return;
    if(b.id==='nhPnlGo'){fetchBrokerPnl(true);}
    if(b.id==='nhQuickRefresh'){nhSync(false);}
    if(b.id==='nhTaxSave'){
      const inp=document.getElementById('nhTaxBasis'); if(!inp)return;
      const raw=inp.value.trim(),y=TODAY_YEAR();
      if(!S.taxBasisKrw || typeof S.taxBasisKrw !== 'object')S.taxBasisKrw={};
      if(raw==='')delete S.taxBasisKrw[y];
      else {
        const num=Number(raw);
        if(!Number.isFinite(num))return toast('올바른 금액을 입력하세요');
        S.taxBasisKrw[y]=Math.round(num);
      }
      save();render();toast('참고 세액 계산값을 저장했습니다');
    }
  });
  document.addEventListener('change', function(e){
    if(e.target.id==='nhAutoEnable'){
      autoEnabled=!!e.target.checked;
      try{localStorage.setItem('avgcost.nhAutoEnabled',autoEnabled?'1':'0')}catch(_){}
      toast(autoEnabled?'나무증권 자동조회 켜짐':'나무증권 자동조회 꺼짐');
      if(autoEnabled)maybeAutoNH();
    }
  });

  // 메인 스크립트의 초기 pull 시작 후에도 안정적으로 자동조회가 연결되도록 진입 시 재확인.
  let initRetries=0;
  function startAutoWhenReady(){
    if(!syncOn())return;
    if(busy && initRetries++ < 20){setTimeout(startAutoWhenReady,750);return;}
    pull().then(maybeAutoNH).catch(function(){/* 설정에 오류가 표시됨 */});
  }
  setTimeout(startAutoWhenReady, 1500);
  // 새로운 함수를 적용한 화면으로 한 번 다시 그린다.
  render();
})();
