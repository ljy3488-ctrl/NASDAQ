/* 쭈식관리 v3 · NH 자동 동기화 (보유화면 손익·운용 점검 카드 제거)
   index.html의 기존 <script> 뒤에서 로드하는 추가 파일입니다.
   주문 실행 기능은 포함하지 않습니다.
*/
(function () {
  'use strict';
  if (typeof vSet !== 'function' || typeof nhSync !== 'function' || typeof pull !== 'function') {
    console.error('쭈식관리 본체를 먼저 로드해야 portfolio-upgrade.js를 사용할 수 있습니다.');
    return;
  }

  const AUTO_WINDOW_MS = 5 * 60 * 1000;
  const AUTO_RETRY_MS = 3 * 60 * 1000;
  let autoEnabled = true;
  let lastAutoTry = 0;
  let autoMessage = '';
  try {
    autoEnabled = localStorage.getItem('avgcost.nhAutoEnabled') !== '0';
    lastAutoTry = Number(localStorage.getItem('avgcost.nhAutoTried') || 0);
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

  // 불일치 가능성이 있는 손익·운용 점검 카드는 보유 화면에서 제거했습니다.
  // 나무증권 자동 동기화 및 설정 화면은 그대로 유지합니다.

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
