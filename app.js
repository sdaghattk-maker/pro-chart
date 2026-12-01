const VER='v19';
const CFG={fee:0.0004,slip:0.0001,adxMin:20,volMult:1.2,history:20000,minTrades:30,minPF:1.2,don:40,regAdx:25,kn:{k:8,lb:2000,h:4,thr:1,kh:8,ka:8,kwin:60}};
const TFS=['1m','5m','15m','1h','4h','1d'];
const TFSEC={'1m':60,'5m':300,'15m':900,'1h':3600,'4h':14400,'1d':86400};
const HTFMAP={'1m':'15m','5m':'1h','15m':'4h','1h':'4h','4h':'1d','1d':'1d'};
const SCAN_SYMS=['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT'];
const SCAN_TFS={'15m':10000,'1h':15000,'4h':5000};
const $=id=>document.getElementById(id);

let mode='-',lastPrice='-',lastTime='-',lastErr='';
function render(){
  $('status').textContent=`${VER} | ${mode} | ${D.length} کندل | ${lastPrice} | ${lastTime}`+(lastErr?` | خطا: ${lastErr}`:'');
}
function stamp(p,m){lastPrice=p;mode=m;lastTime=new Date().toLocaleTimeString('en-GB');render();}
window.addEventListener('error',e=>{
  if(e.message&&e.message.indexOf('ResizeObserver')>-1){e.stopImmediatePropagation();return;}
  lastErr='JS '+e.message+' L'+e.lineno+':'+e.colno;render();
});
window.addEventListener('unhandledrejection',e=>{
  const r=e.reason;
  lastErr='PR '+(r&&r.message?r.message:String(r));render();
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

let sym='BTCUSDT',tf='5m',strat='trend',src=null,ws=null,timer=null,gen=0,lastWs=0,lastBarTime=0,firstView=true,loading=false;
let D=[],H=[],chart,chart2,candles,vol,e21S,e50S,e200S,rsiS,knnS,syncing=false;
let dhS,dlS,bbU,bbM,bbL,plines=[];
let KC={key:'',m:new Map()};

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

async function history(source,s,t,target,cb){
  let all=[],end=null,guard=0;
  const maxPages=Math.ceil(target/source.per)+3;
  while(all.length<target&&guard++<maxPages){
    let page;
    try{page=await source.get(s,t,source.per,end);}
    catch(e){if(!all.length)throw e;break;}
    if(!page||!page.length)break;
    all=page.concat(all);
    if(cb)cb(all.length);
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
function emaSafe(v,p){
  const s=v.findIndex(x=>!isNaN(x));
  const out=new Array(v.length).fill(NaN);
  if(s<0)return out;
  const e=emaArr(v.slice(s),p);
  for(let i=0;i<e.length;i++)out[s+i]=e[i];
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
function cciArr(X,p){
  const n=X.length,tp=X.map(x=>(x.high+x.low+x.close)/3),out=new Array(n).fill(NaN),m=smaArr(tp,p);
  for(let i=p-1;i<n;i++){
    let s=0;for(let k=i-p+1;k<=i;k++)s+=Math.abs(tp[k]-m[i]);
    const md=s/p;out[i]=md>0?(tp[i]-m[i])/(0.015*md):0;
  }
  return out;
}
function wtArr(X,n1,n2){
  const ap=X.map(x=>(x.high+x.low+x.close)/3),esa=emaSafe(ap,n1);
  const dd=emaSafe(ap.map((v,i)=>isNaN(esa[i])?NaN:Math.abs(v-esa[i])),n1);
  const ci=ap.map((v,i)=>isNaN(esa[i])||isNaN(dd[i])||dd[i]<=0?NaN:(v-esa[i])/(0.015*dd[i]));
  return emaSafe(ci,n2);
}
function kernelReg(C,h,a,win){
  const n=C.length,out=new Array(n).fill(NaN),w=[];
  for(let k=0;k<win;k++)w.push(Math.pow(1+(k*k)/(2*a*h*h),-a));
  let ws=0;for(let k=0;k<win;k++)ws+=w[k];
  for(let i=win-1;i<n;i++){
    let num=0;
    for(let k=0;k<win;k++)num+=w[k]*C[i-k];
    out[i]=num/ws;
  }
  return out;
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
  return {atr,diP,diM,adx:rma(dx,p),tr};
}

/* ---------- Lorentzian kNN ---------- */
function knnCompute(X,S,key){
  const n=X.length,K=CFG.kn.k,LB=CFG.kn.lb,Hh=CFG.kn.h,NF=5;
  const C=X.map(x=>x.close),r9=rsiCalc(C,9),cci=cciArr(X,20),wt=wtArr(X,10,11),ax20=adxCalc(X,20).adx;
  const F=new Float32Array(n*NF).fill(NaN);
  const cl=(v,a,b)=>Math.max(a,Math.min(b,v));
  for(let i=0;i<n;i++){
    if([S.rsi[i],r9[i],cci[i],wt[i],ax20[i]].some(isNaN))continue;
    const o=i*NF;
    F[o]=S.rsi[i]/100;
    F[o+1]=cl(wt[i],-100,100)/200+0.5;
    F[o+2]=cl(cci[i],-200,200)/400+0.5;
    F[o+3]=cl(ax20[i],0,60)/60;
    F[o+4]=r9[i]/100;
  }
  if(key&&KC.key!==key)KC={key,m:new Map()};
  const out=new Array(n).fill(NaN);
  for(let i=210;i<n;i++){
    const t=X[i].time;
    if(key&&i<n-1&&KC.m.has(t)){out[i]=KC.m.get(t);continue;}
    const o=i*NF;
    if(isNaN(F[o]))continue;
    const bd=new Array(K).fill(Infinity),bl=new Array(K).fill(0);
    const lo=Math.max(60,i-LB);
    for(let j=i-Hh;j>=lo;j-=Hh){
      const q=j*NF;
      if(isNaN(F[q]))continue;
      let d=0;
      for(let f=0;f<NF;f++)d+=Math.log1p(Math.abs(F[o+f]-F[q+f]));
      if(d<bd[K-1]){
        const y=C[j+Hh]>C[j]?1:(C[j+Hh]<C[j]?-1:0);
        let p=K-1;
        while(p>0&&bd[p-1]>d){bd[p]=bd[p-1];bl[p]=bl[p-1];p--;}
        bd[p]=d;bl[p]=y;
      }
    }
    let sc=0;for(let q=0;q<K;q++)sc+=bl[q];
    out[i]=sc;
    if(key&&i<n-1)KC.m.set(t,sc);
  }
  return out;
}
function knnSignals(X,S){
  const n=X.length,C=X.map(x=>x.close),T=CFG.kn.thr;
  const yh=kernelReg(C,CFG.kn.kh,CFG.kn.ka,CFG.kn.kwin);
  const tr=adxCalc(X,14).tr,atr10=rma(tr,10);
  const sig=new Array(n).fill(0),en=new Array(n).fill(0);
  for(let i=1;i<n;i++){
    const sc=S.knn[i];
    let s=sig[i-1];
    if(!isNaN(sc)){
      const ok=isFinite(atr10[i])&&tr[i]>atr10[i]&&!isNaN(S.adx[i])&&S.adx[i]>=CFG.adxMin;
      if(ok){if(sc>=T)s=1;else if(sc<=-T)s=-1;}
    }
    sig[i]=s;
    if(s!==sig[i-1]&&!isNaN(yh[i])&&!isNaN(yh[i-1])){
      if(s===1&&yh[i]>yh[i-1])en[i]=1;
      else if(s===-1&&yh[i]<yh[i-1])en[i]=-1;
    }
  }
  S.kEntry=en;S.kernel=yh;
}
function ensureKnn(X,S){
  if(S.knn)return;
  S.knn=knnCompute(X,S,S.cacheKey);
  knnSignals(X,S);
}

/* ---------- Turtle ---------- */
function exr(X,S,p){
  if(!S.exc)S.exc={};
  if(S.exc[p])return S.exc[p];
  const n=X.length,hi=new Array(n).fill(NaN),lo=new Array(n).fill(NaN);
  for(let i=p;i<n;i++){
    let h=-Infinity,l=Infinity;
    for(let k=i-p;k<i;k++){if(X[k].high>h)h=X[k].high;if(X[k].low<l)l=X[k].low;}
    hi[i]=h;lo[i]=l;
  }
  S.exc[p]={hi,lo};
  return S.exc[p];
}
function turtleRun(X,S,i,d,st,pyr,nClosed){
  const N=S.N20[i-1];
  const ex=exr(X,S,st.exitP),ent=exr(X,S,st.entryP);
  const lvl=d>0?ent.hi[i]:ent.lo[i];
  const e0=d>0?Math.max(X[i].open,lvl):Math.min(X[i].open,lvl);
  const sd=2*N;
  const units=[e0*(1+d*CFG.slip)];
  let last=e0,stop=e0-d*sd;
  const fin=(j,x)=>{
    const xp=x*(1-d*CFG.slip);let R=0;
    units.forEach(u=>{R+=(d*(xp-u)/u-2*CFG.fee)/(sd/u);});
    return {j,R,n:units.length};
  };
  for(let j=i+1;j<nClosed;j++){
    const b=X[j];
    const ch=d>0?ex.lo[j]:ex.hi[j];
    const lv=isNaN(ch)?stop:(d>0?Math.max(stop,ch):Math.min(stop,ch));
    if(d>0?b.low<=lv:b.high>=lv){
      return fin(j,d>0?Math.min(b.open,lv):Math.max(b.open,lv));
    }
    if(pyr){
      let added=false;
      while(units.length<4){
        const nx=last+d*0.5*N;
        if(d>0?b.high>=nx:b.low<=nx){
          const px=d>0?Math.max(b.open,nx):Math.min(b.open,nx);
          units.push(px*(1+d*CFG.slip));
          last=px;stop=px-d*sd;added=true;
        }else break;
      }
      if(added&&(d>0?b.low<=stop:b.high>=stop))return fin(j,stop);
    }
  }
  return null;
}
function backtestTurtle(X,S,nClosed,st){
  const T=[],ent=exr(X,S,st.entryP),big=st.failP?exr(X,S,st.failP):null;
  let i=Math.max(210,(st.failP||0)+2),lastWin=false;
  while(i<nClosed-1){
    if(!(S.N20[i-1]>0)){i++;continue;}
    const b=X[i];
    let d=0;
    if(b.high>ent.hi[i])d=1;
    else if(b.low<ent.lo[i])d=-1;
    if(!d){i++;continue;}
    let take=true;
    if(st.skipWin&&lastWin){
      take=false;
      if(big){
        const f=d>0?b.high>big.hi[i]:b.low<big.lo[i];
        if(f)take=true;
      }
    }
    const r=turtleRun(X,S,i,d,st,take,nClosed);
    if(!r)break;
    lastWin=r.R>0;
    if(take)T.push({i,j:r.j,d,R:r.R});
    i=r.j+1;
  }
  return T;
}
const mkSigT=p=>(X,i,S)=>{
  const e=exr(X,S,p);
  if(i<p+1||isNaN(e.hi[i]))return 0;
  if(X[i].high>e.hi[i])return 1;
  if(X[i].low<e.lo[i])return -1;
  return 0;
};
const sigT1=mkSigT(20),sigT2=mkSigT(55);

/* ---------- strategies ---------- */
function mkS(X,Hx,tfx,key){
  const n=X.length,C=X.map(x=>x.close),S={};
  S.cacheKey=key||null;S.knn=null;S.kEntry=null;S.kernel=null;S.exc=null;
  S.e21=emaArr(C,21);S.e50=emaArr(C,50);S.e200=emaArr(C,200);
  S.rsi=rsiCalc(C,14);
  const A=adxCalc(X,14);S.atr=A.atr;S.adx=A.adx;S.diP=A.diP;S.diM=A.diM;
  S.N20=rma(A.tr,20);
  S.va=smaArr(X.map(x=>x.volume),20);
  S.atrMa=smaArr(S.atr.map(v=>isNaN(v)?0:v),50);
  S.sma20=smaArr(C,20);
  S.sd20=new Array(n).fill(NaN);
  for(let i=19;i<n;i++){
    const m=S.sma20[i];let q=0;
    for(let k=i-19;k<=i;k++)q+=(C[k]-m)*(C[k]-m);
    S.sd20[i]=Math.sqrt(q/20);
  }
  S.dh=new Array(n).fill(NaN);S.dl=new Array(n).fill(NaN);
  for(let i=CFG.don;i<n;i++){
    let hh=-Infinity,ll=Infinity;
    for(let k=i-CFG.don;k<i;k++){hh=Math.max(hh,X[k].high);ll=Math.min(ll,X[k].low);}
    S.dh[i]=hh;S.dl[i]=ll;
  }
  S.vw=new Array(n).fill(NaN);S.vsd=new Array(n).fill(NaN);S.vcnt=new Array(n).fill(0);
  S.vwOk=TFSEC[tfx]<=3600;
  {
    let day=-1,sv=0,sp=0,sq=0,cnt=0;
    for(let i=0;i<n;i++){
      const dd=Math.floor(X[i].time/86400);
      if(dd!==day){day=dd;sv=0;sp=0;sq=0;cnt=0;}
      const tp=(X[i].high+X[i].low+X[i].close)/3,v=X[i].volume;
      sv+=v;sp+=v*tp;sq+=v*tp*tp;cnt++;
      S.vcnt[i]=cnt;
      if(sv>0){const m=sp/sv;S.vw[i]=m;S.vsd[i]=Math.sqrt(Math.max(0,sq/sv-m*m));}
    }
  }
  S.lh=new Array(n).fill(-1);S.ll=new Array(n).fill(-1);
  {
    let ch=-1,cl=-1;const N=5;
    for(let i=0;i<n;i++){
      const j=i-N;
      if(j>=N){
        let isH=true,isL=true;
        for(let k=j-N;k<=j+N;k++){
          if(X[k].high>X[j].high)isH=false;
          if(X[k].low<X[j].low)isL=false;
        }
        if(isH)ch=j;
        if(isL)cl=j;
      }
      S.lh[i]=ch;S.ll[i]=cl;
    }
  }
  S.hb=new Array(n).fill(true);S.hs=new Array(n).fill(true);
  S.htfOn=Hx.length>60;
  if(S.htfOn){
    const hE=emaArr(Hx.map(x=>x.close),50),hd=TFSEC[HTFMAP[tfx]];
    let j=-1;
    for(let i=0;i<n;i++){
      while(j+1<Hx.length&&Hx[j+1].time+hd<=X[i].time)j++;
      if(j<0||isNaN(hE[j])){S.hb[i]=false;S.hs[i]=false;}
      else{S.hb[i]=Hx[j].close>hE[j];S.hs[i]=Hx[j].close<hE[j];}
    }
  }
  return S;
}
function sigTrend(X,i,S){
  if(i<210)return 0;
  const c=X[i].close,l=X[i].low,h=X[i].high,v=X[i].volume;
  const e21=S.e21[i],e50=S.e50[i],e200=S.e200[i],r=S.rsi[i],rp=S.rsi[i-1],a=S.adx[i],va=S.va[i];
  if([e21,e50,e200,r,rp,a,va,S.atr[i],S.diP[i],S.diM[i]].some(isNaN))return 0;
  if(a<CFG.adxMin||v<va*CFG.volMult)return 0;
  let mn=100,mx=0;
  for(let k=i-4;k<=i;k++){mn=Math.min(mn,S.rsi[k]);mx=Math.max(mx,S.rsi[k]);}
  if(S.hb[i]&&c>e200&&e21>e50&&e50>e200&&S.diP[i]>S.diM[i]&&l<=e21&&c>e21&&r>rp&&mn<=45&&r<65)return 1;
  if(S.hs[i]&&c<e200&&e21<e50&&e50<e200&&S.diM[i]>S.diP[i]&&h>=e21&&c<e21&&r<rp&&mx>=55&&r>35)return -1;
  return 0;
}
function sigDon(X,i,S){
  if(i<210)return 0;
  const c=X[i].close,e200=S.e200[i];
  if([S.dh[i],S.dh[i-1],e200,S.atr[i]].some(isNaN))return 0;
  const pc=X[i-1].close;
  if(c>S.dh[i]&&pc<=S.dh[i-1]&&S.hb[i]&&c>e200)return 1;
  if(c<S.dl[i]&&pc>=S.dl[i-1]&&S.hs[i]&&c<e200)return -1;
  return 0;
}
function sigRegime(X,i,S){
  const d=sigDon(X,i,S);
  if(!d)return 0;
  if(isNaN(S.adx[i])||S.adx[i]<CFG.regAdx||S.atr[i]<=S.atrMa[i])return 0;
  return d;
}
function sigMean(X,i,S){
  if(i<210)return 0;
  const c=X[i].close,m=S.sma20[i],s=S.sd20[i],r=S.rsi[i],a=S.adx[i];
  if([m,s,r,a,S.atr[i]].some(isNaN)||a>=25)return 0;
  if(c<m-2*s&&r<30)return 1;
  if(c>m+2*s&&r>70)return -1;
  return 0;
}
function sigVwap(X,i,S){
  if(i<210||!S.vwOk||S.vcnt[i]<8)return 0;
  const c=X[i].close,m=S.vw[i],s=S.vsd[i],a=S.adx[i];
  if([m,s,a,S.atr[i]].some(isNaN)||s<=0||a>=25)return 0;
  if(c<m-2*s)return 1;
  if(c>m+2*s)return -1;
  return 0;
}
function sigKNN(X,i,S){
  if(i<211||!S.kEntry||isNaN(S.atr[i]))return 0;
  return S.kEntry[i];
}

function legAt(X,i,S){
  const a=S.lh[i],b=S.ll[i];
  if(a<0||b<0||a===b||isNaN(S.atr[i]))return null;
  const SH=X[a].high,SL=X[b].low,Rg=SH-SL;
  if(Rg<2*S.atr[i]||Rg>10*S.atr[i]||i-Math.max(a,b)>100)return null;
  return {up:b<a,SH,SL,Rg,from:Math.max(a,b)};
}
function legLevel(g,k){return g.up?g.SH+k*g.Rg:g.SL-k*g.Rg;}
function ictSD(X,i,S){
  if(i<210)return null;
  const g=legAt(X,i,S);
  if(!g)return null;
  const d=g.up?-1:1;
  const E=legLevel(g,2.5),sl=legLevel(g,3),tp=legLevel(g,1);
  const b=X[i];
  if(!(d>0?b.low<=E:b.high>=E))return null;
  for(let k=g.from+1;k<i;k++){
    if(d>0?X[k].low<=E:X[k].high>=E)return null;
  }
  const entry=d>0?Math.min(E,b.open):Math.max(E,b.open);
  if(d*(entry-sl)<=0)return null;
  return {d,entry,sl,tp};
}
function sigICT(X,i,S){const r=ictSD(X,i,S);return r?r.d:0;}

const STRATS={
  trend:{name:'پولبک روند (قبلی)',sig:sigTrend,slM:1.5,tpM:3,maxBars:48,desc:'حد ضرر ۱.۵×ATR، هدف ۳×ATR'},
  donchian:{name:'شکست کانال + دنباله‌دار',sig:sigDon,slM:3,trail:3,maxBars:200,desc:'ورود با شکست سقف/کف ۴۰ کندل، حد ضرر دنباله‌دار ۳×ATR'},
  meanrev:{name:'بازگشت به میانگین',sig:sigMean,slM:2,mid:true,maxBars:24,desc:'ورود بیرون باند بولینگر و RSI حدی، هدف میانگین ۲۰، حد ضرر ۲×ATR'},
  regime:{name:'شکست کانال + فیلتر رژیم',sig:sigRegime,slM:3,trail:3,maxBars:200,desc:'مثل شکست کانال ولی فقط با ADX بالای ۲۵ و نوسان در حال رشد'},
  vwapsd:{name:'بازگشت به VWAP (باند ۲σ)',sig:sigVwap,slM:2,mid:true,midKey:'vw',maxBars:24,desc:'فقط ۱۵ دقیقه و ۱ ساعته. ورود خلاف حرکت بیرون باند ۲σ از VWAP روزانه با ADX زیر ۲۵، هدف VWAP، حد ضرر ۲×ATR'},
  icsd:{name:'فیبوناچی SD (سطح ۲.۵-)',sig:sigICT,limit:true,slM:1,maxBars:48,desc:'ورود لیمیت خلاف جهت پای آخر در ۲.۵ برابر طول پا بیرون از انتهایش، حد ضرر سطح ۳، هدف سطح ۱، فقط اولین برخورد'},
  knn:{name:'kNN لورنتسی (یادگیری ماشین)',sig:sigKNN,needKnn:true,slM:1.5,maxBars:4,desc:'۵ ویژگی (RSI14، WaveTrend، CCI، ADX20، RSI9). ۸ همسایه از ۲۰۰۰ کندل گذشته با فاصله‌ی لورنتسی، رأی جهت ۴ کندل بعد. فیلتر نوسان و ADX و کرنل Nadaraya-Watson. ورود هنگام تغییر وضعیت، خروج بعد از ۴ کندل یا حد ضرر ۱.۵×ATR'},
  turtle1:{name:'Turtle سیستم ۱ (۲۰/۱۰) کامل',sig:sigT1,turtle:true,entryP:20,exitP:10,failP:55,skipWin:true,slM:2,maxBars:0,desc:'ورود با شکست ۲۰ کندل، خروج با شکست ۱۰ کندل مقابل، حد ضرر ۲N، افزودن واحد هر ۰.۵N تا ۴ واحد. بعد از یک شکست سودده، شکست بعدی رد می‌شود مگر کانال ۵۵ هم بشکند. R جمع همه‌ی واحدهاست'},
  turtle2:{name:'Turtle سیستم ۲ (۵۵/۲۰) کامل',sig:sigT2,turtle:true,entryP:55,exitP:20,failP:0,skipWin:false,slM:2,maxBars:0,desc:'ورود با شکست ۵۵ کندل، خروج با شکست ۲۰ کندل مقابل، حد ضرر ۲N، افزودن واحد هر ۰.۵N تا ۴ واحد. R جمع همه‌ی واحدهاست'}
};

function backtestLimit(X,S,nClosed,st){
  const T=[];let i=210;
  while(i<nClosed-1){
    const r=ictSD(X,i,S);
    if(!r){i++;continue;}
    const d=r.d,ep=r.entry*(1+d*CFG.slip),risk=Math.abs(r.entry-r.sl);
    let exit=null,j=i;
    if(d>0?X[i].low<=r.sl:X[i].high>=r.sl)exit=r.sl;
    else{
      for(j=i+1;j<nClosed&&j<=i+st.maxBars;j++){
        const b=X[j];
        if(d>0?b.low<=r.sl:b.high>=r.sl){exit=r.sl;break;}
        if(d>0?b.high>=r.tp:b.low<=r.tp){exit=r.tp;break;}
        if(j===i+st.maxBars){exit=b.close;break;}
      }
    }
    if(exit===null)break;
    const xp=exit*(1-d*CFG.slip);
    const R=(d*(xp-ep)/ep-2*CFG.fee)/(risk/ep);
    T.push({i,j,d,R});
    i=j+1;
  }
  return T;
}
function backtest(X,S,nClosed,st){
  if(st.limit)return backtestLimit(X,S,nClosed,st);
  if(st.turtle)return backtestTurtle(X,S,nClosed,st);
  if(st.needKnn)ensureKnn(X,S);
  const T=[];let i=210;
  while(i<nClosed-2){
    const d=st.sig(X,i,S);
    if(!d){i++;continue;}
    const ep=X[i+1].open*(1+d*CFG.slip);
    const sd=st.slM*S.atr[i];
    let sl=ep-d*sd,tp=null;
    if(st.tpM)tp=ep+d*st.tpM*S.atr[i];
    if(st.mid){tp=S[st.midKey||'sma20'][i];if(d*(tp-ep)<=0){i++;continue;}}
    let ext=ep,exit=null,j=i+1;
    for(;j<nClosed&&j<=i+st.maxBars;j++){
      const b=X[j];
      if(d>0?b.low<=sl:b.high>=sl){exit=sl;break;}
      if(tp!==null&&(d>0?b.high>=tp:b.low<=tp)){exit=tp;break;}
      if(st.trail){
        ext=d>0?Math.max(ext,b.high):Math.min(ext,b.low);
        const ns=ext-d*st.trail*S.atr[i];
        sl=d>0?Math.max(sl,ns):Math.min(sl,ns);
      }
      if(j===i+st.maxBars){exit=b.close;break;}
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
function fmt(name,s,showDD=true){
  return `${name}: معامله ${s.n} | برد ${s.wr.toFixed(0)}% | PF ${f2(s.pf)} | امید ریاضی ${f2(s.exp)}R`+(showDD?` | افت ${f2(s.dd)}R`:'')+` | جمع ${f2(s.tot)}R`;
}
function gateReason(all,oos,minOOS,oosPF){
  oosPF=oosPF||1;
  if(all.n<CFG.minTrades)return `تعداد معاملات کم است (${all.n} از ${CFG.minTrades})`;
  if(all.pf<CFG.minPF)return `PF برابر ${f2(all.pf)} و کمتر از ${CFG.minPF} است`;
  if(all.exp<=0)return 'امید ریاضی مثبت نیست';
  if(oos.n<minOOS)return `معاملات خارج‌نمونه کم است (${oos.n} از ${minOOS})`;
  if(oos.pf<oosPF)return `در آزمون خارج‌نمونه رد شد (PF ${f2(oos.pf)})`;
  return '';
}

/* ---------- analysis (main chart) ---------- */
function setStats(t,color){
  $('stats').textContent=t;$('stats').style.color=color||'#c9d1d9';
}
function applyOverlays(S){
  const line=a=>a.map((v,i)=>isFinite(v)?{time:D[i].time,value:v}:null).filter(Boolean);
  const bb=k=>S.sma20.map((m,i)=>m+k*S.sd20[i]);
  const isT=strat==='trend',isD=strat==='donchian'||strat==='regime',isM=strat==='meanrev',isV=strat==='vwapsd',isK=strat==='knn';
  const isU=strat==='turtle1'||strat==='turtle2';
  if(isK)ensureKnn(D,S);
  let eh=null,xx=null;
  if(isU){const st=STRATS[strat];eh=exr(D,S,st.entryP);xx=exr(D,S,st.exitP);}
  e21S.setData(isT?line(S.e21):[]);
  e50S.setData(isT?line(S.e50):[]);
  e200S.setData(isT||isD?line(S.e200):[]);
  dhS.setData(isD?line(S.dh):(isU?line(eh.hi):[]));
  dlS.setData(isD?line(S.dl):(isU?line(eh.lo):[]));
  bbU.setData(isM?line(bb(2)):(isV?line(S.vw.map((m,i)=>m+2*S.vsd[i])):(isU?line(xx.hi):[])));
  bbM.setData(isM?line(S.sma20):(isV?line(S.vw):(isK?line(S.kernel):[])));
  bbL.setData(isM?line(bb(-2)):(isV?line(S.vw.map((m,i)=>m-2*S.vsd[i])):(isU?line(xx.lo):[])));
  if(isK){
    knnS.setData(D.map((x,i)=>isNaN(S.knn[i])?{time:x.time}:{time:x.time,value:S.knn[i],color:S.knn[i]>=0?'#26a69acc':'#ef5350cc'}));
  }else knnS.setData([]);
  plines.forEach(l=>{try{candles.removePriceLine(l);}catch(e){}});
  plines=[];
  if(strat==='icsd'){
    const g=legAt(D,D.length-2,S);
    if(g){
      [1,2,2.5,3].forEach(k=>{
        plines.push(candles.createPriceLine({price:legLevel(g,k),color:k===2.5?'#f0b429':'#6b7280',lineWidth:1,lineStyle:2,axisLabelVisible:true,title:'SD-'+k}));
      });
    }
  }
}
function analyzeInner(){
  const n=D.length,st=STRATS[strat];
  if(n<260){setStats('تعداد کندل برای تحلیل کافی نیست ('+n+')','#f0b429');return;}
  const nClosed=n-1;
  const S=mkS(D,H,tf,sym+'|'+tf);
  const rng=firstView?null:chart.timeScale().getVisibleLogicalRange();
  applyOverlays(S);
  rsiS.setData(strat==='knn'?[]:D.map((x,i)=>isNaN(S.rsi[i])?{time:x.time}:{time:x.time,value:S.rsi[i]}));

  const T=backtest(D,S,nClosed,st);
  const split=Math.floor(nClosed*0.7);
  const all=stats(T),IS=stats(T.filter(t=>t.i<split)),OOS=stats(T.filter(t=>t.i>=split));
  const reason=gateReason(all,OOS,5,1);
  const pass=reason==='';

  if(pass){
    candles.setMarkers(T.map(t=>({time:D[t.i].time,position:t.d>0?'belowBar':'aboveBar',color:t.d>0?'#26a69a':'#ef5350',shape:t.d>0?'arrowUp':'arrowDown',text:t.d>0?'L':'S'})));
  }else candles.setMarkers([]);

  let txt=`${sym} ${tf} | استراتژی: ${st.name}\n${st.desc}\n`;
  txt+=`فیلتر روند تایم بالاتر: ${S.htfOn?'در دسترس ('+HTFMAP[tf]+')':'داده نیست'} | کارمزد ${(CFG.fee*100).toFixed(2)}٪ و لغزش ${(CFG.slip*100).toFixed(2)}٪ هر طرف\n`;
  if(strat==='vwapsd'&&!S.vwOk)txt+='توجه: این استراتژی روی این تایم‌فریم غیرفعال است. ۱۵ دقیقه یا ۱ ساعته را انتخاب کنید.\n';
  if(strat==='knn')txt+=`امتیاز kNN آخرین کندل بسته: ${S.knn[nClosed-1]} (از ±${CFG.kn.k}) | آستانه‌ی رأی ${CFG.kn.thr}\n`;
  if(st.turtle){
    const nv=S.N20[nClosed-1];
    if(nv>0)txt+=`N (میانگین ۲۰ کندلی دامنه): ${nv.toFixed(2)} | حد ضرر اولیه ۲N برابر ${(2*nv).toFixed(2)}\n`;
  }
  txt+=fmt('همه',all)+'\n'+fmt('درون‌نمونه ۷۰٪',IS)+'\n'+fmt('خارج‌نمونه ۳۰٪',OOS)+'\n';
  let color;
  if(pass){
    txt+='دروازه‌ی کیفیت: ✅ قبول. سیگنال‌ها روی چارت نمایش داده می‌شوند (L خرید، S فروش).';
    const last=nClosed-1;
    if(st.limit){
      const g=legAt(D,last,S);
      if(g)txt+=`\nپای فعلی (${g.up?'صعودی، سناریوی فروش':'نزولی، سناریوی خرید'}): ورود ${legLevel(g,2.5).toFixed(2)} | حد ضرر ${legLevel(g,3).toFixed(2)} | هدف ${legLevel(g,1).toFixed(2)}`;
      else txt+='\nپای معتبری برای ترسیم وجود ندارد.';
    }else{
      const d=st.sig(D,last,S);
      if(d){
        const c=D[last].close,sd=st.slM*S.atr[last];
        txt+=`\nآخرین سیگنال: ${d>0?'خرید':'فروش'} | قیمت مرجع ${c.toFixed(2)} | حد ضرر اولیه ${(c-d*sd).toFixed(2)}`;
        if(st.tpM)txt+=` | هدف ${(c+d*st.tpM*S.atr[last]).toFixed(2)}`;
        else if(st.mid)txt+=` | هدف ${S[st.midKey||'sma20'][last].toFixed(2)}`;
        else if(st.turtle)txt+=` | خروج با شکست کانال ${st.exitP} کندل یا حد ضرر ۲N`;
        else if(st.trail)txt+=' | خروج با حد ضرر دنباله‌دار';
        else txt+=` | خروج بعد از ${st.maxBars} کندل`;
      }else txt+='\nروی آخرین کندل بسته‌شده سیگنالی نیست.';
    }
    color='#26a69a';
  }else{
    txt+=`دروازه‌ی کیفیت: ❌ بدون مزیت آماری. سیگنال‌ها پنهان هستند.\nدلیل: ${reason}.`;
    if(st.limit){
      const g=legAt(D,nClosed-1,S);
      if(g)txt+=`\n(برای اطلاع) پای فعلی ${g.up?'صعودی':'نزولی'}: سطح ۲.۵ در ${legLevel(g,2.5).toFixed(2)}`;
    }
    color='#ef9a9a';
  }
  setStats(txt,color);

  if(firstView){
    chart.timeScale().setVisibleLogicalRange({from:n-160,to:n+8});
    firstView=false;
  }else if(rng)chart.timeScale().setVisibleLogicalRange(rng);
}
function analyze(){
  try{analyzeInner();}
  catch(e){
    const st=String(e.stack||'').split('\n').slice(0,3).join('\n');
    setStats('خطا در تحلیل: '+e.message+'\n'+st,'#ef9a9a');
    lastErr='analyze: '+e.message;render();
  }
}

/* ---------- scan ---------- */
let scanning=false,cancelScan=false;
async function runScan(){
  if(scanning){cancelScan=true;return;}
  if(!src){$('scan').textContent='ابتدا صبر کنید تا چارت بارگیری شود.';return;}
  scanning=true;cancelScan=false;
  $('scanBtn').textContent='توقف اسکن';
  $('valBtn').disabled=true;
  const lines=[],tfList=Object.keys(SCAN_TFS),keys=Object.keys(STRATS),pool={};
  lines.push(`نسخه ${VER} | تعداد استراتژی‌ها: ${keys.length}`);
  tfList.forEach(t=>{pool[t]={};keys.forEach(k=>pool[t][k]={all:[],OOS:[]});});
  const total=SCAN_SYMS.length*tfList.length;let step=0;
  const show=extra=>{$('scan').textContent=(extra?extra+'\n\n':'')+lines.join('\n');};
  for(const t of tfList){
    for(const s of SCAN_SYMS){
      if(cancelScan)break;
      step++;
      show(`در حال اسکن ${step} از ${total}: ${s} ${t} ... (چند ثانیه طول می‌کشد)`);
      await new Promise(r=>setTimeout(r,30));
      try{
        const X=await history(src,s,t,SCAN_TFS[t]);
        const ht=HTFMAP[t];
        const need=Math.min(5000,Math.ceil(X.length*TFSEC[t]/TFSEC[ht])+60);
        let Hx=[];
        try{Hx=await history(src,s,ht,need);}catch(e){}
        if(X.length<400){lines.push(`${s} ${t}: داده کافی نیست`);continue;}
        const S=mkS(X,Hx,t),nC=X.length-1,sp=Math.floor(nC*0.7);
        keys.forEach(k=>{
          const T=backtest(X,S,nC,STRATS[k]);
          pool[t][k].all.push(...T);
          pool[t][k].OOS.push(...T.filter(x=>x.i>=sp));
        });
        lines.push(`${s} ${t}: ${X.length} کندل بررسی شد`);
      }catch(e){lines.push(`${s} ${t}: خطا (${e.message})`);}
    }
  }
  lines.push('');
  lines.push('——— نتیجه‌ی جمع‌شده‌ی همه‌ی نمادها ———');
  const passed=[];
  tfList.forEach(t=>{
    keys.forEach(k=>{
      const A=stats(pool[t][k].all),O=stats(pool[t][k].OOS);
      const r=A.n?gateReason(A,O,15,1.1):'معامله‌ای ثبت نشد';
      lines.push(`⏱ ${t} | ${STRATS[k].name}`);
      lines.push('   '+fmt('همه',A,false));
      lines.push('   '+fmt('خارج‌نمونه',O,false));
      lines.push(`   نتیجه: ${r===''?'✅ قبول':'❌ رد — '+r}`);
      if(r==='')passed.push(`${t} | ${STRATS[k].name}`);
    });
  });
  lines.push('');
  if(cancelScan)lines.push('اسکن متوقف شد و نتیجه ناقص است.');
  else if(passed.length)lines.push('قبول‌شده‌ها: '+passed.join(' ، ')+`\nچون ${tfList.length*keys.length} ترکیب تست شده، احتمال قبولی تصادفی وجود دارد. قبل از هر کاری باید روی داده‌ی جدید و بدون تغییر قوانین دوباره بررسی شود.`);
  else lines.push('هیچ استراتژی در هیچ تایم‌فریمی مزیت پایدار نشان نداد.');
  lines.push('نتیجه‌ی گذشته آینده را تضمین نمی‌کند.');
  show('');
  scanning=false;cancelScan=false;
  $('scanBtn').textContent='شروع دوباره‌ی اسکن';
  $('valBtn').disabled=false;
}

/* ---------- validation ---------- */
async function runValidate(){
  if(scanning)return;
  if(!src){$('val').textContent='ابتدا صبر کنید تا چارت بارگیری شود.';return;}
  scanning=true;$('valBtn').disabled=true;$('scanBtn').disabled=true;
  const out=[],show=x=>{$('val').textContent=(x?x+'\n\n':'')+out.join('\n');};
  const base=['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT'];
  const fresh=['ADAUSDT','DOGEUSDT','LINKUSDT','AVAXUSDT','DOTUSDT'];
  const st=STRATS.regime,data={};
  try{
    for(const s of base.concat(fresh)){
      show('در حال دریافت '+s+' ...');
      try{
        const X=await history(src,s,'4h',5000);
        let Hx=[];try{Hx=await history(src,s,'1d',900);}catch(e){}
        if(X.length>=400)data[s]={X,Hx};else out.push(`${s}: داده کافی نیست`);
      }catch(e){out.push(`${s}: خطا در دریافت`);}
    }
    const run=s=>{const d=data[s],S=mkS(d.X,d.Hx,'4h');return backtest(d.X,S,d.X.length-1,st).map(t=>({...t,ts:d.X[t.i].time,s}));};
    const pool=list=>{let T=[];list.filter(s=>data[s]).forEach(s=>{T=T.concat(run(s));});T.sort((a,b)=>a.ts-b.ts);return T;};
    const line=(name,T)=>{const a=stats(T);return `${name}: معامله ${a.n} | برد ${a.wr.toFixed(0)}% | PF ${f2(a.pf)} | امید ${f2(a.exp)}R | افت ${f2(a.dd)}R | جمع ${f2(a.tot)}R`;};
    out.length=0;
    out.push('——— ۱) نمادهای اصلی ———');
    base.filter(s=>data[s]).forEach(s=>out.push(line(s,run(s))));
    const TB=pool(base);
    out.push(line('جمع',TB));
    out.push(line('فقط خرید',TB.filter(t=>t.d>0)));
    out.push(line('فقط فروش',TB.filter(t=>t.d<0)));
    out.push('');
    out.push('——— ۲) نمادهای جدید (قبلاً دیده نشده‌اند) ———');
    fresh.filter(s=>data[s]).forEach(s=>out.push(line(s,run(s))));
    const TF=pool(fresh),A=stats(TF);
    out.push(line('جمع',TF));
    const r=gateReason(A,A,0,1);
    out.push('نتیجه: '+(r===''?'✅ قبول':'❌ رد — '+r));
    out.push('');
    out.push('——— ۳) ثبات با تغییر کوچک پارامتر (نمادهای اصلی) ———');
    const old={don:CFG.don,regAdx:CFG.regAdx};let good=0;
    try{
      for(const [dn,ad] of [[30,25],[55,25],[40,20],[40,30]]){
        CFG.don=dn;CFG.regAdx=ad;
        const T=pool(base);
        if(stats(T).pf>1.1)good++;
        out.push(line(`کانال ${dn} و ADX ${ad}`,T));
      }
    }finally{CFG.don=old.don;CFG.regAdx=old.regAdx;}
    out.push('');
    if(r===''&&good>=3)out.push('جمع‌بندی: روی نمادهای جدید و با تغییر پارامتر هم مثبت ماند. گام بعدی تست زنده‌ی بدون پول است.');
    else out.push(`جمع‌بندی: ثبات کافی نیست (نمادهای جدید: ${r===''?'قبول':'رد'}، پارامترهای مثبت: ${good} از ۴). به این استراتژی تکیه نکنید.`);
    out.push('نتیجه‌ی گذشته آینده را تضمین نمی‌کند.');
    show('');
  }catch(e){out.push('خطا: '+e.message);show('');}
  scanning=false;$('valBtn').disabled=false;$('scanBtn').disabled=false;
}

/* ---------- live ---------- */
const volColor=(o,c)=>c>=o?'#26a69a66':'#ef535066';
function push(c){
  if(loading||c.time<lastBarTime)return;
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
    if(myGen!==gen||loading)return;
    if(Date.now()-lastWs<5000)return;
    try{
      const x=await mySrc.get(sym,tf,3);
      if(myGen!==gen||loading)return;
      x.sort((a,b)=>a.time-b.time).forEach(push);
      lastErr='';
      stamp(x[x.length-1].close,mySrc.name+' (هر ۲ ثانیه)');
    }catch(e){lastErr='دریافت قیمت ناموفق';render();}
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
    if(myGen!==gen||loading)return;
    try{
      const k=JSON.parse(e.data).k;
      if(!k)return;
      const c={time:Math.floor(k.t/1000),open:+k.o,high:+k.h,low:+k.l,close:+k.c,volume:+k.v};
      lastWs=Date.now();push(c);stamp(c.close,'Binance (زنده)');
    }catch(err){lastErr='ws: '+err.message;render();}
  };
  sock.onerror=next;sock.onclose=next;
}

async function load(){
  stopLive();
  const myGen=++gen;
  loading=true;
  mode='در حال بارگیری تاریخچه';lastErr='';lastBarTime=0;firstView=true;render();
  setStats('در حال دریافت تاریخچه و اجرای بک‌تست...','#f0b429');
  let d=null;
  for(const s of SOURCES){
    try{
      const x=await history(s,sym,tf,CFG.history,n=>{if(myGen===gen){mode='در حال بارگیری '+n+' از '+CFG.history;render();}});
      if(x&&x.length){d=x;src=s;break;}
    }catch(e){lastErr=s.name+' ناموفق';}
  }
  if(myGen!==gen)return;
  if(!d){loading=false;mode='بدون داده';lastErr='هیچ منبعی جواب نداد. فیلترشکن را روشن/خاموش کنید';render();setStats('داده‌ای دریافت نشد.','#ef9a9a');return;}
  D=d;H=[];
  try{
    const ht=HTFMAP[tf];
    const need=Math.min(5000,Math.ceil(D.length*TFSEC[tf]/TFSEC[ht])+60);
    H=await history(src,sym,ht,need);
  }catch(e){H=[];}
  if(myGen!==gen)return;
  try{
    lastBarTime=D[D.length-1].time;
    candles.setData(D.map(({time,open,high,low,close})=>({time,open,high,low,close})));
    vol.setData(D.map(x=>({time:x.time,value:x.volume,color:volColor(x.open,x.close)})));
  }catch(e){
    loading=false;lastErr='setData: '+e.message;render();
    setStats('خطا در رسم چارت: '+e.message+'\n'+String(e.stack||'').split('\n').slice(0,3).join('\n'),'#ef9a9a');
    return;
  }
  setStats('در حال محاسبه‌ی اندیکاتورها و بک‌تست (روی ۲۰۰۰۰ کندل چند ثانیه طول می‌کشد)...','#f0b429');
  await new Promise(r=>setTimeout(r,30));
  analyze();
  loading=false;
  stamp(D[D.length-1].close,src.name+' (بارگیری شد)');
  startPolling(src,myGen);
  if(src.name==='Binance')startWS(myGen,0);
}

/* ---------- layout ---------- */
function resizeAll(){
  if(!chart||!chart2)return;
  const w=$('chart').clientWidth||document.documentElement.clientWidth||360;
  chart.applyOptions({width:w,height:$('chart').clientHeight||300});
  chart2.applyOptions({width:w,height:$('rsi').clientHeight||100});
}

/* ---------- init ---------- */
(async()=>{
  render();
  if(!(await loadLib())){mode='خطا';lastErr='کتابخانه‌ی چارت باز نشد';render();return;}
  const base={
    layout:{background:{color:'#0e1117'},textColor:'#c9d1d9'},
    grid:{vertLines:{color:'#1b2029'},horzLines:{color:'#1b2029'}},
    rightPriceScale:{borderColor:'#2a3140'}
  };
  chart=LightweightCharts.createChart($('chart'),{...base,
    width:$('chart').clientWidth||360,height:$('chart').clientHeight||300,
    timeScale:{timeVisible:true,secondsVisible:false,rightOffset:5}});
  chart2=LightweightCharts.createChart($('rsi'),{...base,
    width:$('rsi').clientWidth||360,height:$('rsi').clientHeight||100,
    timeScale:{visible:false,rightOffset:5}});
  candles=chart.addCandlestickSeries({upColor:'#26a69a',downColor:'#ef5350',borderVisible:false,wickUpColor:'#26a69a',wickDownColor:'#ef5350'});
  vol=chart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:''});
  vol.priceScale().applyOptions({scaleMargins:{top:0.8,bottom:0}});
  e21S=chart.addLineSeries({color:'#00bcd4',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  e50S=chart.addLineSeries({color:'#ffb300',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  e200S=chart.addLineSeries({color:'#ff5252',lineWidth:2,priceLineVisible:false,lastValueVisible:false});
  dhS=chart.addLineSeries({color:'#26a69a',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  dlS=chart.addLineSeries({color:'#ef5350',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  bbU=chart.addLineSeries({color:'#9e9e9e',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  bbM=chart.addLineSeries({color:'#ffb300',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  bbL=chart.addLineSeries({color:'#9e9e9e',lineWidth:1,priceLineVisible:false,lastValueVisible:false});
  rsiS=chart2.addLineSeries({color:'#b39ddb',lineWidth:1,priceLineVisible:false});
  [30,70].forEach(p=>rsiS.createPriceLine({price:p,color:'#6b7280',lineWidth:1,lineStyle:2,axisLabelVisible:true,title:''}));
  knnS=chart2.addHistogramSeries({priceScaleId:'k',priceLineVisible:false,lastValueVisible:false});
  knnS.priceScale().applyOptions({scaleMargins:{top:0.1,bottom:0.1}});

  chart.timeScale().subscribeVisibleLogicalRangeChange(r=>{
    if(!r||syncing)return;syncing=true;chart2.timeScale().setVisibleLogicalRange(r);syncing=false;
  });
  chart2.timeScale().subscribeVisibleLogicalRangeChange(r=>{
    if(!r||syncing)return;syncing=true;chart.timeScale().setVisibleLogicalRange(r);syncing=false;
  });

  window.addEventListener('resize',resizeAll);
  window.addEventListener('orientationchange',()=>setTimeout(resizeAll,300));
  window.addEventListener('pageshow',resizeAll);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)return;
    resizeAll();
    if(!scanning&&!loading&&Date.now()-lastWs>10000)load();
  });
  if($('scanBtn'))$('scanBtn').onclick=runScan;
  if($('valBtn'))$('valBtn').onclick=runValidate;

  const tfBox=$('tfs');
  TFS.forEach(t=>{
    const b=document.createElement('button');
    b.textContent=t;if(t===tf)b.className='on';
    b.onclick=()=>{tf=t;[...tfBox.children].forEach(x=>x.className='');b.className='on';load();};
    tfBox.appendChild(b);
  });
  $('sym').onchange=e=>{sym=e.target.value;load();};
  if($('strat'))$('strat').onchange=e=>{strat=e.target.value;if(D.length&&!loading)analyze();};
  resizeAll();
  load();
})();
