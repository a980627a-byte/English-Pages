// 下拉強制更新：頁面最上方往下拉，畫面跟著動；拉到底停住放開才繞過快取更新。
// 只換網址參數，不清 localStorage / IndexedDB，卡片與設定都保留。
(function () {
  var THRESHOLD = 190;
  var HOLD_MS = 450;
  var startX = 0, startY = 0, pulling = false, ready = false, indicator = null, arrow = null, label = null;
  var holdTimer = null, lastDy = 0;
  function clearHold(){ if(holdTimer){clearTimeout(holdTimer);holdTimer=null;} }
  function blocked(t){ if(!t||!t.closest) return false; if(t.closest('input, textarea, select, [contenteditable="true"]')) return true; return !!document.querySelector('.apikey-guide:not(.hidden), .modal:not(.hidden)'); }
  function offset(dy){ return Math.min(120, dy*0.55); }
  function movePage(dy, animate){ var b=document.body; b.style.transition=animate?'transform .25s ease':'none'; b.style.transform=dy>0?'translateY('+offset(dy)+'px)':''; if(animate) setTimeout(function(){b.style.transition='';b.style.transform='';},260); }
  function show(dy){
    if(!indicator){
      indicator=document.createElement('div'); indicator.setAttribute('aria-hidden','true');
      indicator.style.cssText='position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 10px);transform:translate(-50%,-8px);z-index:9999;background:#1e3a5f;color:#fff;font-size:14px;font-weight:700;padding:8px 16px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.25);opacity:0;transition:opacity .15s;pointer-events:none;white-space:nowrap;display:flex;align-items:center;gap:8px;';
      arrow=document.createElement('span'); arrow.textContent='↓'; arrow.style.cssText='display:inline-block;font-size:18px;line-height:1;transition:transform .2s;';
      label=document.createElement('span'); indicator.appendChild(arrow); indicator.appendChild(label); document.body.appendChild(indicator);
    }
    label.textContent=ready?'放開更新到最新版':(dy>=THRESHOLD?'停住一下…':'下拉更新到最新版');
    arrow.style.transform=(ready||dy>=THRESHOLD)?'rotate(180deg)':'rotate(0deg)';
    indicator.style.opacity=dy>12?'1':'0';
    indicator.style.transform='translate(-50%,'+Math.min(28,dy/4)+'px)';
  }
  function hide(){ if(indicator) indicator.style.opacity='0'; }
  function reset(){ pulling=false; ready=false; clearHold(); hide(); movePage(0,true); }
  document.addEventListener('touchstart',function(e){
    pulling=false; ready=false; clearHold(); lastDy=0;
    if(e.touches.length!==1) return;
    if((window.scrollY||document.documentElement.scrollTop||0)>0) return;
    if(blocked(e.target)) return;
    startX=e.touches[0].clientX; startY=e.touches[0].clientY; pulling=true;
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!pulling||e.touches.length!==1) return;
    var dx=e.touches[0].clientX-startX, dy=e.touches[0].clientY-startY;
    if(dy<=0||Math.abs(dx)>Math.abs(dy)){ ready=false; clearHold(); hide(); movePage(0,false); return; }
    if((window.scrollY||document.documentElement.scrollTop||0)>0){ reset(); return; }
    if(e.cancelable) e.preventDefault();
    lastDy=dy; movePage(dy,false);
    if(dy>=THRESHOLD){
      if(!ready&&!holdTimer){ holdTimer=setTimeout(function(){ holdTimer=null; if(pulling&&lastDy>=THRESHOLD){ready=true;show(lastDy);} },HOLD_MS); }
    } else { ready=false; clearHold(); }
    show(dy);
  },{passive:false});
  function end(){
    if(!pulling) return;
    var go=ready; pulling=false; ready=false; clearHold();
    if(!go){ hide(); movePage(0,true); return; }
    if(label) label.textContent='更新中…';
    if(arrow) arrow.style.transform='rotate(180deg)';
    if(indicator) indicator.style.opacity='1';
    var url=new URL(window.location.href); url.searchParams.set('v',String(Date.now())); window.location.replace(url.toString());
  }
  document.addEventListener('touchend',end,{passive:true});
  document.addEventListener('touchcancel',reset,{passive:true});
})();
