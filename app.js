const CFG={fee:0.0004,slip:0.0001,slMult:1.5,tpMult:3,adxMin:20,volMult:1.2,maxBars:48,history:5000,minTrades:30,minPF:1.2};
const TFS=['1m','5m','15m','1h','4h','1d'];
const TFSEC={'1m':60,'5m':300,'15m':900,'1h':3600,'4h':14400,'1d':86400};
const HTFMAP={'1m':'15m','5m':'1h','15m':'4h','1h':'4h','4h':'1d','1d':'1d'};
const $=id=>document.getElementById(id);

let mode='-',lastPrice='-',lastTime='-',lastErr='';
function render(){
  $('status').textContent=`${mode} | ${D.length} candles | ${lastPrice} | upd ${lastTime}`+(lastErr?` | err: ${lastErr}`:'');
}
function stamp(p,m){lastPrice=p;mode=m;lastTime=new Date().toLocaleTimeString('en-GB');render();}
window.addEventListener('error',e=>{
  if(e.message&&e.message.indexOf('ResizeObserver')>-1){e.stopImmediatePropagation();return;}
  lastErr='JS '+e.message+' L'+e.lineno;render();
});

const LIBS=[
  'https://unpkg.com/lightweight-charts@4.1.1/dist/lightweight-charts.standalone.production.js',
  'https://cdn.jsdelivr.net/npm/lightweight-charts@4.1.1/dist/lightweight-charts.standalone.production.js',
  'https://cdnjs.cloudflare.com/ajax/libs/lightweight-charts/4.1.1/lightweight-charts.standalone.production.js'
];
function loadScript(u){
  return new Promise((res,rej)=>{
    const s=document.createElement('script');
    s.src=u;s.onload=res;s.onerror=()=>rej();
    document.head.appendChild(s);
  });
}
async function loadLib(){
  for(const u of LIBS){
    try{await loadScript(u);if(window.LightweightCharts)return true;}catch(e){}
  }
  return false;
}

let sym='BTCUSDT',tf='5m',src=null,ws=null,timer=null,gen=0,lastWs=0,lastBarTime=0,firstView=true;
let D=[],H=[],chart,chart2,candles,vol,e21S,e50S,e200S,rsiS,syncing=false;

/* ---------- data ---------- */
async function getJson(url){
  const sep=url.indexOf('?')>-1?'&':'?';
  const r=await fetch(url+sep+'_='+Date.now(),{cache:'no-store'});
  return r.json();
}
async function bin(base,s,t,n,end){
  const rows=await getJson(`${base}/api/v3/klines?symbol=${s}&interval=${t}&limit=${n}`+(end?`&endTime=${end}`:''));
  if(!Array.isArray(rows))throw new Error('bad');
  return rows.map(x=>({time:Math.floor(x[0]/1000),open:+x[1],high:+x[2],low:+x[3],close:+x[4],volume:+x[5]}));
}
const SOURCES=[
  {name:'Binance',per:1000,get:(s,t,n,e)=>bin('https://api.binance.com',s,t,n,e)},
  {name:'Binance-Data',per:1000,get:(s,t,n,e)=>bin('https://data-api.binance.vision',s,t,n,e)},
  {name:'Bybit',per:1000,get:async(s,t,n,e)=>{
    const m={'1m':'1','5m':'5','15m':'15','1h':'60','4h':'240','1d':'D'};
    const j=await getJson(`https://api.bybit.com/v5/market/kline?category=spot&symbol=${s}&interval=${m[t]}&limit=${n}`+(e?`&end=${e}`:''));
    if(!j.result||!j.result.list)throw new Error('bad');
    return j.result.list.map(x=>({time:Math.floor(+x[0]/1000),open:+x[1],high:+x[2],low:+x[3],close:+x[4],volume:+x[5]})).reverse();
  }},
  {name:'OKX',per:300,get:async(s,t,n,e)=>{
    const m={'1m':'1m','5m':'5m','15m':'15m','1h':'1H','4h':'4H','1d':'1D'};
    const j=await getJson(`https://www.okx.com/api/v5/market/candles?instId=${s.replace('USDT','-USDT')}&bar=${m[t]}&limit=${Math.min(n,300)}`+(e?`&after=${e}`:''));
    if(!j.data)throw new Error('bad');
    return j.data.map(x=>({time:Math.floor(+x[0]/1000),open:+x[1],high:+x[2],low:+x[3],close:+x[4],volume:+x[5]})).reverse();
  }}
];

async function history(source,s,t,target){
  let all=[],end=null,guard=0;
  while(all.length<target&&guard++<14){
    let page;
    try{page=await source.get(s,t,source.per,end);}
    catch(e){if(!all.length)throw e;break;}
    if(!page||!page.length)break;
    all=page.concat(all);
    const oldest=page[0].time*1000;
    const nextEnd=source.name==='OKX'?oldest:oldest-1;
    if(end!==null&&nextEnd>=end)break;
    end=nextEnd;
    if(page.length<source.per*0.5)break;
  }
  const m=new Map();all.forEach(x=>m.set(x.time,x));
  return [...m.values()].sort((a,b)=>a.time-b.time);
}

/* ---------- indicators ---------- */
function emaArr(v,p){
  const out=new Array(v.length).fill(NaN),k=2/(p+1);
  if(v.length<p)return out;
  let prev=0;for(let i=0;i<p;i++)prev+=v[i];prev/=p;out[p-1]=prev;
  for(let i=p;i<v.length;i++){prev=v[i]*k+prev*(1-k);out[i]=prev;}
  return out;
}
function rma(a,p){
  const out=new Array(a.length).fill(NaN);
  let sum=0,cnt=0,prev=NaN;
  for(let i=0;i<a.length;i++){
    const v=a[i];if(isNaN(v))continue;
    if(isNaN(prev)){sum+=v;cnt++;if(cnt===p){prev=sum/p;out[i]=prev;}}
    else{prev=(prev*(p-1)+v)/p;out[i]=prev;}
  }
  return out;
}
function smaArr(v,p){
  const out=new Array(v.length).fill(NaN);let s=0;
  for(let i=0;i<v.length;i++){s+=v[i];if(i>=p)s-=v[i-p];if(i>=p-1)out[i]=s/p;}
  return out;
}
function rsiCalc(c,p){
  const g=[NaN],l=[NaN];
  for(let i=1;i<c.length;i++){const d=c[i]-c[i-1];g.push(d>0?d:0);l.push(d<0?-d:0);}
  const ag=rma(g,p),al=rma(l,p);
  return c.map((_,i)=>isNaN(ag[i])||isNaN(al[i])?NaN:(al[i]===0?100:100-100/(1+ag[i]/al[i])));
}
function adxCalc(X,p){
  const tr=[],pdm=[],mdm=[];
  for(let i=0;i<X.length;i++){
    if(i===0){tr.push(X[i].high-X[i].low);pdm.push(NaN);mdm.push(NaN);continue;}
    const h=X[i].high,l=X[i].low,pc=X[i-1].close;
    tr.push(Math.max(h-l,Math.abs(h-pc),Math.abs(l-pc)));
    const up=h-X[i-1].high,dn=X[i-1].low-l;
    pdm.push(up>dn&&up>0?up:0);mdm.push(dn>up&&dn>0?dn:0);
  }
  const atr=rma(tr,p),sp=rma(pdm,p),sm=rma(mdm,p);
  const trs=rma(tr.map((v,i)=>i===0?NaN:v),p);
  const diP=sp.map((v,i)=>isNaN(v)||isNaN(trs[i])?NaN:100*v/trs[i]);
  const diM=sm.map((v,i)=>isNaN(v)||isNaN(trs[i])?NaN:100*v/trs[i]);
  const dx=diP.map((v,i)=>isNaN(v)||isNaN(diM[i])||(v+diM[i])===0?NaN:100*Math.abs(v-diM[i])/(v+diM[i]));
  return {atr,diP,diM,adx:rma(dx,p)};
}

/* ---------- strategy ---------- */
function sigAt(i,S){
  if(i<210)return 0;
  const c=D[i].close,l=D[i].low,h=D[i].high,v=D[i].volume;
  const e21=S.e21[i],e50=S.e50[i],e200=S.e200[i],r=S.rsi[i],rp=S.rsi[i-1],a=S.adx[i],va=S.va[i];
  if([e21,e50,e200,r,rp,a,va,S.atr[i],S.diP[i],S.diM[i]].some(isNaN))return 0;
  if(a<CFG.adxMin||v<va*CFG.volMult)return 0;
  let mn=100,mx=0;
  for(let k=i-4;k<=i;k++){mn=Math.min(mn,S.rsi[k]);mx=Math.max(mx,S.rsi[k]);}
  if(S.hb[i]&&c>e200&&e21>e50&&e50>e200&&S.diP[i]>S.diM[i]&&l<=e21&&c>e21&&r>rp&&mn<=45&&r<65)return 1;
  if(S.hs[i]&&c<e200&&e21<e50&&e50<e200&&S.diM[i]>S.diP[i]&&h>=e21&&c<e21&&r<rp&&mx>=55&&r>35)return -1;
  return 0;
}
function backtest(S,nClosed){
  const T=[];let i=210;
  while(i<nClosed-2){
    const d=sigAt(i,S);
    if(!d){i++;continue;}
    const ep=D[i+1].open*(1+d*CFG.slip);
    const sd=CFG.slMult*S.atr[i];
    const sl=ep-d*sd,tp=ep+d*CFG.tpMult*S.atr[i];
    let exit=null,j=i+1;
    for(;j<nClosed&&j<=i+CFG.maxBars;j++){
      const b=D[j];
      const hitS=d>0?b.low<=sl:b.high>=sl;
      const hitT=d>0?b.high>=tp:b.low<=tp;
      if(hitS){exit=sl;break;}
      if(hitT){exit=tp;break;}
      if(j===i+CFG.maxBars){exit=b.close;break;}
    }
    if(exit===null)break;
    const xp=exit*(1-d*CFG.slip);
    const R=(d*(xp-ep)/ep-2*CFG.fee)/(sd/ep);
    T.push({i,j,d,R});
    i=j+1;
  }
  return T;
}
function stats(T){
  const n=T.length;
  if(!n)return{n:0,wr:0,pf:0,exp:0,dd:0,tot:0};
  let w=0,gw=0,gl=0,eq=0,pk=0,dd=0;
  T.forEach(t=>{
    if(t.R>0){w++;gw+=t.R;}else gl+=-t.R;
    eq+=t.R;pk=Math.max(pk,eq);dd=Math.max(dd,pk-eq);
  });
  return{n,wr:w/n*100,pf:gl>0?gw/gl:(gw>0?99:0),exp:eq/n,dd,tot:eq};
}
const f2=x=>x.toFixed(2);
const fmt=(n,s)=>`${n}: trades ${s.n} | win ${s.wr.toFixed(0)}% | PF ${f2(s.pf)} | exp ${f2(s.exp)}R | maxDD ${f2(s.dd)}R | total ${f2(s.tot)}R`;

/* ---------- analysis ---------- */
function setStats(t,color){
  $('stats').textContent=t;$('stats').style.color=color||'#c9d1d9';fitSoon();
}
function analyze(){
  const n=D.length;
  if(n<260){setStats('Not enough candles ('+n+') for analysis.','#f0b429');return;}
  const nClosed=n-1;
  const C=D.map(x=>x.close);
  const S={};
  S.e21=emaArr(C,21);S.e50=emaArr(C,50);S.e200=emaArr(C,200);
  S.rsi=rsiCalc(C,14);
  const A=adxCalc(D,14);S.atr=A.atr;S.adx=A.adx;S.diP=A.diP;S.diM=A.diM;
  S.va=smaArr(D.map(x=>x.volume),20);

  let htfNote='HTF filter ON ('+HTFMAP[tf]+')';
  S.hb=new Array(n).fill(true);S.hs=new Array(n).fill(true);
  if(H.length>60){
    const hE=emaArr(H.map(x=>x.close),50),hd=TFSEC[HTFMAP[tf]];
    let j=-1;
    for(let i=0;i<n;i++){
      while(j+1<H.length&&H[j+1].time+hd<=D[i].time)j++;
      if(j<0||isNaN(hE[j])){S.hb[i]=false;S.hs[i]=false;}
      else{S.hb[i]=H[j].close>hE[j];S.hs[i]=H[j].close<hE[j];}
    }
  }else htfNote='HTF filter OFF (no data)';

  const rng=firstView?null:chart.timeScale().getVisibleLogicalRange();
  const line=a=>a.map((v,i)=>isNaN(v)?null:{time:D[i].time,value:v}).filter(Boolean);
  e21S.setData(line(S.e21));e50S.setData(line(S.e50));e200S.setData(line(S.e200));
  rsiS.setData(D.map((x,i)=>isNaN(S.rsi[i])?{time:x.time}:{time:x.time,value:S.rsi[i]}));

  const T=backtest(S,nClosed);
  const split=Math.floor(nClosed*0.7);
  const all=stats(T),IS=stats(T.filter(t=>t.i<split)),OOS=stats(T.filter(t=>t.i>=split));
  let reason='';
  if(all.n<CFG.minTrades)reason='too few trades ('+all.n+' < '+CFG.minTrades+')';
  else if(all.pf<CFG.minPF)reason='profit factor '+f2(all.pf)+' < '+CFG.minPF;
  else if(all.exp<=0)reason='expectancy not positive';
  else if(OOS.n<5)reason='too few out-of-sample trades';
  else if(OOS.pf<1)reason='fails out-of-sample test (PF '+f2(OOS.pf)+')';
  const pass=reason==='';

  if(pass){
    candles.setMarkers(T.map(t=>({time:D[t.i].time,position:t.d>0?'belowBar':'aboveBar',color:t.d>0?'#26a69a':'#ef5350',shape:t.d>0?'arrowUp':'arrowDown',text:t.d>0?'L':'S'})));
  }else candles.setMarkers([]);

  let txt=`${sym} ${tf} | ${htfNote} | fee ${(CFG.fee*100).toFixed(2)}%/side, slip ${(CFG.slip*100).toFixed(2)}%/side | SL ${CFG.slMult}ATR TP ${CFG.tpMult}ATR\n`;
  txt+=fmt('ALL',all)+'\n'+fmt('IN-SAMPLE 70%',IS)+'\n'+fmt('OUT-OF-SAMPLE 30%',OOS)+'\n';
  let color;
  if(pass){
    txt+='GATE: PASS - signals shown on chart (L=long, S=short).';
    const last=nClosed-1,d=sigAt(last,S);
    if(d){
      const sd=CFG.slMult*S.atr[last],c=D[last].close;
      txt+=`\nLATEST SIGNAL: ${d>0?'LONG':'SHORT'} on closed bar | ref ${c.toFixed(2)} | SL ${(c-d*sd).toFixed(2)} | TP ${(c+d*CFG.tpMult*S.atr[last]).toFixed(2)}`;
    }else txt+='\nNo signal on the latest closed bar.';
    color='#26a69a';
  }else{
    txt+='GATE: NO EDGE - signals hidden. Reason: '+reason+'. Try another symbol or timeframe.';
    color='#ef9a9a';
  }
  setStats(txt,color);

  if(firstView){
    chart.timeScale().setVisibleLogicalRange({from:n-160,to:n+8});
    firstView=false;
  }else if(rng)chart.timeScale().setVisibleLogicalRange(rng);
}

/* ---------- live ---------- */
const volColor=(o,c)=>c>=o?'#26a69a66':'#ef535066';
function push(c){
  if(c.time<lastBarTime)return;
  const newBar=c.time>lastBarTime;
  lastBarTime=c.time;
  candles.update({time:c.time,open:c.open,high:c.high,low:c.low,close:c.close});
  vol.update({time:c.time,value:c.volume,color:volColor(c.open,c.close)});
  if(newBar){D.push(c);analyze();}
  else D[D.length-1]=c;
}
function stopLive(){
  if(ws){ws.onopen=null;ws.onmessage=null;ws.onclose=null;ws.onerror=null;try{ws.close();}catch(e){}ws=null;}
  if(timer){clearInterval(timer);timer=null;}
}
function startPolling(mySrc,myGen){
  timer=setInterval(async()=>{
    if(myGen!==gen)return;
    if(Date.now()-lastWs<5000)return;
    try{
      const x=await mySrc.get(sym,tf,3);
      if(myGen!==gen)return;
      x.sort((a,b)=>a.time-b.time).forEach(push);
      lastErr='';
      stamp(x[x.length-1].close,mySrc.name+' poll 2s');
    }catch(e){lastErr='poll fail';render();}
  },2000);
}
function startWS(myGen,idx){
  const s=sym.toLowerCase();
  const urls=[
    `wss://stream.binance.com:9443/ws/${s}@kline_${tf}`,
    `wss://stream.binance.com:443/ws/${s}@kline_${tf}`,
    `wss://data-stream.binance.vision/ws/${s}@kline_${tf}`
  ];
  if(idx>=urls.length||myGen!==gen)return;
  let sock;
  try{sock=new WebSocket(urls[idx]);}catch(e){startWS(myGen,idx+1);return;}
  ws=sock;let opened=false;
  const next=()=>{if(myGen!==gen||ws!==sock)return;ws=null;if(!opened)startWS(myGen,idx+1);};
  setTimeout(()=>{if(!opened&&ws===sock){try{sock.close();}catch(e){}next();}},4000);
  sock.onopen=()=>{opened=true;};
  sock.onmessage=e=>{
    if(myGen!==gen)return;
    const k=JSON.parse(e.data).k;
    const c={time:Math.floor(k.t/1000),open:+k.o,high:+k.h,low:+k.l,close:+k.c,volume:+k.v};
    lastWs=Date.now();push(c);stamp(c.close,'Binance ws live');
  };
  sock.onerror=next;sock.onclose=next;
}

async function load(){
  stopLive();
  const myGen=++gen;
  mode='Loading history';lastErr='';lastBarTime=0;firstView=true;render();
  setStats('Loading history and running backtest...','#f0b429');
  let d=null;
  for(const s of SOURCES){
    try{
      const x=await history(s,sym,tf,CFG.history);
      if(x&&x.length){d=x;src=s;break;}
    }catch(e){lastErr=s.name+' failed';}
  }
  if(myGen!==gen)return;
  if(!d){mode='No data';lastErr='No source responded. Try VPN on/off';render();setStats('No data.','#ef9a9a');return;}
  D=d;
  H=[];
  try{H=await history(src,sym,HTFMAP[tf],1000);}catch(e){H=[];}
  if(myGen!==gen)return;
  lastBarTime=D[D.length-1].time;
  candles.setData(D.map(({time,open,high,low,close})=>({time,open,high,low,close})));
  vol.setData(D.map(x=>({time:x.time,value:x.volume,color:volColor(x.open,x.close)})));
  analyze();
  stamp(D[D.length-1].close,src.name+' loaded');
  startPolling(src,myGen);
  if(src.name==='Binance')startWS(myGen,0);
}

/* ---------- layout ---------- */
function fit(){
  if(!chart)return;
  const w=Math.max(200,document.documentElement.clientWidth||360);
  const used=$('bar').offsetHeight+$('stats').offsetHeight+$('foot').offsetHeight+110+12;
  const h=Math.max(260,(window.innerHeight||600)-used);
  $('chart').style.height=h+'px';
  chart.resize(w,h);chart2.resize(w,110);
}
function fitSoon(){requestAnimationFrame(fit);setTimeout(fit,200);setTimeout(fit,800);}

(async()=>{
  if(!(await loadLib())){mode='Error';lastErr='Chart library failed to load';render();return;}
  const base={
    layout:{background:{color:'#0e1117'},textColor:'#c9d1d9'},
    grid:{vertLines:{color:'#1b2029'},horzLines:{color:'#1b2029'}},
    rightPriceScale:{borderColor:'#2a3140'}
  };
  chart=LightweightCharts.createChart($('chart'),{...base,width:document.documentElement.clientWidth||360,height:320,
    timeScale:{timeVisible:true,secondsVisible:false,rightOffset:5}});
  chart2=LightweightCharts.createChart($('rsi'),{...base,width:document.documentElement.clientWidth||360,height:110,
    timeScale:{visible:false,rightOffset:5}});
  candles=chart.addCandlestickSeries({upColor:'#26a69a',downColor:'#ef5350',borderVisible:false,wickUpColor:'#26a69a',wickDownColor:'#ef5350'});
  vol=chart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:''});
  vol.priceScale().applyOptions({scaleMargins:{top:0.8,bottom:0}});
  e21S=chart.addLineSeries({color:'#00bcd4',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  e50S=chart.addLineSeries({color:'#ffb300',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  e200S=chart.addLineSeries({color:'#ff5252',lineWidth:2,priceLineVisible:false,lastValueVisible:false});
  rsiS=chart2.addLineSeries({color:'#b39ddb',lineWidth:1,priceLineVisible:false});
  [30,70].forEach(p=>rsiS.createPriceLine({price:p,color:'#6b7280',lineWidth:1,lineStyle:2,axisLabelVisible:true,title:''}));

  chart.timeScale().subscribeVisibleLogicalRangeChange(r=>{
    if(!r||syncing)return;syncing=true;chart2.timeScale().setVisibleLogicalRange(r);syncing=false;
  });
  chart2.timeScale().subscribeVisibleLogicalRangeChange(r=>{
    if(!r||syncing)return;syncing=true;chart.timeScale().setVisibleLogicalRange(r);syncing=false;
  });

  window.addEventListener('resize',fitSoon);
  window.addEventListener('orientationchange',fitSoon);
  window.addEventListener('pageshow',fitSoon);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){fitSoon();load();}});

  const tfBox=$('tfs');
  TFS.forEach(t=>{
    const b=document.createElement('button');
    b.textContent=t;if(t===tf)b.className='on';
    b.onclick=()=>{tf=t;[...tfBox.children].forEach(x=>x.className='');b.className='on';load();};
    tfBox.appendChild(b);
  });
  $('sym').onchange=e=>{sym=e.target.value;load();};
  fitSoon();
  load();
})();
