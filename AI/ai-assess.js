/* ai-assess.js — سنجش عینی کیفیت ترسیم‌های AI از روی داده‌ی کندل‌ها (نسخه 1.3) */
(function(root){
'use strict';
const X={version:'1.3.0'};
const grade=s=>s>=75?'A':s>=55?'B':s>=35?'C':'D';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const f2=x=>Math.abs(x)>=100?x.toFixed(1):Math.abs(x)>=1?x.toFixed(3):x.toFixed(5);
function atrOf(c){let s=0,n=0;for(let i=1;i<c.length;i++){s+=Math.max(c[i][2]-c[i][3],Math.abs(c[i][2]-c[i-1][4]),Math.abs(c[i][3]-c[i-1][4]));n++}
 return n?s/n:(c.length?c[0][2]-c[0][3]:0)}
X.atrOf=atrOf;
function levelStats(P,c,atr){const tol=0.25*atr,n=c.length,events=[];let last=-99;
 for(let j=0;j<n;j++){if(c[j][3]<=P+tol&&c[j][2]>=P-tol){if(j-last>3)events.push(j);last=j}}
 let reactions=0,breaks=0;
 for(const j of events){if(j===0)continue;const fromAbove=c[j-1][4]>P,e=Math.min(n-1,j+6);let ok=false,br=false;
  if(fromAbove){let mx=-Infinity;for(let k=j+1;k<=e;k++)if(c[k][2]>mx)mx=c[k][2];for(let k=j;k<=Math.min(n-1,j+3);k++)if(c[k][4]<P-0.5*atr)br=true;ok=!br&&mx-P>=atr}
  else{let mn=Infinity;for(let k=j+1;k<=e;k++)if(c[k][3]<mn)mn=c[k][3];for(let k=j;k<=Math.min(n-1,j+3);k++)if(c[k][4]>P+0.5*atr)br=true;ok=!br&&P-mn>=atr}
  if(ok)reactions++;if(br)breaks++}
 return{touches:events.length,reactions,breaks,events}}
X.levelStats=levelStats;
function posText(P,last,atr){const d=(P-last)/atr;if(Math.abs(d)<0.05)return'سطح روی قیمت فعلی است';return'سطح '+Math.abs(d).toFixed(1)+' ATR '+(d>0?'بالای':'زیر')+' قیمت'}
X.posText=posText;
function assessLevel(a,c,atr){const st=levelStats(a.price,c,atr);let score=st.reactions>=3?90:st.reactions===2?70:st.reactions===1?50:st.touches>=1?25:5;
 if(st.breaks>st.reactions)score-=15;score=clamp(score,0,100);
 return{type:'hline',label:a.label||'',ref:f2(a.price),score,grade:grade(score),
  detail:st.reactions+' واکنش از '+st.touches+' برخورد'+(st.breaks?'، '+st.breaks+' شکست':'')+' · '+posText(a.price,c[c.length-1][4],atr),
  extra:{touches:st.touches,reactions:st.reactions,breaks:st.breaks,price:a.price}}}
function anchorType(p,cd,tol){const dh=Math.abs(p-cd[2]),dl=Math.abs(p-cd[3]);if(Math.min(dh,dl)>2*tol)return null;return dh<=dl?'high':'low'}
function assessTrend(a,c,atr){const tol=0.25*atr,n=c.length,i1=a.i1,i2=a.i2,slope=(a.p2-a.p1)/(i2-i1),v=j=>a.p1+slope*(j-i1);
 const t1=anchorType(a.p1,c[i1],tol),t2=anchorType(a.p2,c[i2],tol);const anchorsOk=!!(t1&&t2),same=anchorsOk&&t1===t2;
 let score=0;const notes=[];
 if(anchorsOk){score+=30;if(same)score+=10;else notes.push('دو لنگر از نوع متفاوت‌اند (سقف/کف)')}else notes.push('لنگرها روی سقف/کف کندل نیستند');
 const events=[];let last=-99;const from=Math.min(i1,i2);
 for(let j=from;j<n;j++){const lv=v(j);if(c[j][3]<=lv+tol&&c[j][2]>=lv-tol){if(j-last>3)events.push(j);last=j}}
 const extra=Math.max(0,events.length-2);score+=extra>=2?35:extra===1?20:0;
 let viol=0;if(same){for(let j=Math.min(i1,i2);j<=Math.max(i1,i2);j++){const lv=v(j);if(t1==='high'&&c[j][4]>lv+0.5*atr)viol++;if(t1==='low'&&c[j][4]<lv-0.5*atr)viol++}
  if(viol===0)score+=25;else{score-=Math.min(30,viol*5);notes.push(viol+' کلوز خط را بین دو لنگر قطع کرده')}}
 score=clamp(score,0,100);
 return{type:'trend',label:a.label||'',ref:f2(a.p1)+'→'+f2(a.p2),score,grade:grade(score),
  detail:(anchorsOk?'لنگرها روی '+(same?(t1==='high'?'سقف‌ها':'کف‌ها'):'سقف و کف')+' · ':'')+extra+' برخورد اضافه'+(notes.length?' · '+notes.join('، '):''),extra:{anchorsOk,same,touchesExtra:extra,violations:viol}}}
function assessZone(a,c,atr){const hi=a.p1,lo=a.p2,n=c.length;let inside=0,cnt=0;
 for(let j=a.i1;j<=a.i2&&j<n;j++){cnt++;if(c[j][4]<=hi&&c[j][4]>=lo)inside++}
 const frac=cnt?inside/cnt:0,h=(hi-lo)/atr;const eh=levelStats(hi,c,atr),el=levelStats(lo,c,atr),react=eh.reactions+el.reactions;
 let score=60*clamp(frac/0.6,0,1)+40*clamp(react/2,0,1);const notes=[];
 if(h<0.5){notes.push('ناحیه خیلی باریک');score-=10}if(h>6){notes.push('ناحیه خیلی پهن');score=Math.min(score-15,50)}
 score=clamp(Math.round(score),0,100);
 return{type:'zone',label:a.label||'',ref:f2(lo)+'–'+f2(hi),score,grade:grade(score),
  detail:Math.round(frac*100)+'٪ کلوزها داخل ناحیه · '+react+' واکنش در لبه‌ها · ارتفاع '+h.toFixed(1)+' ATR'+(notes.length?' · '+notes.join('، '):''),extra:{frac,react,height:h}}}
function assessSignal(a,c,atr,lv){lv=lv||{hl:[],zones:[]};const n=c.length,cl=c[a.i][4];let score=30;const notes=[];
 if(Math.abs(a.price-cl)>0.5*atr)notes.push('قیمت ورود از کلوز کندل دور است');
 let rr=null;const buy=a.side==='buy';
 if(a.sl==null){notes.push('بدون حد ضرر')}else{const d=Math.abs(a.price-a.sl)/atr;score+=20;if(d>=0.5&&d<=4)score+=10;else notes.push(d<0.5?'حد ضرر خیلی نزدیک':'حد ضرر خیلی دور')}
 if(a.sl!=null&&a.tp!=null){rr=Math.abs(a.tp-a.price)/Math.max(1e-12,Math.abs(a.price-a.sl));if(rr>=1.5)score+=15;if(rr>=2)score+=10;if(rr<1)notes.push('ریسک به ریوارد کمتر از ۱')}
 else if(a.tp==null)notes.push('بدون هدف');
 const edges=[];lv.hl.forEach(p=>edges.push(p));lv.zones.forEach(z=>{edges.push(z.p1,z.p2)});
 let entryDist=null;
 if(edges.length){entryDist=Math.min(...edges.map(p=>Math.abs(a.price-p)))/atr;if(entryDist<=0.3)score+=15;else notes.push('ورود دور از هر سطح/لبه‌ی ناحیه ('+entryDist.toFixed(1)+' ATR)')}
 else notes.push('هیچ سطحی برای مقایسه‌ی محل ورود ترسیم نشده');
 const back=Math.max(0,a.i-5),mv=(c[a.i][4]-c[back][4])/atr;
 if(a.i-back>=3&&(buy?mv>1.5:mv<-1.5)){score-=10;notes.push('ورود تعقیبی: قیمت ۵ کندل قبل '+Math.abs(mv).toFixed(1)+' ATR در همین جهت رفته')}
 if(a.tp!=null){const lo=Math.min(a.price,a.tp),hi=Math.max(a.price,a.tp);
  const mid=edges.filter(p=>p>lo&&p<hi&&Math.abs(p-a.price)>0.3*atr&&Math.abs(p-a.tp)>0.3*atr);
  if(mid.length){score-=10;notes.push('سطح/لبه‌ی ترسیم‌شده بین ورود و هدف قرار دارد ('+f2(mid[0])+')')}}
 let outcome='باز';if(a.sl!=null||a.tp!=null){for(let j=a.i+1;j<n;j++){
  const hitSl=a.sl!=null&&(buy?c[j][3]<=a.sl:c[j][2]>=a.sl),hitTp=a.tp!=null&&(buy?c[j][2]>=a.tp:c[j][3]<=a.tp);
  if(hitSl){outcome='حد ضرر';break}if(hitTp){outcome='هدف';break}}}
 score=clamp(score,0,100);
 return{type:'signal',label:a.label||'',ref:(buy?'BUY ':'SELL ')+f2(a.price),score,grade:grade(score),
  detail:'ساختار سیگنال'+(rr!=null?' · R:R='+rr.toFixed(1):'')+(notes.length?' · '+notes.join('، '):'')+' · نتیجه در ادامه‌ی همین داده (گذشته‌نگر، نه مدرک): '+outcome,extra:{rr,outcome,entryDist}}}
X.assess=function(actions,snap){const c=snap.candles,atr=atrOf(c),items=[];
 const lv={hl:actions.filter(a=>a.type==='hline').map(a=>a.price),zones:actions.filter(a=>a.type==='zone').map(a=>({p1:a.p1,p2:a.p2}))};
 for(const a of actions){if(a.type==='hline')items.push(assessLevel(a,c,atr));else if(a.type==='trend')items.push(assessTrend(a,c,atr));else if(a.type==='zone')items.push(assessZone(a,c,atr));else if(a.type==='signal')items.push(assessSignal(a,c,atr,lv))}
 const notes=[],hl=actions.filter(a=>a.type==='hline').map(a=>a.price).sort((p,q)=>p-q);
 if(hl.length>=4){const gaps=[];for(let i=1;i<hl.length;i++)gaps.push(hl[i]-hl[i-1]);const m=gaps.reduce((s,x)=>s+x,0)/gaps.length;const sd=Math.sqrt(gaps.reduce((s,x)=>s+(x-m)*(x-m),0)/gaps.length);
  if(m>0&&sd/m<0.12)notes.push('فاصله‌ی سطوح تقریباً یکنواخت است؛ احتمال ساختگی بودن')}
 for(let i=1;i<hl.length;i++)if(hl[i]-hl[i-1]<0.5*atr){notes.push('دو سطح خیلی به هم نزدیک‌اند ('+f2(hl[i-1])+' و '+f2(hl[i])+')');break}
 for(const z of actions.filter(a=>a.type==='zone')){const hit=actions.find(a=>a.type==='hline'&&Math.min(Math.abs(a.price-z.p1),Math.abs(a.price-z.p2))<=0.25*atr);
  if(hit){notes.push('سطح '+(hit.label?'«'+String(hit.label).replace(/\s*\[[ABCD]\]$/,'')+'» ':'')+f2(hit.price)+' روی لبه‌ی ناحیه است؛ هم‌پوشانی (تکراری)');break}}
 if(hl.length>=3){const last=c[c.length-1][4];if(hl.every(p=>p>last))notes.push('همه‌ی سطوح بالای قیمت فعلی‌اند');else if(hl.every(p=>p<last))notes.push('همه‌ی سطوح پایین قیمت فعلی‌اند')}
 if(hl.length>8)notes.push('تعداد سطوح زیاد است');
 const lvItems=items.filter(x=>x.type!=='signal'),sgItems=items.filter(x=>x.type==='signal');
 const mean=a=>a.length?Math.round(a.reduce((s,x)=>s+x.score,0)/a.length):null;
 const overall=mean(lvItems),sigScore=mean(sgItems);
 return{atr,items,notes,overall,grade:overall==null?null:grade(overall),signal:sigScore==null?null:{score:sigScore,grade:grade(sigScore)}}};
X.NOSIG=/(سیگنال[^.\n]{0,60}(صادر\s*نمی|نداریم|ندارد|نمی\s*شود|نمی‌شود|نیست)|بدون\s*سیگنال|no\s+(active\s+)?signal)/i;
X.conflict=function(res){if(!res||!Array.isArray(res.actions)||!res.actions.some(a=>a.type==='signal'))return false;
 return res.decision==='none'||(res.decision==null&&X.NOSIG.test(String(res.message||'')))};
X.format=function(as){if(!as||!as.items.length)return'';
 const head=as.overall!=null?'کل (سطوح، خطوط و نواحی؛ بدون سیگنال): '+as.overall+'/100 ('+as.grade+')':'فقط سیگنال ترسیم شده؛ نمره‌ی کل ندارد';
 const L=['📊 سنجش عینی از روی داده‌ی همین چارت — '+head];
 if(as.signal)L.push('ساختار سیگنال (جدا از نمره‌ی کل، نه معیار درستی): '+as.signal.score+'/100 ('+as.signal.grade+')');
 const nm={hline:'سطح',trend:'خط روند',zone:'ناحیه',signal:'سیگنال'};
 as.items.slice(0,14).forEach(it=>L.push('• '+nm[it.type]+(it.label?' «'+it.label+'»':'')+' '+it.ref+' ← '+it.grade+' ('+it.score+'): '+it.detail));
 if(as.items.length>14)L.push('… و '+(as.items.length-14)+' مورد دیگر');
 as.notes.forEach(n=>L.push('⚠ '+n));L.push('این سنجش فقط تطابق با رفتار گذشته است، نه پیش‌بینی.');return L.join('\n')};
X.annotate=function(actions,as){let k=0;for(const a of actions){if(['hline','trend','zone','signal'].includes(a.type)){const it=as.items[k++];if(it)a.label=((a.label||'')+' ['+it.grade+']').trim()}}};
X.install=function(A){if(!A||A.__assess)return false;const orig=A.ask;
 A.ask=async function(o){const host=o.host,own=Object.prototype.hasOwnProperty.call(host,'getSnapshot'),hs=host.getSnapshot;let cap=null;
  if(Array.isArray(o.history))for(const m of o.history){if(m&&m.role==='assistant'&&typeof m.content==='string'){const k=m.content.indexOf('\n\n📊');if(k>=0)m.content=m.content.slice(0,k)}}
  host.getSnapshot=function(){cap=hs.apply(this,arguments);return cap};let res;
  try{res=await orig.apply(this,arguments)}finally{if(own)host.getSnapshot=hs;else delete host.getSnapshot}
  try{if(cap&&cap.candles&&res.actions&&res.actions.length){const as=X.assess(res.actions,cap);
    if(X.conflict(res)){as.conflict=true;as.notes.unshift('تناقض: متن پاسخ می‌گوید سیگنالی نیست، اما سیگنال ترسیم شده؛ سیگنال را معتبر ندانید');(res.warnings=res.warnings||[]).push('تناقض بین متن و سیگنال ترسیم‌شده')}
    res.assessment=as;X.annotate(res.actions,as);if(as.items.length)res.message=((res.message||'')+'\n\n'+X.format(as)).trim()}}
  catch(e){(res.warnings=res.warnings||[]).push('سنجش کیفیت ناموفق: '+e.message)}
  return res};A.__assess=true;return true};
root.AIAssess=X;if(typeof module!=='undefined'&&module.exports)module.exports=X;
if(root.AIA)X.install(root.AIA);
})(typeof window!=='undefined'?window:globalThis);
