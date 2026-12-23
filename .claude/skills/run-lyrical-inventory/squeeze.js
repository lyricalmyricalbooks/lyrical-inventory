// Boxes that overlap, spill out of their card or get too narrow, on the screen as it is now (driver.mjs: squeeze).
(()=>{
const out=new Set(),shown=e=>!e.checkVisibility||e.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true,opacityProperty:true}),vis=e=>{if(!shown(e))return false;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>1&&r.height>1&&s.visibility!=='hidden'&&s.opacity!=='0'};
const nm=e=>{const c=(typeof e.className==='string'?e.className:'').split(' ').slice(0,2).join('.');return e.tagName.toLowerCase()+(c?'.'+c:'')+' "'+(e.value||e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,28)+'"'};
const root=[...document.querySelectorAll('.overlay')].filter(o=>getComputedStyle(o).display!=='none').map(o=>o.querySelector('.modal')||o).pop()||document.querySelector('.tab-panel.active')||document.body;
const els=[...root.querySelectorAll('*')].filter(vis);
const scroller=e=>{for(let p=e.parentElement;p&&p!==root;p=p.parentElement){const o=getComputedStyle(p).overflowX;if(o==='auto'||o==='scroll')return true}return false};
const F=els.filter(e=>/^(INPUT|SELECT|TEXTAREA|BUTTON|A)$/.test(e.tagName)&&!/checkbox|radio|hidden|file|range|color/.test(e.type||''));
for(const e of F){if(scroller(e))continue;const r=e.getBoundingClientRect();
 if(/INPUT|SELECT/.test(e.tagName)&&r.width<72)out.add('NARROW '+Math.round(r.width)+' '+nm(e));
 if(e.tagName==='INPUT'&&e.value&&e.scrollWidth>e.clientWidth+2&&r.width<230)out.add('CUTVALUE '+Math.round(r.width)+' '+nm(e));
 if(e.tagName==='TEXTAREA'&&r.width<230)out.add('NARROWAREA '+Math.round(r.width)+' '+nm(e));
 for(const g of F){if(g===e||(e.compareDocumentPosition(g)&2)||e.contains(g)||g.contains(e))continue;const q=g.getBoundingClientRect();const w=Math.min(r.right,q.right)-Math.max(r.left,q.left),h=Math.min(r.bottom,q.bottom)-Math.max(r.top,q.top);if(w>3&&h>3&&getComputedStyle(g).position!=='absolute'&&getComputedStyle(e).position!=='absolute'&&getComputedStyle(g).position!=='sticky'&&getComputedStyle(e).position!=='sticky')out.add('OVERLAP '+nm(e)+' x '+nm(g))}
 const x=r.right-4,y=r.top+r.height/2;if(x>0&&y>0&&x<innerWidth&&y<innerHeight){const t=document.elementFromPoint(x,y);if(t&&!e.contains(t)&&!t.contains(e)&&!e.parentElement.contains(t)&&!t.closest('[class*=toast],[class*=dock],[class*=sticky],header'))out.add('COVERED '+nm(e)+' by '+nm(t))}}
for(const e of els){if(scroller(e))continue;const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect(),s=getComputedStyle(e);
 const own=[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim().length>1);
 if(own&&s.display!=='inline'&&!/INPUT|TEXTAREA|SELECT|OPTION/.test(e.tagName)){if(e.scrollWidth>e.clientWidth+2&&e.clientWidth>0)out.add((s.textOverflow==='ellipsis'?'ELLIPSIS ':'SPILL ')+e.clientWidth+'<'+e.scrollWidth+' '+nm(e));
  const rg=document.createRange();rg.selectNodeContents(e);const tops=[...rg.getClientRects()].filter(q=>q.width>1).map(q=>q.bottom).sort((a,b)=>a-b);let lines=0,last=-99;for(const t of tops){if(t-last>9){lines++;last=t}}const len=e.textContent.trim().length;if(lines>=3&&len/lines<11&&r.width<120)out.add('TALLWRAP '+lines+' lines '+nm(e));
  if((/^(BUTTON|A)$/.test(e.tagName)||/badge|label/.test(e.className+''))&&lines>=2&&r.height<90&&len<30)out.add('WRAPBTN '+nm(e))}
 if(s.position!=='absolute'&&s.position!=='fixed'&&r.right>p.right+3&&r.width<900&&getComputedStyle(e.parentElement).display!=='inline'&&getComputedStyle(e.parentElement).display!=='contents'&&!(parseFloat(s.marginRight)<0))out.add('OUTSIDE +'+Math.round(r.right-p.right)+' '+nm(e))}
return [...out].slice(0,40)})()
