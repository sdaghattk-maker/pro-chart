/* ai-assistant.js — دستیار چت هوش مصنوعی برای چارت (Gemini / Groq / OpenRouter)
   وابستگی ندارد. با AIA.init(host) به چارت وصل می‌شود. نسخه 1.6.0 */
(function(root){
'use strict';
const A={version:'1.6.0'};
const LIMITS={maxActions:30,maxLabel:40,maxMsg:3000,minCandles:30,maxCandles:300,historyMsgs:6,minRR:2,minSlAtr:0.5};
A.LIMITS=LIMITS;
const num=x=>{if(typeof x==='number')return Number.isFinite(x)?x:NaN;if(typeof x==='string'&&x.trim()!==''){const v=Number(x);return Number.isFinite(v)?v:NaN}return NaN};
const clean=(s,max)=>String(s==null?'':s).replace(/[\u0000-\u001f<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
const cleanMsg=(s,max)=>String(s==null?'':s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g,' ').trim().slice(0,max);
A.clean=clean;A.cleanMsg=cleanMsg;
/* ---------- استخراج JSON از پاسخ مدل ---------- */
function extractJSON(text){
 if(text==null)return null;
 if(typeof text==='object')return text;
 const s=String(text).trim();
 const tryParse=t=>{try{const v=JSON.parse(t);return(v&&typeof v==='object')?v:null}catch(e){return null}};
 let v=tryParse(s);if(v)return v;
 const m=s.match(/```(?:json)?\s*([\s\S]*?)```/i);
 if(m){v=tryParse(m[1].trim());if(v)return v}
 for(let st=s.indexOf('{');st>=0;st=s.indexOf('{',st+1)){
  let depth=0,inStr=false,esc=false;
  for(let i=st;i<s.length;i++){const ch=s[i];
   if(inStr){if(esc)esc=false;else if(ch==='\\')esc=true;else if(ch==='"')inStr=false;continue}
   if(ch==='"'){inStr=true;continue}
   if(ch==='{')depth++;
   else if(ch==='}'){depth--;if(depth===0){v=tryParse(s.slice(st,i+1));if(v&&!Array.isArray(v))return v;break}}}}
 return null}
A.extractJSON=extractJSON;
/* ---------- اعتبارسنجی فرمان‌ها ---------- */
const TYPE_ALIAS={hline:'hline',horizontal:'hline',horizontal_line:'hline',level:'hline',support:'hline',resistance:'hline',
 trend:'trend',trendline:'trend',line:'trend',zone:'zone',rect:'zone',rectangle:'zone',box:'zone',area:'zone',
 fib:'fib',fibonacci:'fib',signal:'signal',marker:'signal',entry:'signal',clear:'clear',erase:'clear',remove:'clear'};
const SIDE_ALIAS={buy:'buy',long:'buy',bull:'buy',bullish:'buy',sell:'sell',short:'sell',bear:'sell',bearish:'sell'};
const SCOPES=['all','signals','lines','zones','last'];
const color6=c=>(typeof c==='string'&&/^#[0-9a-f]{6}$/i.test(c.trim()))?c.trim().toLowerCase():undefined;
function validate(resp,ctx){
 const out={message:'',decision:null,review:null,actions:[],rejected:[],warnings:[]};
 if(Array.isArray(resp))resp={actions:resp};
 if(!resp||typeof resp!=='object'){out.rejected.push({action:null,reason:'پاسخ JSON معتبر نیست'});return out}
 out.message=cleanMsg(resp.message!=null?resp.message:(resp.text!=null?resp.text:(resp.analysis!=null?resp.analysis:'')),LIMITS.maxMsg);
 {const dc=String(resp.decision==null?'':resp.decision).toLowerCase().trim();out.decision=['none','buy','sell'].includes(dc)?dc:null}
 {const rv=resp.review;if(rv&&typeof rv==='object'&&!Array.isArray(rv)){const vd=String(rv.verdict||'').toLowerCase().trim(),V={agree:'agree',approve:'agree',confirm:'agree',support:'agree',disagree:'disagree',reject:'disagree',oppose:'disagree',neutral:'neutral',mixed:'neutral',unclear:'neutral'}[vd];
  const rs=(Array.isArray(rv.reasons)?rv.reasons:(rv.reasons?[rv.reasons]:[])).map(x=>clean(x,160)).filter(Boolean).slice(0,3);
  out.review={verdict:V||'neutral',reasons:rs,risk:clean(rv.risk,200)};if(!V)out.warnings.push('verdict نظر AI نامعتبر بود؛ خنثی در نظر گرفته شد')}}
 let acts=Array.isArray(resp.actions)?resp.actions:[];
 if(resp.actions!=null&&!Array.isArray(resp.actions))out.warnings.push('فیلد actions آرایه نبود و نادیده گرفته شد');
 if(acts.length>LIMITS.maxActions){out.warnings.push('فقط '+LIMITS.maxActions+' فرمان اول بررسی شد');acts=acts.slice(0,LIMITS.maxActions)}
 const lo=ctx.minLow,hi=ctx.maxHigh,rng=Math.max(hi-lo,Math.abs(hi)*1e-6),pmin=lo-0.25*rng,pmax=hi+0.25*rng;
 const P=(v,nm)=>{const x=num(v);if(!Number.isFinite(x))return{err:nm+' عدد نیست'};if(x<pmin||x>pmax)return{err:nm+' خارج از محدوده قیمت داده ('+x+')'};return{v:x}};
 const I=(v,nm)=>{let x=num(v);if(!Number.isFinite(x))return{err:nm+' عدد نیست'};x=Math.round(x);if(x<0||x>ctx.n-1)return{err:nm+' خارج از بازه کندل‌ها ('+x+')'};return{v:x}};
 for(const a of acts){
  const rej=r=>out.rejected.push({action:a,reason:r});
  if(!a||typeof a!=='object'||Array.isArray(a)){rej('فرمان آبجکت نیست');continue}
  const type=TYPE_ALIAS[String(a.type||'').toLowerCase().trim()];
  if(!type){rej('نوع فرمان ناشناخته: '+clean(a.type,30));continue}
  const label=clean(a.label,LIMITS.maxLabel),color=color6(a.color);
  const base={type};if(label)base.label=label;if(color)base.color=color;
  if(type==='clear'){const sc=String(a.scope||'all').toLowerCase();if(!SCOPES.includes(sc)){rej('scope نامعتبر: '+clean(a.scope,20));continue}out.actions.push({type,scope:sc});continue}
  if(type==='hline'){const p=P(a.price!=null?a.price:a.p,'price');if(p.err){rej(p.err);continue}out.actions.push(Object.assign(base,{price:p.v}));continue}
  if(type==='trend'||type==='fib'){
   const i1=I(a.i1!=null?a.i1:a.i,'i1'),p1=P(a.p1,'p1'),i2=I(a.i2,'i2'),p2=P(a.p2,'p2');
   const e=i1.err||p1.err||i2.err||p2.err;if(e){rej(e);continue}
   if(i1.v===i2.v){rej('i1 و i2 یکسان‌اند');continue}
   if(type==='fib'&&p1.v===p2.v){rej('p1 و p2 یکسان‌اند');continue}
   out.actions.push(Object.assign(base,{i1:i1.v,p1:p1.v,i2:i2.v,p2:p2.v}));continue}
  if(type==='zone'){
   const i1=I(a.i1,'i1'),p1=P(a.p1,'p1'),i2=I(a.i2,'i2'),p2=P(a.p2,'p2');
   const e=i1.err||p1.err||i2.err||p2.err;if(e){rej(e);continue}
   if(i1.v===i2.v||p1.v===p2.v){rej('ناحیه عرض یا ارتفاع صفر دارد');continue}
   out.actions.push(Object.assign(base,{i1:Math.min(i1.v,i2.v),i2:Math.max(i1.v,i2.v),p1:Math.max(p1.v,p2.v),p2:Math.min(p1.v,p2.v)}));continue}
  if(type==='signal'){
   const side=SIDE_ALIAS[String(a.side||a.direction||'').toLowerCase().trim()];if(!side){rej('side باید buy یا sell باشد');continue}
   if(out.decision==='none'){rej('decision=none است؛ سیگنال نادیده گرفته شد');continue}
   if((out.decision==='buy'||out.decision==='sell')&&out.decision!==side){rej('جهت سیگنال با decision هم‌خوان نیست');continue}
   const ii=I(a.i,'i');if(ii.err){rej(ii.err);continue}
   if(a.price==null){rej('سیگنال بدون قیمت ورود (price) رد شد');continue}
   const pp=P(a.price,'price');if(pp.err){rej(pp.err);continue}const price=pp.v;
   const s=P(a.sl,'sl');if(s.err){rej('sl معتبر نیست: '+s.err);continue}
   if(!(side==='buy'?s.v<price:s.v>price)){rej('sl در سمت اشتباه است');continue}
   const t=P(a.tp,'tp');if(t.err){rej('tp معتبر نیست: '+t.err);continue}
   if(!(side==='buy'?t.v>price:t.v<price)){rej('tp در سمت اشتباه است');continue}
   const risk=Math.abs(price-s.v),rr=Math.abs(t.v-price)/Math.max(1e-12,risk);
   if(ctx.atr>0&&risk<LIMITS.minSlAtr*ctx.atr){rej('حد ضرر خیلی نزدیک است (کمتر از '+LIMITS.minSlAtr+' ATR)');continue}
   if(rr<LIMITS.minRR){rej('R:R='+rr.toFixed(2)+' کمتر از حداقل '+LIMITS.minRR+' است');continue}
   const sg=Object.assign(base,{side,i:ii.v,price,sl:s.v,tp:t.v});
   out.actions.push(sg);continue}
 }
 return out}
A.validate=validate;
function ctxFrom(snap){const cs=snap.candles;let lo=Infinity,hi=-Infinity;const closes=[];
 for(const c of cs){if(c[3]<lo)lo=c[3];if(c[2]>hi)hi=c[2];closes.push(c[4])}
 let tr=0;for(let i=1;i<cs.length;i++)tr+=Math.max(cs[i][2]-cs[i][3],Math.abs(cs[i][2]-cs[i-1][4]),Math.abs(cs[i][3]-cs[i-1][4]));
 return{n:cs.length,minLow:lo,maxHigh:hi,closes,atr:cs.length>1?tr/(cs.length-1):0}}
A.ctxFrom=ctxFrom;
/* ---------- دستورهای محلی (بدون مدل) ---------- */
function parseLocal(text){const t=String(text||'').trim().toLowerCase();if(!t||t.length>40)return null;
 if(/^(undo|واگرد|برگردان|بازگرد)/.test(t))return{cmd:'undo'};
 if(/(پاک|حذف|clear|erase|remove)/.test(t)){
  if(/آخرین|قبلی|last/.test(t))return{cmd:'undo'};
  let scope='all';
  if(/سیگنال|signal/.test(t))scope='signals';else if(/ناحیه|زون|zone|باکس|box/.test(t))scope='zones';else if(/خط|line|سطح|level/.test(t))scope='lines';
  return{cmd:'clear',scope}}
 return null}
A.parseLocal=parseLocal;
/* ---------- فیلتر مدل‌ها ---------- */
A.filterModels=function(ids,query,freeOnly){const q=String(query||'').trim().toLowerCase();
 return ids.filter(id=>(!q||id.toLowerCase().includes(q))&&(!freeOnly||/:free$/.test(id)||/\/free$/.test(id)||id==='openrouter/free'))};
/* ---------- تنظیمات ---------- */
const PROV={openrouter:{label:'OpenRouter',base:'https://openrouter.ai/api/v1',kind:'openai'},
 groq:{label:'Groq',base:'https://api.groq.com/openai/v1',kind:'openai'},
 gemini:{label:'Gemini',base:'https://generativelanguage.googleapis.com/v1beta',kind:'gemini'}};
A.PROV=PROV;
const defaults=()=>({provider:'openrouter',temperature:0.2,nCandles:120,jsonMode:false,preview:true,fallback:true,remember:true,thinking:'auto',
 chains:{gemini:['gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite'],groq:['openai/gpt-oss-120b','llama-3.3-70b-versatile'],openrouter:['nvidia/nemotron-3-ultra-550b-a55b:free','google/gemma-4-26b-a4b-it:free']},
 providers:{openrouter:{key:'',model:'nvidia/nemotron-3-ultra-550b-a55b:free'},groq:{key:'',model:'openai/gpt-oss-120b'},gemini:{key:'',model:'gemini-3.8-flash'}}});
A.defaults=defaults;
function loadSettings(stores){const s=defaults();stores=stores||{};
 try{const c=JSON.parse((stores.local&&stores.local.getItem('aia_cfg'))||'null');
  if(c){for(const k of ['provider','temperature','nCandles','jsonMode','preview','fallback','remember','thinking'])if(c[k]!==undefined)s[k]=c[k];
   const OLD={openrouter:'openrouter/free',groq:'llama-3.3-70b-versatile',gemini:'gemini-2.0-flash'};
   if(c.models)for(const p of Object.keys(PROV))if(c.models[p]&&String(c.models[p])!==OLD[p])s.providers[p].model=String(c.models[p]);
   if(c.chains&&typeof c.chains==='object')for(const p of Object.keys(PROV))if(Array.isArray(c.chains[p]))s.chains[p]=c.chains[p]}}catch(e){}
 for(const st of [stores.local,stores.session]){try{const k=JSON.parse((st&&st.getItem('aia_keys'))||'null');if(k)for(const p of Object.keys(PROV))if(typeof k[p]==='string'&&k[p])s.providers[p].key=k[p]}catch(e){}}
 return sanitizeSettings(s)}
function sanitizeSettings(s){if(!PROV[s.provider])s.provider='openrouter';
 s.temperature=Math.min(2,Math.max(0,num(s.temperature)||0));s.nCandles=Math.min(LIMITS.maxCandles,Math.max(LIMITS.minCandles,Math.round(num(s.nCandles)||120)));
 s.jsonMode=!!s.jsonMode;s.preview=!!s.preview;s.fallback=!!s.fallback;s.remember=!!s.remember;
 if(!['auto','low','medium','high'].includes(s.thinking))s.thinking='auto';
 if(!s.chains||typeof s.chains!=='object')s.chains={};
 for(const p of Object.keys(PROV)){if(!Array.isArray(s.chains[p]))s.chains[p]=[];s.chains[p]=s.chains[p].filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().slice(0,120)).slice(0,5)}return s}
function saveSettings(s,stores){stores=stores||{};s=sanitizeSettings(s);
 const cfg={provider:s.provider,temperature:s.temperature,nCandles:s.nCandles,jsonMode:s.jsonMode,preview:s.preview,fallback:s.fallback,remember:s.remember,thinking:s.thinking,models:{},chains:{}};
 const keys={};for(const p of Object.keys(PROV)){cfg.models[p]=s.providers[p].model;keys[p]=s.providers[p].key;cfg.chains[p]=s.chains[p]}
 try{stores.local&&stores.local.setItem('aia_cfg',JSON.stringify(cfg))}catch(e){}
 const target=s.remember?stores.local:stores.session,other=s.remember?stores.session:stores.local;
 try{target&&target.setItem('aia_keys',JSON.stringify(keys));other&&other.removeItem('aia_keys')}catch(e){}}
A.loadSettings=loadSettings;A.saveSettings=saveSettings;A.sanitizeSettings=sanitizeSettings;
/* ---------- درخواست و پاسخ هر ارائه‌دهنده ---------- */
function buildRequest(provider,key,model,messages,opt){opt=opt||{};const P=PROV[provider];if(!P)throw new Error('ارائه‌دهنده نامعتبر: '+provider);
 if(P.kind==='openai'){
  const headers={'Content-Type':'application/json','Authorization':'Bearer '+key};
  if(provider==='openrouter'){const o=opt.origin;headers['HTTP-Referer']=(o&&/^https?:/.test(o))?o:'https://localhost';headers['X-Title']='Chart Pro'}
  const body={model,messages,temperature:opt.temperature!=null?opt.temperature:0.2,stream:false};
  if(opt.maxTokens)body.max_tokens=opt.maxTokens;
  if(opt.jsonMode)body.response_format={type:'json_object'};
  if(opt.reasoningEffort){if(provider==='openrouter')body.reasoning={effort:opt.reasoningEffort};else if(provider==='groq')body.reasoning_effort=opt.reasoningEffort}
  return{url:P.base+'/chat/completions',init:{method:'POST',headers,body:JSON.stringify(body)}}}
 const sys=messages.filter(m=>m.role==='system').map(m=>m.content).join('\n\n');
 const contents=messages.filter(m=>m.role!=='system').map(m=>({role:m.role==='assistant'?'model':'user',parts:[{text:m.content}]}));
 const gen={responseMimeType:'application/json'};if(!opt.omitTemperature)gen.temperature=opt.temperature!=null?opt.temperature:0.2;if(opt.thinkingLevel)gen.thinkingConfig={thinkingLevel:String(opt.thinkingLevel).toUpperCase()};if(opt.maxTokens)gen.maxOutputTokens=opt.maxTokens;
 const body={contents,generationConfig:gen};if(sys)body.systemInstruction={parts:[{text:sys}]};
 return{url:P.base+'/models/'+encodeURIComponent(model)+':generateContent',init:{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},body:JSON.stringify(body)}}}
A.buildRequest=buildRequest;
function mkErr(msg,extra){const e=new Error(msg);return Object.assign(e,extra||{})}
function parseResponse(provider,j){
 if(!j||typeof j!=='object')throw mkErr('پاسخ سرور قابل خواندن نبود');
 if(PROV[provider].kind==='openai'){
  if(j.error)throw mkErr('خطای ارائه‌دهنده: '+clean(j.error.message||JSON.stringify(j.error),200));
  const ch=j.choices&&j.choices[0];if(!ch||!ch.message)throw mkErr('پاسخ بدون choices');
  let c=ch.message.content;if(Array.isArray(c))c=c.map(p=>(p&&p.text)||'').join('');
  if(typeof c!=='string'||!c.trim())throw mkErr('پاسخ مدل خالی بود');return c}
 if(j.error)throw mkErr('خطای Gemini: '+clean(j.error.message||JSON.stringify(j.error),200));
 if(j.promptFeedback&&j.promptFeedback.blockReason)throw mkErr('درخواست توسط Gemini مسدود شد: '+clean(j.promptFeedback.blockReason,60));
 const cand=j.candidates&&j.candidates[0];const parts=cand&&cand.content&&cand.content.parts;
 if(!parts||!parts.length)throw mkErr('پاسخ Gemini خالی بود'+(cand&&cand.finishReason?' ('+clean(cand.finishReason,30)+')':''));
 const t=parts.map(p=>p.text||'').join('');if(!t.trim())throw mkErr('پاسخ Gemini خالی بود');return t}
A.parseResponse=parseResponse;
function httpError(status,body){let m='';try{const j=JSON.parse(body);m=clean((j.error&&(j.error.message||j.error))||j.message||'',160)}catch(e){m=clean(body,120)}
 const map={400:'درخواست نامعتبر (مدل یا پارامتر اشتباه؟)',401:'کلید API نامعتبر است',402:'اعتبار حساب کافی نیست',403:'دسترسی مجاز نیست (کلید یا منطقه)',404:'مدل یا آدرس پیدا نشد',408:'زمان درخواست تمام شد',429:'محدودیت تعداد درخواست (rate limit)'};
 const base=map[status]||(status>=500?'خطای سرور ارائه‌دهنده':'خطای HTTP '+status);
 return mkErr(base+' ['+status+']'+(m?': '+m:''),{status})}
A.httpError=httpError;
A._fetch=(...a)=>root.fetch(...a);A._sleep=ms=>new Promise(r=>setTimeout(r,ms));A._now=()=>Date.now();
A.health={};A.resetHealth=()=>{A.health={}};
A.capabilities=function(provider,model){const id=String(model||'').toLowerCase();const cap={maxCandles:null};
 if(provider==='groq'){if(/gpt-oss/.test(id))cap.maxCandles=100;else if(/llama-3\.3-70b/.test(id))cap.maxCandles=150}
 return cap};
let _store=null,_mu=null;A.setStore=s=>{_store=s};
const dayKey=()=>new Date(A._now()).toISOString().slice(0,10);
function uget(){let u=null;try{u=_store?JSON.parse(_store.getItem('aia_usage')||'null'):_mu}catch(e){}if(!u||u.day!==dayKey()||!u.n||typeof u.n!=='object')u={day:dayKey(),n:{}};return u}
function uset(u){try{if(_store)_store.setItem('aia_usage',JSON.stringify(u));else _mu=u}catch(e){}}
A.usageBump=(p,m)=>{const u=uget(),k=p+'/'+m;u.n[k]=(u.n[k]||0)+1;uset(u);return u.n[k]};
A.usageToday=(p,m)=>uget().n[p+'/'+m]||0;
A.rpdHint=(p,m)=>(p==='openrouter'&&/:free$/.test(String(m)))?50:null;
A.setFetch=f=>{A._fetch=f};A.setSleep=f=>{A._sleep=f};
async function callOnce(provider,key,model,messages,opt){
 const rq=buildRequest(provider,key,model,messages,opt);A.usageBump(provider,model);
 const ac=new AbortController();const timeout=opt.timeout||60000;let timedOut=false;
 const tm=setTimeout(()=>{timedOut=true;ac.abort()},timeout);
 const onAbort=()=>ac.abort();if(opt.signal){if(opt.signal.aborted)ac.abort();else opt.signal.addEventListener('abort',onAbort)}
 try{const res=await A._fetch(rq.url,Object.assign({},rq.init,{signal:ac.signal}));
  const txt=await res.text();
  if(!res.ok){const e=httpError(res.status,txt);const hd=n=>res.headers&&typeof res.headers.get==='function'?res.headers.get(n):null;const ra=parseFloat(hd('retry-after'));if(Number.isFinite(ra))e.retryAfter=ra;if(hd('x-ratelimit-remaining-requests')==='0')e.daily=true;throw e}
  let j;try{j=JSON.parse(txt)}catch(e){throw mkErr('پاسخ سرور JSON نبود')}
  return parseResponse(provider,j)}
 catch(e){
  if(opt.signal&&opt.signal.aborted)throw mkErr('لغو شد',{aborted:true});
  if(timedOut)throw mkErr('زمان انتظار تمام شد',{status:408});
  if(e.status!==undefined||e.message&&!(e instanceof TypeError))throw e;
  throw mkErr('خطای شبکه (اینترنت، فیلترینگ یا CORS)',{network:true})}
 finally{clearTimeout(tm);if(opt.signal)opt.signal.removeEventListener('abort',onAbort)}}
async function withRetry(provider,key,model,messages,opt){const delays=opt.delays||[800,2000];let last,stripped=false;
 for(let k=0;k<=delays.length;k++){
  try{return await callOnce(provider,key,model,messages,opt)}
  catch(e){last=e;if(e.aborted)throw e;
   if(e.status===400&&!stripped&&(opt.thinkingLevel||opt.reasoningEffort)&&/thinking|reasoning|effort|level|argument|unsupported/i.test(e.message||'')){stripped=true;const was=opt.thinkingLevel||opt.reasoningEffort;opt=Object.assign({},opt,{thinkingLevel:undefined,reasoningEffort:undefined});if(opt.onStrip){try{opt.onStrip({param:was,status:400,message:clean(e.message,120)})}catch(_){}}k--;continue}
   const retry=!e.daily&&!(e.retryAfter>15)&&(e.network||e.status===429||e.status===408||e.status>=500);
   if(!retry||k===delays.length)throw e;
   let wait=delays[k];if(e.retryAfter>0)wait=Math.min(e.retryAfter*1000,15000);
   if(opt.deadline&&A._now()+wait>=opt.deadline)throw e;
   if(opt.signal&&opt.signal.aborted)throw mkErr('لغو شد',{aborted:true});
   if(opt.onRetry){try{opt.onRetry({status:e.status,wait,attempt:k+1,max:delays.length})}catch(_){}}
   await A._sleep(wait)}}
 throw last}
A.callOnce=callOnce;A.withRetry=withRetry;
/* ---------- پرامپت ---------- */
const SYSTEM=`You are a chart-analysis assistant embedded in a trading chart app.
You receive compact market data (CHART_DATA) and the user's request. Reply with ONE JSON object only (no markdown):
{"message":"short explanation in the user's language (Persian by default)","decision":"none"|"buy"|"sell","actions":[ ... ]}
Action types (all candle indices "i","i1","i2" refer to the first number of each candle row in CHART_DATA.candles; prices must be realistic numbers inside the data range):
 {"type":"hline","price":N,"label":"text","color":"#rrggbb"}
 {"type":"trend","i1":N,"p1":N,"i2":N,"p2":N,"label":"text"}
 {"type":"zone","i1":N,"i2":N,"p1":N,"p2":N,"label":"text"}   // p1 upper price, p2 lower price
 {"type":"fib","i1":N,"p1":N,"i2":N,"p2":N}
 {"type":"signal","side":"buy"|"sell","i":N,"price":N,"sl":N,"tp":N,"label":"reason"}
 {"type":"clear","scope":"all"|"signals"|"lines"|"zones"|"last"}
Rules: use only the supplied data; never invent prices or indices; at most 12 actions; add a signal only if the data clearly supports it and state the reason in "label"/"message"; "decision" is your final trade stance: "none" means NO signal action and the message must say so, "buy"/"sell" means exactly one signal action in that direction; a signal requires explicit price (entry near a drawn level or zone edge, not chasing a move), sl and tp, with sl at least 0.5 ATR away and reward/risk at least 2; if these cannot be met use decision "none"; sl must be below price for buy and above for sell (reverse for tp). This is educational analysis, not financial advice. If the request needs no drawing, return "actions":[].`;
A.SYSTEM=SYSTEM;
function buildMessages(text,snap,history,extra){const msgs=[{role:'system',content:extra?SYSTEM+'\n\n'+String(extra):SYSTEM}];
 const h=(history||[]).filter(m=>m&&(m.role==='user'||m.role==='assistant')&&m.content).slice(-LIMITS.historyMsgs);
 for(const m of h)msgs.push({role:m.role,content:String(m.content).slice(0,1500)});
 msgs.push({role:'user',content:String(text).slice(0,2000)+'\n\nCHART_DATA:\n'+JSON.stringify(snap)});return msgs}
A.buildMessages=buildMessages;
/* ---------- پرسش کامل ---------- */
A.ask=async function(o){const{text,host,settings,history,signal}=o;const budget=o.budgetMs||90000,deadline=A._now()+budget,health=A.health;
 const say=t=>{try{o.onStatus&&o.onStatus(t)}catch(e){}};const lab=(p,m)=>PROV[p].label+' · '+m;
 const chain=[],add=(p,m)=>{if(m&&!chain.some(x=>x.p===p&&x.m===m))chain.push({p,m})};
 const sel=settings.provider;add(sel,settings.providers[sel].model);
 if(!o.single){for(const m of (settings.chains&&settings.chains[sel])||[])add(sel,m);
  if(settings.fallback)for(const p of ['gemini','groq','openrouter'])if(p!==sel&&settings.providers[p].key){add(p,settings.providers[p].model);for(const m of (settings.chains&&settings.chains[p])||[])add(p,m)}}
 let lastErr=null,candles=settings.nCandles,snap=null,snapN=0,ctx=null,messages=null;const warnings=[];
 for(let idx=0;idx<chain.length;idx++){const it=chain[idx],c=settings.providers[it.p];
  if(!c.key){lastErr=mkErr('کلید '+PROV[it.p].label+' وارد نشده است',{noKey:true});continue}
  const key=it.p+'/'+it.m,hh=health[key];
  if(hh&&hh.until>A._now()){say(lab(it.p,it.m)+' در مکث ('+hh.why+') — رد شد');lastErr=mkErr('مدل '+it.m+' موقتاً کنار گذاشته شده ('+hh.why+')',{paused:true});continue}
  if(A._now()>=deadline){lastErr=mkErr('سقف زمان کل تلاش‌ها ('+Math.round(budget/1000)+' ثانیه) تمام شد',{budget:true});break}
  const cap=A.capabilities(it.p,it.m);let n=candles;
  if(cap.maxCandles&&n>cap.maxCandles){n=cap.maxCandles;const w='تعداد کندل برای '+it.m+' به '+n+' محدود شد';if(!warnings.includes(w))warnings.push(w)}
  const t0=A._now();let thStripped=false;
  try{
   if(!snap||snapN!==n){const s0=host.getSnapshot(n);if(!s0||!s0.candles||!s0.candles.length)throw mkErr('داده چارت هنوز آماده نیست',{fatal:true});snap=s0;snapN=n;ctx=ctxFrom(snap);messages=buildMessages(text,snap,history,o.extraSystem)}
   say((idx>0?'تلاش با ':'ارسال به ')+lab(it.p,it.m)+' …');
   const th=settings.thinking&&settings.thinking!=='auto'?settings.thinking:null;
   const raw=await withRetry(it.p,c.key,it.m,messages,{temperature:settings.temperature,omitTemperature:it.p==='gemini'&&/^gemini-3/.test(it.m),jsonMode:settings.jsonMode,maxTokens:o.maxTokens||((th||(it.p==='gemini'&&/^gemini-3/.test(it.m)))?8000:2500),signal,origin:o.origin,delays:o.delays,
    timeout:Math.max(1000,Math.min(o.timeout||60000,deadline-A._now())),deadline,
    thinkingLevel:th&&it.p==='gemini'?th:undefined,reasoningEffort:th&&it.p!=='gemini'?th:undefined,
    onStrip:r=>{thStripped=true;say(lab(it.p,it.m)+': پارامتر تفکر پذیرفته نشد و حذف شد')},
    onRetry:r=>say(lab(it.p,it.m)+': خطای '+(r.status||'شبکه')+' — تلاش مجدد '+r.attempt+'/'+r.max+' پس از '+(Math.round(r.wait/100)/10)+' ثانیه')});
   const parsed=extractJSON(raw);let res;
   if(parsed)res=validate(parsed,ctx);else{res=validate({message:raw,actions:[]},ctx);res.warnings.push('خروجی مدل JSON نبود؛ فقط متن نمایش داده شد')}
   delete health[key];
   res.provider=it.p;res.model=it.m;res.raw=raw;res.ctx=ctx;res.snapBase=snap.base;res.candles=snap.candles.length;res.ms=A._now()-t0;
   res.usedFallback=it.p!==sel||it.m!==settings.providers[sel].model;res.attempted=chain.slice(0,idx+1).map(x=>x.p+'/'+x.m);
   const cnt=A.usageToday(it.p,it.m),hint=A.rpdHint(it.p,it.m);res.usage={count:cnt,hint};res.thinkingRequested=th||null;res.thinkingStripped=!!(th&&thStripped);
   if(res.thinkingStripped)res.warnings.push('پارامتر تفکر ('+th+') توسط مدل پذیرفته نشد؛ پاسخ بدون آن گرفته شد');
   res.warnings=warnings.concat(res.warnings);
   if(hint&&cnt>=Math.floor(hint*0.8))res.warnings.push('سهمیه‌ی روزانه‌ی تقریبی: '+cnt+' از '+hint+' درخواست برای '+it.m);
   return res}
  catch(e){lastErr=e;if(e.aborted||e.fatal)throw e;
   const h=health[key]||(health[key]={fails:0,until:0,why:''});
   const lim=e.status===429&&/tokens per minute|TPM/i.test(e.message||'')&&(()=>{const m=String(e.message).match(/Limit (\d+)[\s\S]*?Requested (\d+)/i);return !!(m&&+m[2]>+m[1])})();
   if((e.status===413||lim)&&n>50){candles=Math.max(50,Math.round(n*0.65));chain.splice(idx+1,0,{p:it.p,m:it.m});say('حجم درخواست زیاد بود؛ کندل‌ها به '+candles+' کاهش یافت');continue}
   const now=A._now();
   if(e.status===429&&e.daily){h.until=now+3600000;h.why='سقف روزانه'}
   else if(e.status===429||e.status===413){h.until=now+(e.retryAfter?Math.min(900,Math.max(5,e.retryAfter))*1000:60000);h.why=e.status===413?'توکن زیاد':'محدودیت نرخ'}
   else if(e.status>=500){h.until=now+120000;h.why='شلوغی/قطعی'}
   else if(e.status===404){h.until=now+3600000;h.why='مدل پیدا نشد'}
   else if(e.status===401||e.status===403){h.until=now+3600000;h.why='کلید/دسترسی'}
   else if(e.network||e.status===408){h.until=now+60000;h.why='شبکه'}
   if(e.status===429||e.status>=500||e.network){h.fails++;if(h.fails>=3){h.until=now+300000;h.why='چند شکست پشت‌سرهم'}}else h.fails=0;
   say(lab(it.p,it.m)+' ناموفق: '+clean(e.message,70));
   if(e.status===401||e.status===403)break}}
 throw lastErr||mkErr('درخواست ناموفق بود')};
/* ---------- محک: چند بار اجرا روی یک داده‌ی ثابت ---------- */
/* ---------- خط پایه‌ها ---------- */
A.percentile=function(dist,x){if(!dist||!dist.length||typeof x!=='number')return null;let lt=0,eq=0;for(const v of dist){if(v<x)lt++;else if(v===x)eq++}return Math.round((lt+0.5*eq)/dist.length*100)};
A.baseline=function(o){o=o||{};const assessor=o.assess||root.AIAssess;
 const snap=o.snap||(o.host&&o.host.getSnapshot(o.nCandles||120));
 if(!assessor||typeof assessor.assess!=='function'||!snap||!snap.candles||!snap.candles.length)return null;
 const ctx=ctxFrom(snap),n=Math.max(20,Math.min(1000,Math.round(o.samples||200))),rng=typeof o.rng==='function'?o.rng:Math.random,sc=[];
 for(let k=0;k<n;k++){const p=ctx.minLow+rng()*(ctx.maxHigh-ctx.minLow);
  try{const as=assessor.assess([{type:'hline',price:p}],snap);if(as&&typeof as.overall==='number'&&Number.isFinite(as.overall))sc.push(as.overall)}catch(e){}}
 if(sc.length<10)return null;sc.sort((a,b)=>a-b);const m=sc.length,q=f=>sc[Math.min(m-1,Math.floor(f*m))];
 return{n:m,candles:snap.candles.length,median:q(0.5),p90:q(0.9),mean:Math.round(sc.reduce((a,b)=>a+b,0)/m*10)/10,dist:sc}};
/* سطوح الگوریتمی ساده: خوشه‌ی سقف/کف‌های برجسته (پیووت ۳ کندلی)، بدون هیچ مدلی */
A.naiveLevels=function(snap,k){const c=snap&&snap.candles;k=Math.max(1,Math.min(8,Math.round(k||3)));if(!c||c.length<12)return[];
 let tr=0;for(let i=1;i<c.length;i++)tr+=Math.max(c[i][2]-c[i][3],Math.abs(c[i][2]-c[i-1][4]),Math.abs(c[i][3]-c[i-1][4]));const atr=tr/(c.length-1);if(!(atr>0))return[];
 const piv=[],W=3;for(let i=W;i<c.length-W;i++){let hi=true,lo=true;for(let d=1;d<=W;d++){if(c[i][2]<=c[i-d][2]||c[i][2]<=c[i+d][2])hi=false;if(c[i][3]>=c[i-d][3]||c[i][3]>=c[i+d][3])lo=false}
  if(hi)piv.push({p:c[i][2],i});if(lo)piv.push({p:c[i][3],i})}
 piv.sort((a,b)=>a.p-b.p);const cl=[];for(const x of piv){const L=cl[cl.length-1];if(L&&x.p-L.max<=0.5*atr){L.pts.push(x);L.max=x.p}else cl.push({pts:[x],max:x.p})}
 const last=c[c.length-1][4];
 const lv=cl.map(g=>({price:g.pts.reduce((s,x)=>s+x.p,0)/g.pts.length,n:g.pts.length,d:Math.abs(g.pts.reduce((s,x)=>s+x.p,0)/g.pts.length-last)}));
 lv.sort((a,b)=>b.n-a.n||a.d-b.d);return lv.slice(0,k).map(x=>({type:'hline',price:x.price,label:'naive×'+x.n}))};
A.naiveBaseline=function(o){o=o||{};const assessor=o.assess||root.AIAssess;const snap=o.snap||(o.host&&o.host.getSnapshot(o.nCandles||120));
 if(!assessor||typeof assessor.assess!=='function'||!snap||!snap.candles||!snap.candles.length)return null;
 const acts=A.naiveLevels(snap,o.k||3);if(!acts.length)return null;const as=assessor.assess(acts,snap);
 const sc=(as&&as.items?as.items.map(x=>x.score):[]).filter(x=>typeof x==='number');if(!sc.length)return null;
 return{k:acts.length,mean:Math.round(sc.reduce((a,b)=>a+b,0)/sc.length*10)/10,scores:sc,prices:acts.map(a=>a.price)}};
A.bench=async function(o){const runs=Math.max(1,Math.min(10,Math.round(o.runs||3))),assessor=o.assess||root.AIAssess;
 const snap=o.host.getSnapshot(o.settings.nCandles);if(!snap||!snap.candles||!snap.candles.length)throw mkErr('داده چارت هنوز آماده نیست');
 const frozen={};for(const k of Object.keys(o.host))frozen[k]=o.host[k];frozen.getSnapshot=()=>snap;
 const out={candles:snap.candles.length,combos:[]};
 if(o.baseline!==false){try{out.baseline=A.baseline({snap,assess:assessor,rng:o.rng,samples:o.baselineSamples})}catch(e){out.baseline=null}
  try{out.naive=A.naiveBaseline({snap,assess:assessor,k:o.naiveK||3})}catch(e){out.naive=null}}
 for(const cb of o.combos){const rec={provider:cb.provider,model:cb.model,effort:cb.effort||'auto',runs:[]};
  for(let i=0;i<runs;i++){if(o.signal&&o.signal.aborted)throw mkErr('لغو شد',{aborted:true});
   const S=sanitizeSettings(JSON.parse(JSON.stringify(o.settings)));S.provider=cb.provider;S.providers[cb.provider].model=cb.model;S.thinking=cb.effort||'auto';S.fallback=false;
   const t=A._now();let run;
   try{const res=await A.ask({text:o.text,host:frozen,settings:S,history:[],single:true,signal:o.signal,budgetMs:o.budgetMs,delays:o.delays,origin:o.origin,maxTokens:o.maxTokens});
    let as=res.assessment||null;if(!as&&assessor&&res.actions.length){try{as=assessor.assess(res.actions,snap)}catch(e){}}
    const hl=as?as.items.filter(x=>x.type==='hline'):[];
    run={ok:true,stripped:!!res.thinkingStripped,hl:hl.map(x=>x.score).filter(x=>typeof x==='number'),ms:A._now()-t,actions:res.actions.length,rejected:res.rejected.length,score:as?as.overall:null,dRate:hl.length?hl.filter(x=>x.grade==='D').length/hl.length:null}}
   catch(e){if(e.aborted)throw e;run={ok:false,ms:A._now()-t,error:clean(e.message,100),status:e.status||null}}
   rec.runs.push(run);if(i<runs-1&&o.gapMs)await A._sleep(o.gapMs)}
  const okr=rec.runs.filter(r=>r.ok),sc=okr.map(r=>r.score).filter(x=>typeof x==='number').sort((a,b)=>a-b),ds=okr.map(r=>r.dRate).filter(x=>typeof x==='number');
  const med=sc.length?(sc.length%2?sc[(sc.length-1)/2]:(sc[sc.length/2-1]+sc[sc.length/2])/2):null;
  rec.summary={ok:okr.length,fail:rec.runs.length-okr.length,median:med,min:sc.length?sc[0]:null,max:sc.length?sc[sc.length-1]:null,dRate:ds.length?ds.reduce((a,b)=>a+b,0)/ds.length:null,
   errors:Array.from(new Set(rec.runs.filter(r=>!r.ok).map(r=>r.error))).slice(0,3),avgMs:okr.length?Math.round(okr.reduce((a,r)=>a+r.ms,0)/okr.length):null,stripped:okr.filter(r=>r.stripped).length};
  {const hls=[].concat(...okr.map(r=>r.hl||[]));rec.summary.hlN=hls.length;rec.summary.hlMean=hls.length?Math.round(hls.reduce((a,b)=>a+b,0)/hls.length*10)/10:null;
   rec.summary.pct=(out.baseline&&med!=null)?A.percentile(out.baseline.dist,med):null;
   rec.summary.vsNaive=(out.naive&&rec.summary.hlMean!=null)?Math.round((rec.summary.hlMean-out.naive.mean)*10)/10:null}
  out.combos.push(rec);if(o.onProgress){try{o.onProgress(rec)}catch(e){}}}
 return out};
A.formatBench=function(out){const L=['محک روی '+out.candles+' کندل ثابت:'],B=out.baseline,N=out.naive;
 for(const c of out.combos){const s=c.summary;L.push('• '+c.model+' · تفکر '+c.effort+': موفق '+s.ok+'/'+c.runs.length+(s.median!=null?' · نمره‌ی کل میانه '+s.median+' (کمینه '+s.min+'، بیشینه '+s.max+')':'')+(s.dRate!=null?' · سطوح D: '+Math.round(s.dRate*100)+'٪':'')+(s.errors.length?' · خطا: '+s.errors.join(' | '):'')+(s.stripped?' · ⚠ پارامتر تفکر در '+s.stripped+' اجرا حذف شد (این ردیف تفکر واقعی نداشته)':'')
  +(s.pct!=null?' · بالاتر از '+s.pct+'٪ خطوط تصادفی'+(s.pct>=90?'':' (زیر ۹۰٪: تمایز از شانس قطعی نیست)'):'')
  +(s.hlMean!=null&&B?' · میانگین خطوط افقی مدل '+s.hlMean+' از '+s.hlN+' خط، در برابر '+B.mean+' برای تصادفی':'')
  +(s.vsNaive!=null?' · نسبت به الگوریتم ساده: '+(s.vsNaive>0?'+':'')+s.vsNaive+(Math.abs(s.vsNaive)<=10?' (تفاوت قطعی نیست)':''):''))}
 if(B)L.push('خط پایه‌ی شانس ('+B.n+' خط افقی تصادفی روی همین داده): میانه '+B.median+' · p90 '+B.p90+' · میانگین '+B.mean+' (مقایسه‌ی تقریبی؛ نمره‌ی کل مدل ناحیه و خط روند را هم شامل می‌شود؛ سیگنال در آن نیست)');
 else L.push('خط پایه‌ی شانس محاسبه نشد (سنجشگر در دسترس نیست).');
 if(N)L.push('الگوریتم ساده ('+N.k+' سطح از سقف/کف‌های برجسته، بدون مدل): میانگین '+N.mean+' · نمره‌ها '+N.scores.join('، ')+' (میانگین خطوط افقی مدل را با این مقایسه کنید؛ فاصله‌ی ≤۱۰ را تفاوت ندانید)');
 else if(B)L.push('الگوریتم ساده محاسبه نشد (پیووت کافی نبود).');
 L.push('نمونه‌ی کم است؛ برای نتیجه‌گیری چند بار تکرار کنید.');return L.join('\n')};
A.test=async function(provider,settings,opt){const c=settings.providers[provider];const t0=Date.now();opt=opt||{};
 if(!c||!c.key)throw mkErr('کلید '+PROV[provider].label+' وارد نشده است');
 const raw=await withRetry(provider,c.key,c.model,[{role:'user',content:'Reply with JSON only: {"message":"ok","actions":[]}'}],{temperature:0,maxTokens:60,delays:opt.delays||[],timeout:opt.timeout||20000,origin:opt.origin});
 return{ok:true,ms:Date.now()-t0,sample:clean(raw,80)}};
A.listModels=async function(provider,key,opt){opt=opt||{};const P=PROV[provider];let url,headers={};
 if(provider==='openrouter'){url=P.base+'/models'}
 else if(provider==='groq'){if(!key)throw mkErr('برای Groq کلید لازم است');url=P.base+'/models';headers.Authorization='Bearer '+key}
 else{if(!key)throw mkErr('برای Gemini کلید لازم است');url=P.base+'/models?pageSize=200';headers['x-goog-api-key']=key}
 const res=await A._fetch(url,{headers});const txt=await res.text();if(!res.ok)throw httpError(res.status,txt);const j=JSON.parse(txt);
 let ids=[];
 if(provider==='gemini')ids=(j.models||[]).filter(m=>!m.supportedGenerationMethods||m.supportedGenerationMethods.includes('generateContent')).map(m=>String(m.name||'').replace(/^models\//,''));
 else ids=(j.data||[]).map(m=>m.id);
 return ids.filter(Boolean).slice(0,600)};

/* ---------- پل به chart-pro: اگر host تابع getTechContext نداشته باشد، از متغیرهای سراسری چارت می‌خواند ---------- */
A._gv=n=>{try{return(0,eval)('typeof '+n+'!=="undefined"?'+n+':undefined')}catch(e){return undefined}};
A.bridge=function(){
 const gv=A._gv;
 const D=gv('D'),STR=gv('STRATS');if(!D||!D.c||!D.c.length||!STR)return null;
 const key=gv('strat'),S=STR[key],L=D.c.length,r6=x=>Number.isFinite(x)?+Number(x).toPrecision(6):null,i=L-2;
 const out={signal:null,lastAge:null,note:null,strategy:S&&S.name?String(S.name).replace(/\s+/g,' ').trim():null,facts:null,sym:gv('sym')||null,tf:gv('tf')||null};
 if(i>=60){try{
  const atr=gv('atrArr'),ema=gv('emaArr'),vw=gv('vwapArr'),rsi=gv('rsiA'),IND=gv('IND'),f={close:r6(D.c[i])};
  if(typeof atr==='function')f.atr14=r6(atr(D,L,14)[i]);
  if(typeof ema==='function'){const e=ema(D.c,L,9)[i];f.ema9=r6(e);f.priceVsEma9=D.c[i]>e?'above':'below'}
  if(typeof vw==='function'){const v=vw(D,L,0).v[i];f.vwap=r6(v);f.priceVsVwap=D.c[i]>v?'above':'below';if(f.ema9!=null)f.ema9VsVwap=f.ema9>f.vwap?'above':'below'}
  if(typeof rsi==='function')f.rsi14=r6(rsi(D.c,L,14)[i]);
  if(IND&&IND.adx&&typeof IND.adx.calc==='function'){const ad=IND.adx.calc(D,L,{len:14});f.adx14=r6(ad[0][i]);f.plusDI=r6(ad[1][i]);f.minusDI=r6(ad[2][i])}
  let hi=-Infinity,lo=Infinity;for(let k=i-55;k<i;k++){if(D.h[k]>hi)hi=D.h[k];if(D.l[k]<lo)lo=D.l[k]}
  if(Number.isFinite(hi)&&hi>lo)f.donchian55={upper:r6(hi),lower:r6(lo),pos:r6((D.c[i]-lo)/(hi-lo)),widthAtr:f.atr14?r6((hi-lo)/f.atr14):null};
  out.facts=f}catch(e){}}
 if(S&&S.run&&L>=200){try{const R=S.run(D,L-1),sg=R.sigs.filter(s=>!s.skip),s=sg[sg.length-1];
  if(s){const age=i-s.i;out.lastAge=age;
   if(age>=0&&age<=20){if(s.unc)out.note='آخرین سیگنال ('+(s.dir>0?'خرید':'فروش')+'، '+age+' کندل پیش) توسط تأییدکننده رد شد و در نظر گرفته نمی‌شود';
    else{const eff=gv('effCfg'),cfg=typeof eff==='function'?eff():null,dir=s.dir>0?1:-1,tp=cfg&&cfg.tpCap>0?s.entry+dir*cfg.tpCap*s.risk:null;
     out.signal={side:dir>0?'buy':'sell',entry:r6(s.entry),sl:r6(s.sl),tp:tp==null?null:r6(tp),age,state:(s.res&&s.res.status)||'pending',secondary:!!s.sec}}}}}catch(e){}}
 return out};
A.techContext=function(host){try{return host&&typeof host.getTechContext==='function'?host.getTechContext():A.bridge()}catch(e){return null}};
/* برچسب مخفف (بدون قیمت) و جزئیات استراتژی — جایگزین جعبه‌ی بزرگ روی چارت */
const AB={ev:'EV',evt:'VT',evd:'DC',evc:'CMB',evw:'EVW'};
A.chipText=function(){const gv=A._gv,I=gv('INFO');if(!I||!I.q)return null;const key=gv('strat'),D=gv('D'),ab=AB[key]||String(key||'?').toUpperCase().slice(0,4);
 let arrow='·';if(I.ls&&D&&D.c){const age=D.c.length-2-I.ls.i;if(age>=0&&age<=20)arrow=I.ls.dir>0?'▲':'▼'}
 const sum=I.q.sum,r=(sum>=0?'+':'−')+Math.abs(sum).toFixed(1)+'R';
 return ab+' '+arrow+' · '+I.shown+' · '+r+(I.cmb?' · ✓'+I.cmb.confirmed+' ×'+I.cmb.rejected:'')};
A.detailText=function(){const gv=A._gv,I=gv('INFO');if(!I)return'جزئیاتی نیست (استراتژی انتخاب نشده)';const q=I.q||{n:0,sum:0,wr:0,pf:0},L=[String(I.name||'')];
 L.push(I.shown+' سیگنال · '+q.n+' معامله بسته · '+q.sum.toFixed(1)+'R · برد '+q.wr.toFixed(0)+'٪ · PF '+(Number.isFinite(q.pf)?q.pf.toFixed(2):'∞'));
 if(I.cmb)L.push('تأییدشده '+I.cmb.confirmed+' · ردشده '+I.cmb.rejected+' ('+I.cmb.iss+' ← '+I.cmb.conf+'، '+I.cmb.mode+(I.cmb.mode==='window'?' '+I.cmb.win+' کندل':'')+')');
 if(I.dc)L.push('اصلی '+I.dc.main+' · فرعی '+I.dc.sec+' · در رنج '+I.dc.range+' · شکست‌های کانال '+I.dc.breaks);
 try{const af=gv('activeFilters'),ed=gv('exitDesc');if(typeof af==='function')L.push('فیلترها: '+af());if(typeof ed==='function')L.push('خروج: '+ed())}catch(e){}
 const RN=gv('REJN');if(I.rej&&RN){const r=Object.keys(RN).filter(k=>I.rej[k]).map(k=>RN[k]+' '+I.rej[k]).join(' · ');if(r)L.push('کندل‌های ردشده: '+r)}
 if(I.adj)L.push('حد ضرر تعدیل‌شده: '+I.adj);if(I.ov)L.push('هم‌پوشان: '+I.ov);L.push('بک‌تست نمادین است، نه توصیه‌ی معامله.');return L.join('\n')};
/* ---------- کارت تصمیم: پیشنهاد مستقل AI + نظر درباره‌ی سیگنال تکنیکال ---------- */
A.cardStatus=function(techSide,aiSide,verdict){
 if(techSide&&aiSide)return(techSide===aiSide&&verdict!=='disagree')?'agree':'conflict';
 if(techSide)return verdict==='disagree'?'conflict':'tech_only';
 if(aiSide)return'ai_only';return'none'};
const DECIDE_SYS='Additional optional output field for review requests: "review":{"verdict":"agree"|"disagree"|"neutral","reasons":["up to 3 short reasons in the user\'s language, based only on CHART_DATA"],"risk":"one short sentence about the main risk"}. Include "review" only when asked to review a strategy signal; otherwise omit it.';
const OWN_TEXT=facts=>'Independent view. Decide whether CHART_DATA supports a trade now. The last row of candles is the still-forming candle; the last CLOSED candle is the row before it. Use "decision":"none" unless a clear setup exists. If buy or sell, include exactly one signal action (i = index of the last closed candle, entry price near the last close or a nearby level, sl, tp) and a short reason in "message". Do not draw any other shape. Locally computed facts at the last closed candle: '+facts;
const REV_TEXT=(sig,facts)=>'A rule-based strategy produced this signal on or near the last closed candle (the row before the final, still-forming row): '+sig+'. Locally computed facts: '+facts+'. Review the signal using CHART_DATA only. Set "decision":"none" and "actions":[]; include a "review" object (verdict, up to 3 reasons, one risk). "message" is a one-sentence summary.';
A.decide=async function(o){
 const host=o.host,settings=o.settings,mode=o.mode==='fast'?'fast':'indep',say=t=>{try{o.onStatus&&o.onStatus(t)}catch(e){}};
 const tech=A.techContext(host)||{signal:null,facts:null};
 const facts=JSON.stringify(tech.facts||{}),sigJson=JSON.stringify(tech.signal||null),hasTech=!!tech.signal;
 const blind=Object.assign({},host,{getSnapshot:n=>{const s=host.getSnapshot(n);if(s)s.strategy=null;return s}});
 const base={settings,history:[],signal:o.signal,origin:o.origin,onStatus:o.onStatus,delays:o.delays,timeout:o.timeout,budgetMs:o.budgetMs,single:o.single,maxTokens:o.maxTokens};
 let own=null,rev=null,calls=0;
 if(mode==='fast'&&hasTech){say('تحلیل ترکیبی (۱ درخواست) …');own=await A.ask(Object.assign({},base,{host,text:OWN_TEXT(facts)+' ALSO: '+REV_TEXT(sigJson,facts).replace('Set "decision":"none" and "actions":[]; include','Keep your own independent "decision"/signal above, and include'),extraSystem:DECIDE_SYS}));rev=own;calls=1}
 else{say('نظر مستقل AI …');own=await A.ask(Object.assign({},base,{host:blind,text:OWN_TEXT(facts)}));calls=1;
  if(hasTech){say('بررسی سیگنال تکنیکال …');rev=await A.ask(Object.assign({},base,{host,text:REV_TEXT(sigJson,facts),extraSystem:DECIDE_SYS}));calls=2}}
 const warnings=[].concat(own.warnings||[]);if(rev&&rev!==own)for(const w of rev.warnings||[])if(!warnings.includes(w))warnings.push(w);
 const want=own.decision==='buy'||own.decision==='sell';
 const aiSig=want?(own.actions.find(a=>a.type==='signal')||null):null;
 if(want&&!aiSig)warnings.push('AI پیشنهاد '+(own.decision==='buy'?'خرید':'فروش')+' داد ولی سیگنال معتبر نبود'+(own.rejected&&own.rejected.length?': '+own.rejected.slice(0,2).map(x=>x.reason).join(' | '):''));
 const review=hasTech&&rev?rev.review:null;if(hasTech&&!review)warnings.push('AI نظر ساختاریافته درباره‌ی سیگنال تکنیکال نداد');
 const techSide=hasTech?tech.signal.side:null,aiSide=aiSig?aiSig.side:null,verdict=review?review.verdict:null;
 const card={t:A._now(),mode,calls,tech:tech.signal,techInfo:{strategy:tech.strategy||null,lastAge:tech.lastAge==null?null:tech.lastAge,note:tech.note||null,facts:tech.facts||null},ai:aiSig,aiDecision:own.decision,aiMessage:own.message||'',review,
  status:A.cardStatus(techSide,aiSide,verdict),warnings,snapBase:own.snapBase,models:[own.model].concat(rev&&rev!==own?[rev.model]:[]).filter(Boolean)};
 try{A.journal.add({t:card.t,sym:tech.sym||null,tf:tech.tf||null,status:card.status,techSide,aiSide,verdict,mode,ai:aiSig?{price:aiSig.price,sl:aiSig.sl,tp:aiSig.tp}:null,tech:hasTech?{entry:tech.signal.entry,sl:tech.signal.sl}:null,last:tech.facts?tech.facts.close:null})}catch(e){}
 return card};
A.journal={key:'aia_journal',max:200,
 list(){try{const j=JSON.parse((_store&&_store.getItem(this.key))||'null');return Array.isArray(j)?j:(this._m||[])}catch(e){return this._m||[]}},
 add(r){const l=this.list().concat([r]).slice(-this.max);this._m=l;try{if(_store)_store.setItem(this.key,JSON.stringify(l))}catch(e){}return l.length},
 clear(){this._m=[];try{if(_store)_store.removeItem(this.key)}catch(e){}}};
/* ---------- اعمال روی چارت ---------- */
let uid=0;const nid=()=>'ai'+(++uid)+'_'+Math.random().toString(36).slice(2,6);
function toShape(a,base,host){const s={id:nid(),type:a.type,label:a.label,color:a.color};
 if(a.type==='hline'){s.price=a.price}
 else if(a.type==='signal'){s.side=a.side;s.price=a.price;s.sl=a.sl;s.tp=a.tp;s.i1=base+a.i;s.t1=host.timeOf(base+a.i)}
 else{s.i1=base+a.i1;s.i2=base+a.i2;s.t1=host.timeOf(s.i1);s.t2=host.timeOf(s.i2);s.p1=a.p1;s.p2=a.p2}
 return s}
A.apply=function(res,host,opt){const batch=opt.batch,pend=!!opt.pending;const clears=[];let added=0;
 for(const a of res.actions){
  if(a.type==='clear'){clears.push(a.scope);continue}
  const sh=toShape(a,res.snapBase,host);sh.batch=batch;sh.pending=pend;host.addShape(sh);added++}
 if(!pend)for(const sc of clears)host.clear(sc,{except:batch});
 return{added,clears}};
A.commit=function(batch,clears,host){for(const sc of clears||[])host.clear(sc,{except:batch});host.setPending(batch,false)};
A.discard=function(batch,host){host.removeBatch(batch)};
A.summary=function(res){const c={};for(const a of res.actions)c[a.type]=(c[a.type]||0)+1;
 const nm={hline:'خط افقی',trend:'خط روند',zone:'ناحیه',fib:'فیبوناچی',signal:'سیگنال',clear:'پاک‌سازی'};
 return Object.keys(c).map(k=>c[k]+' '+nm[k]).join('، ')};
/* ---------- رابط کاربری ---------- */
A.init=function(host,opt){opt=opt||{};if(typeof document==='undefined')return A;
 const doc=document,stores={local:(()=>{try{return root.localStorage}catch(e){return null}})(),session:(()=>{try{return root.sessionStorage}catch(e){return null}})()};
 const S=loadSettings(stores);A.setStore(stores.local);A.settings=S;A.host=host;
 const st={history:[],batches:[],busy:false,ac:null,models:{}};A.state=st;
 const el=(tag,props,kids)=>{const e=doc.createElement(tag);if(props)for(const k in props){if(k==='text')e.textContent=props[k];else if(k==='list'||k==='for')e.setAttribute(k,props[k]);else if(k==='class')e.className=props[k];else if(k==='style')e.style.cssText=props[k];else e[k]=props[k]}(kids||[]).forEach(c=>e.appendChild(c));return e};
 const css=doc.createElement('style');css.textContent=`
#aia-btn{position:fixed;left:12px;bottom:32px;z-index:60;background:#2962ff;color:#fff;border:0;border-radius:20px;padding:8px 14px;cursor:pointer;font-size:13px;box-shadow:0 2px 10px #0008}
#aia-panel{position:fixed;left:12px;bottom:70px;width:min(380px,96vw);height:min(560px,72vh);z-index:60;background:#1e222d;border:1px solid #363a45;border-radius:10px;display:none;flex-direction:column;box-shadow:0 8px 30px #000a;color:#d1d4dc;font:13px/1.5 sans-serif;direction:rtl}
#aia-panel *{box-sizing:border-box}#aia-panel input,#aia-panel select,#aia-panel textarea,#aia-panel button{background:#131722;color:#d1d4dc;border:1px solid #363a45;border-radius:4px;padding:4px 8px;font-size:12px;font-family:inherit}
#aia-panel button{cursor:pointer}#aia-panel button:hover{background:#2a2e39}#aia-panel button.pri{background:#2962ff;border-color:#2962ff;color:#fff}
.aia-h{display:flex;gap:4px;padding:6px;border-bottom:1px solid #2a2e39;align-items:center}.aia-h select{width:104px}.aia-h input{flex:1;min-width:0;direction:ltr}
#aia-set{display:none;padding:8px;border-bottom:1px solid #2a2e39;max-height:50%;overflow:auto}#aia-set label{display:flex;gap:6px;align-items:center;margin:4px 0}#aia-set label span{width:92px;flex:none;color:#9aa4b2}#aia-set input[type=text],#aia-set input[type=password],#aia-set input[type=number]{flex:1;min-width:0;direction:ltr}
#aia-msgs{flex:1;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:6px}
.aia-m{padding:6px 9px;border-radius:8px;max-width:92%;white-space:pre-wrap;word-break:break-word}.aia-u{background:#2a3350;align-self:flex-start}.aia-a{background:#262a35;align-self:flex-end}.aia-e{background:#4a1f1f;align-self:flex-end;color:#ffb4ab}.aia-s{color:#8a91a0;font-size:11px;align-self:center}
.aia-sm{color:#8a91a0;font-size:11px;margin-top:4px}.aia-act{display:flex;gap:6px;margin-top:6px}
.aia-q{display:flex;gap:4px;flex-wrap:wrap;padding:4px 6px}.aia-q button{font-size:11px;padding:2px 6px}
.aia-in{display:flex;gap:4px;padding:6px;border-top:1px solid #2a2e39}.aia-in textarea{flex:1;height:44px;resize:none}
.aia-pick{width:100%;max-width:100%;align-self:stretch;white-space:normal}.aia-pick .aia-pl{max-height:200px;overflow:auto;direction:ltr;font-size:11px;border:1px solid #363a45;border-radius:4px;margin-top:4px}.aia-pick .aia-pi{padding:4px 6px;cursor:pointer;border-bottom:1px solid #2a2e39}.aia-pick .aia-pi:hover{background:#2a2e39}.aia-pick .aia-pi.cur{background:#2a3350}
#aia-card{display:none;border-bottom:1px solid #2a2e39;padding:6px 8px;max-height:46%;overflow:auto;background:#1a1e29}
.aia-ch{display:flex;gap:4px;align-items:center;margin-bottom:4px}.aia-ch b{flex:1}.aia-ch select{width:96px}
.aia-cs{border:1px solid #2a2e39;border-radius:6px;padding:4px 6px;margin:4px 0}.aia-ct{color:#8a91a0;font-size:11px;margin-bottom:2px}.aia-cv{white-space:pre-wrap;word-break:break-word;font-size:12px}
.aia-cst{font-weight:700;padding:5px 8px;border-radius:6px;margin:4px 0;background:#262a35}.aia-cw{color:#f0b90b;font-size:11px;margin-top:2px;white-space:pre-wrap}
.aia-det{color:#b2b5be;border-top:1px dashed #2a2e39;margin-top:4px;padding-top:4px}.aia-dbtn{margin-top:4px;font-size:11px}
#info.aia-chip{padding:2px 8px;white-space:nowrap;cursor:pointer;width:auto}`;
 doc.head.appendChild(css);
 const btn=el('button',{id:'aia-btn',text:'🤖 AI',title:'دستیار هوش مصنوعی چارت'});
 const provSel=el('select',{id:'aia-prov'});Object.keys(PROV).forEach(k=>provSel.appendChild(el('option',{value:k,text:PROV[k].label})));
 const modelIn=el('input',{id:'aia-model',type:'text',placeholder:'model id',list:'aia-models'});const dl=el('datalist',{id:'aia-models'});
 const gear=el('button',{text:'⚙',title:'تنظیمات',id:'aia-gear'}),closeB=el('button',{text:'✕',id:'aia-close'});
 const head=el('div',{class:'aia-h'},[provSel,modelIn,dl,gear,closeB]);
 const set=el('div',{id:'aia-set'});
 const keyIn={};
 for(const p of Object.keys(PROV)){keyIn[p]=el('input',{type:'password',placeholder:'API key',id:'aia-key-'+p,autocomplete:'off'});set.appendChild(el('label',null,[el('span',{text:'کلید '+PROV[p].label}),keyIn[p]]))}
 const tempIn=el('input',{type:'number',step:'0.1',min:'0',max:'2',id:'aia-temp'}),candIn=el('input',{type:'number',min:String(LIMITS.minCandles),max:String(LIMITS.maxCandles),id:'aia-cand'});
 const jsonCk=el('input',{type:'checkbox',id:'aia-json'}),prevCk=el('input',{type:'checkbox',id:'aia-prev'}),fbCk=el('input',{type:'checkbox',id:'aia-fb'}),remCk=el('input',{type:'checkbox',id:'aia-rem'}),thinkSel=el('select',{id:'aia-think'}),fbIn={};
 ['auto','low','medium','high'].forEach(v=>thinkSel.appendChild(el('option',{value:v,text:{auto:'خودکار',low:'کم',medium:'متوسط',high:'زیاد'}[v]})));
 for(const p of Object.keys(PROV))fbIn[p]=el('input',{type:'text',placeholder:'model-a, model-b',id:'aia-fb-'+p,autocomplete:'off'});
 for(const p of Object.keys(PROV))set.appendChild(el('label',null,[el('span',{text:'جایگزین '+PROV[p].label}),fbIn[p]]));
 set.appendChild(el('label',null,[el('span',{text:'عمق تفکر'}),thinkSel]));set.appendChild(el('label',null,[el('span',{text:'دمای مدل'}),tempIn]));set.appendChild(el('label',null,[el('span',{text:'تعداد کندل'}),candIn]));
 set.appendChild(el('label',null,[jsonCk,el('span',{text:'حالت JSON (response_format)',style:'width:auto'})]));
 set.appendChild(el('label',null,[prevCk,el('span',{text:'پیش‌نمایش قبل از اعمال',style:'width:auto'})]));
 set.appendChild(el('label',null,[fbCk,el('span',{text:'جایگزینی خودکار ارائه‌دهنده',style:'width:auto'})]));
 set.appendChild(el('label',null,[remCk,el('span',{text:'کلیدها را در مرورگر ذخیره کن',style:'width:auto'})]));
 set.appendChild(el('div',{class:'aia-act'},[el('button',{text:'ذخیره',class:'pri',id:'aia-save'}),el('button',{text:'تست اتصال',id:'aia-test'}),el('button',{text:'دریافت لیست مدل‌ها',id:'aia-lm'}),el('button',{text:'محک ۳×۲',id:'aia-bench',title:'مدل فعلی را ۳ بار با تفکر خودکار و ۳ بار با تفکر متوسط روی یک داده‌ی ثابت می‌سنجد (۶ درخواست)'}),el('button',{text:'خط پایه‌ها',id:'aia-base',title:'نمره‌ی ۲۰۰ خط تصادفی و سطوح الگوریتمی ساده روی داده‌ی فعلی؛ بدون درخواست شبکه'})]));
 set.appendChild(el('div',{class:'aia-sm',text:'کلید فقط در مرورگر شما می‌ماند و مستقیم به ارائه‌دهنده ارسال می‌شود. با دیگران به اشتراک نگذارید.'}));
 const msgs=el('div',{id:'aia-msgs'});
 const quick=el('div',{class:'aia-q'});
 [['سطوح مهم','سطوح حمایت و مقاومت مهم را روی چارت بکش'],['ساختار روند','ساختار روند و ناحیه‌های مهم قیمت را رسم کن'],['سیگنال؟','اگر داده‌ها یک ستاپ معتبر نشان می‌دهند سیگنال با حد ضرر و هدف بگذار؛ وگرنه توضیح بده'],['فیبوناچی','فیبوناچی آخرین موج اصلی را رسم کن']].forEach(([l,p])=>quick.appendChild(el('button',{text:l,onclick:()=>{ta.value=p;send()}})));
 quick.appendChild(el('button',{text:'↶ واگرد',onclick:()=>undo()}));quick.appendChild(el('button',{text:'🗑 پاک‌کردن AI',onclick:()=>{host.clear('all',{});addSys('همه ترسیم‌های AI پاک شد')}}));
 const ta=el('textarea',{id:'aia-in',placeholder:'درخواست خود را بنویسید… (Enter = ارسال)'});const sendB=el('button',{text:'ارسال',class:'pri',id:'aia-send'}),stopB=el('button',{text:'■',id:'aia-stop',style:'display:none',title:'توقف'});
 const inRow=el('div',{class:'aia-in'},[ta,sendB,stopB]);
 
 /* ---- کارت تصمیم (نمایش/مخفی با دکمه) ---- */
 const STATUS={agree:['✅ هم‌جهت: سیگنال تکنیکال و پیشنهاد AI یک جهت دارند','#26a69a'],conflict:['⚠ تعارض: جهت‌ها فرق دارند یا AI با سیگنال تکنیکال مخالف است','#f0b90b'],tech_only:['فقط سیگنال تکنیکال دارد؛ AI پیشنهاد جدایی ندارد','#8a91a0'],ai_only:['فقط AI پیشنهاد دارد؛ سیگنال تکنیکال فعلی نیست','#8a91a0'],none:['هیچ‌کدام سیگنالی ندارند','#8a91a0']};
 const sideFa=s=>s==='buy'?'خرید':'فروش',STATE_FA={pending:'در انتظار ورود',open:'باز',win:'بسته با سود',loss:'بسته با ضرر',be:'سر‌به‌سر',timeout:'بسته با زمان'},VERD_FA={agree:'موافق',disagree:'مخالف',neutral:'خنثی'};
 const fnum=v=>Number.isFinite(+v)&&v!==null?String(+Number(v).toPrecision(7)):'-';
 const cTech=el('div',{class:'aia-cv',id:'aia-c-tech'}),cAi=el('div',{class:'aia-cv',id:'aia-c-ai'}),cRev=el('div',{class:'aia-cv',id:'aia-c-rev'}),cSt=el('div',{class:'aia-cst',id:'aia-c-st',text:'برای دیدن وضعیت، «تحلیل کن» را بزنید'}),cWarn=el('div',{class:'aia-cw',id:'aia-c-warn'}),cFoot=el('div',{class:'aia-sm',id:'aia-c-foot'});
 const cDet=el('div',{class:'aia-cv aia-det',id:'aia-c-det',style:'display:none'}),cDetBtn=el('button',{text:'▸ جزئیات استراتژی',class:'aia-dbtn',id:'aia-c-detbtn'});let detOpen=false;cDet.style.display='none';
 function showDet(){cDet.textContent=A.detailText()}
 cDetBtn.onclick=()=>{detOpen=!detOpen;cDet.style.display=detOpen?'block':'none';cDetBtn.textContent=(detOpen?'▾':'▸')+' جزئیات استراتژی';if(detOpen)showDet()};
 const cMode=el('select',{id:'aia-c-mode',title:'مستقل: دو درخواست جدا (AI هنگام پیشنهاد، سیگنال تکنیکال را نمی‌بیند). سریع: یک درخواست.'});
 [['indep','مستقل (۲ درخواست)'],['fast','سریع (۱ درخواست)']].forEach(([v,l])=>cMode.appendChild(el('option',{value:v,text:l})));
 const cGo=el('button',{text:'تحلیل کن',class:'pri',id:'aia-c-go'}),cRef=el('button',{text:'↻',id:'aia-c-ref',title:'به‌روزرسانی سیگنال تکنیکال (بدون درخواست به AI)'}),cDraw=el('button',{text:'رسم پیشنهاد AI',id:'aia-c-draw',disabled:true});
 const sec=(t,v)=>el('div',{class:'aia-cs'},[el('div',{class:'aia-ct',text:t}),v]);
 const card=el('div',{id:'aia-card'},[el('div',{class:'aia-ch'},[el('b',{text:'🧭 کارت تصمیم'}),cMode,cGo,cRef]),sec('۱. سیگنال تکنیکال (استراتژی انتخاب‌شده)',el('div',null,[cTech,cDetBtn,cDet])),sec('۲. پیشنهاد مستقل AI',cAi),sec('۳. نظر AI درباره‌ی سیگنال تکنیکال',cRev),cSt,el('div',{class:'aia-act'},[cDraw]),cWarn,cFoot,el('div',{class:'aia-sm',text:'وضعیت توافق را کد حساب می‌کند، نه AI. اطلاعات آموزشی است، نه توصیه‌ی معامله.'})]);
 let lastCard=null,cardOpen=false;try{cardOpen=(stores.local&&stores.local.getItem('aia_card'))==='1'}catch(e){}
 const cardBtn=el('button',{text:'🧭 کارت تصمیم',id:'aia-cardbtn',title:'نمایش یا مخفی‌کردن کارت تصمیم'});quick.appendChild(cardBtn);
 function techText(t){if(!t)return'اطلاعات تکنیکال در دسترس نیست';const s=t.signal;
  if(s)return(t.strategy||'استراتژی')+'\n'+sideFa(s.side)+' · ورود '+fnum(s.entry)+' · SL '+fnum(s.sl)+(s.tp?' · TP '+fnum(s.tp):'')+'\n'+(s.age===0?'روی آخرین کندل بسته':s.age+' کندل پیش')+' · '+(STATE_FA[s.state]||s.state||'');
  return(t.strategy||'استراتژی انتخاب نشده')+'\n'+(t.note||('سیگنال تازه‌ای نیست'+(t.lastAge!=null?' (آخرین سیگنال '+t.lastAge+' کندل پیش)':'')))}
 function showTech(){const t=A.techContext(host);cTech.textContent=techText(t);if(detOpen)showDet();return t}
 function showCard(c){lastCard=c;cTech.textContent=techText({signal:c.tech,strategy:c.techInfo.strategy,lastAge:c.techInfo.lastAge,note:c.techInfo.note});if(detOpen)showDet();
  if(c.ai)cAi.textContent=sideFa(c.ai.side)+' · ورود '+fnum(c.ai.price)+' · SL '+fnum(c.ai.sl)+' · TP '+fnum(c.ai.tp)+' · R:R '+(Math.abs(c.ai.tp-c.ai.price)/Math.max(1e-12,Math.abs(c.ai.price-c.ai.sl))).toFixed(1)+(c.ai.label?'\n'+c.ai.label:'')+(c.aiMessage?'\n'+c.aiMessage:'');
  else cAi.textContent='پیشنهادی ندارد'+(c.aiMessage?'\n'+c.aiMessage:'');
  if(!c.tech)cRev.textContent='سیگنال تکنیکالی برای بررسی نیست';
  else if(!c.review)cRev.textContent='AI نظر ساختاریافته نداد';
  else cRev.textContent=(VERD_FA[c.review.verdict]||c.review.verdict)+(c.review.reasons.length?'\n'+c.review.reasons.map(x=>'• '+x).join('\n'):'')+(c.review.risk?'\nریسک: '+c.review.risk:'');
  const stt=STATUS[c.status]||STATUS.none;cSt.textContent=stt[0];cSt.style.color=stt[1];
  cWarn.textContent=c.warnings.join('\n');cDraw.disabled=!c.ai;
  cFoot.textContent=(c.mode==='fast'?'سریع':'مستقل')+' · '+c.calls+' درخواست'+(c.models.length?' · '+c.models.join(' / '):'')+' · ثبت‌شده در دفترچه: '+A.journal.list().length}
 async function runDecide(){if(st.busy)return;readSettings();setBusy(true);st.ac=new AbortController();const wait=add('aia-s','… کارت تصمیم');
  try{const c=await A.decide({host,settings:S,mode:cMode.value,signal:st.ac.signal,origin:root.location&&root.location.origin,onStatus:t=>{wait.textContent='… '+t}});wait.remove();showCard(c)}
  catch(e){wait.remove();if(e.aborted)addSys('لغو شد');else add('aia-e',e.message||String(e))}
  finally{setBusy(false);st.ac=null}}
 cGo.onclick=runDecide;cRef.onclick=()=>{showTech()};
 cDraw.onclick=()=>{if(!lastCard||!lastCard.ai)return;const batch='b'+Date.now().toString(36)+Math.random().toString(36).slice(2,5);A.apply({actions:[lastCard.ai],snapBase:lastCard.snapBase},host,{batch,pending:false});st.batches.push(batch);addSys('پیشنهاد AI روی چارت رسم شد (با «↶ واگرد» برمی‌گردد)')};
 function setCard(v){cardOpen=!!v;card.style.display=cardOpen?'block':'none';cardBtn.className=cardOpen?'pri':'';try{if(stores.local)stores.local.setItem('aia_card',cardOpen?'1':'0')}catch(e){}if(cardOpen)showTech()}
 function toggleCard(){setCard(!cardOpen)}
 cardBtn.onclick=toggleCard;A.toggleCard=toggleCard;A.setCard=setCard;A.runDecide=runDecide;A.card={get open(){return cardOpen},get last(){return lastCard}};
 A.openCard=()=>{panel.style.display='flex';setCard(true)};
 /* جایگزینی جعبه‌ی بزرگ #info با برچسب مخفف (فقط اگر چارت renderInfo و INFO داشته باشد) */
 function chipInstall(){const infoEl=doc.getElementById('info'),orig=root.renderInfo;if(!infoEl||typeof orig!=='function'||orig.__aia)return false;
  const w=function(){const r=orig.apply(this,arguments);try{A.chipUpdate()}catch(e){}return r};w.__aia=true;root.renderInfo=w;
  A.chipUpdate=function(){const t=A.chipText();if(!t)return;infoEl.textContent=t;infoEl.className=((infoEl.className||'').replace(/\baia-chip\b/g,'')+' aia-chip').trim();infoEl.title='کلیک: باز کردن کارت تصمیم';infoEl.onclick=()=>A.openCard();if(cardOpen&&detOpen)showDet()};
  try{A.chipUpdate()}catch(e){}return true}
 A.chipInstall=chipInstall;
 const panel=el('div',{id:'aia-panel'},[head,set,card,msgs,quick,inRow]);
 doc.body.appendChild(btn);doc.body.appendChild(panel);
 function fillSettings(){provSel.value=S.provider;modelIn.value=S.providers[S.provider].model;for(const p of Object.keys(PROV))keyIn[p].value=S.providers[p].key;tempIn.value=S.temperature;candIn.value=S.nCandles;jsonCk.checked=S.jsonMode;prevCk.checked=S.preview;fbCk.checked=S.fallback;remCk.checked=S.remember;thinkSel.value=S.thinking;for(const p of Object.keys(PROV))fbIn[p].value=(S.chains[p]||[]).filter(m=>m!==S.providers[p].model).join(', ')}
 function readSettings(){S.provider=provSel.value;S.providers[S.provider].model=modelIn.value.trim()||S.providers[S.provider].model;for(const p of Object.keys(PROV))S.providers[p].key=keyIn[p].value.trim();
  S.temperature=parseFloat(tempIn.value);S.nCandles=parseFloat(candIn.value);S.jsonMode=jsonCk.checked;S.preview=prevCk.checked;S.fallback=fbCk.checked;S.remember=remCk.checked;S.thinking=thinkSel.value;for(const p of Object.keys(PROV))S.chains[p]=fbIn[p].value.split(/[\s,]+/).filter(Boolean);sanitizeSettings(S);saveSettings(S,stores)}
 function setModels(p){dl.innerHTML='';(st.models[p]||[]).forEach(id=>dl.appendChild(el('option',{value:id})))}
 provSel.onchange=()=>{S.provider=provSel.value;modelIn.value=S.providers[S.provider].model;setModels(S.provider)};
 modelIn.onchange=()=>{S.providers[provSel.value].model=modelIn.value.trim()||S.providers[provSel.value].model;saveSettings(S,stores)};
 gear.onclick=()=>{set.style.display=set.style.display==='block'?'none':'block'};
 btn.onclick=()=>{panel.style.display=panel.style.display==='flex'?'none':'flex'};closeB.onclick=()=>{panel.style.display='none'};
 const add=(cls,text)=>{const m=el('div',{class:'aia-m '+cls,text});msgs.appendChild(m);msgs.scrollTop=msgs.scrollHeight;return m};
 const addSys=t=>add('aia-s',t);
 /* انتخابگر مدل: لیست جستجوپذیر داخل چت */
 function showModelPicker(provider,ids){
  const old=msgs.querySelector('.aia-pick');if(old)old.remove();
  const box=el('div',{class:'aia-m aia-a aia-pick'});
  const title=el('div',{class:'aia-sm',text:PROV[provider].label+' — '+ids.length+' مدل (برای انتخاب کلیک کنید)'});
  const q=el('input',{type:'text',placeholder:'جستجو… (مثلاً llama یا gemini)',style:'width:100%;direction:ltr',id:'aia-pq'});
  const row=el('div',{class:'aia-act'});const freeCk=el('input',{type:'checkbox',id:'aia-pfree'});
  if(provider==='openrouter')row.appendChild(el('label',{style:'display:flex;gap:4px;align-items:center'},[freeCk,el('span',{text:'فقط رایگان (:free)'})]));
  const cnt=el('span',{class:'aia-sm',id:'aia-pcnt'});row.appendChild(cnt);
  const closeP=el('button',{text:'بستن',onclick:()=>box.remove()});row.appendChild(closeP);
  const list=el('div',{class:'aia-pl',id:'aia-plist'});
  const draw=()=>{list.innerHTML='';const f=A.filterModels(ids,q.value,freeCk.checked);cnt.textContent=f.length+' مورد';
   f.slice(0,300).forEach(id=>{const it=el('div',{class:'aia-pi'+(id===S.providers[provider].model?' cur':''),text:id});
    it.onclick=()=>{modelIn.value=id;S.providers[provider].model=id;saveSettings(S,stores);addSys('مدل انتخاب شد: '+id);box.remove()};list.appendChild(it)});
   if(!f.length)list.appendChild(el('div',{class:'aia-pi',text:'موردی پیدا نشد'}))};
  q.oninput=draw;freeCk.onchange=draw;draw();
  [title,q,row,list].forEach(c=>box.appendChild(c));msgs.appendChild(box);msgs.scrollTop=msgs.scrollHeight;q.focus()}
 A.showModelPicker=showModelPicker;
 doc.getElementById('aia-save').onclick=()=>{readSettings();addSys('تنظیمات ذخیره شد')};
 doc.getElementById('aia-test').onclick=async()=>{readSettings();try{addSys('در حال تست '+PROV[S.provider].label+' ...');const r=await A.test(S.provider,S,{origin:root.location&&root.location.origin});addSys('اتصال موفق ✓ ('+r.ms+'ms)')}catch(e){add('aia-e',e.message)}};
 doc.getElementById('aia-bench').onclick=async()=>{if(st.busy)return;readSettings();setBusy(true);st.ac=new AbortController();const msg=add('aia-s','محک در حال اجرا … (۶ درخواست)');
  try{const p=S.provider,m=S.providers[p].model,tx=ta.value.trim()||'سه سطح مهم حمایت و مقاومت و یک ناحیه را رسم کن';
   const out=await A.bench({host,settings:S,text:tx,runs:3,gapMs:1500,signal:st.ac.signal,origin:root.location&&root.location.origin,combos:[{provider:p,model:m,effort:'auto'},{provider:p,model:m,effort:'medium'}],onProgress:r=>{msg.textContent='محک: '+r.effort+' کامل شد'}});
   msg.remove();add('aia-m aia-a',A.formatBench(out))}
  catch(e){msg.remove();if(e.aborted)addSys('محک لغو شد');else add('aia-e',e.message||String(e))}
  finally{setBusy(false);st.ac=null}};
 doc.getElementById('aia-base').onclick=()=>{readSettings();try{const sn=host.getSnapshot(S.nCandles),b=A.baseline({snap:sn}),nv=A.naiveBaseline({snap:sn});
  if(!b)addSys('خط پایه محاسبه نشد (داده یا سنجشگر ai-assess در دسترس نیست)');
  else add('aia-m aia-a','خط پایه‌ی شانس روی '+b.candles+' کندل: میانه '+b.median+' · p90 '+b.p90+' · میانگین '+b.mean+(nv?'\nالگوریتم ساده ('+nv.k+' سطح): میانگین '+nv.mean+' · نمره‌ها '+nv.scores.join('، '):'')+'\nمحک نمره‌ی مدل را با این‌ها مقایسه می‌کند.')}catch(e){add('aia-e',e.message||String(e))}};
 doc.getElementById('aia-lm').onclick=async()=>{readSettings();const p=S.provider;try{addSys('در حال دریافت لیست مدل‌های '+PROV[p].label+' ...');const ids=await A.listModels(p,S.providers[p].key);st.models[p]=ids;setModels(p);if(!ids.length)addSys('لیست خالی بود');else showModelPicker(p,ids)}catch(e){add('aia-e',e.message)}};
 function undo(){const b=st.batches.pop();if(!b){addSys('چیزی برای واگرد نیست');return}host.removeBatch(b);addSys('آخرین پاسخ AI برگردانده شد')}
 function setBusy(b){st.busy=b;sendB.disabled=b;stopB.style.display=b?'':'none'}
 async function send(){if(st.busy)return;const text=ta.value.trim();if(!text)return;ta.value='';add('aia-u',text);
  const lc=parseLocal(text);
  if(lc){if(lc.cmd==='undo')undo();else{host.clear(lc.scope,{});addSys('پاک شد: '+({all:'همه',signals:'سیگنال‌ها',lines:'خطوط',zones:'ناحیه‌ها'}[lc.scope]))}return}
  readSettings();setBusy(true);st.ac=new AbortController();const wait=add('aia-s','… در حال دریافت پاسخ');
  try{const res=await A.ask({text,host,settings:S,history:st.history,signal:st.ac.signal,origin:root.location&&root.location.origin,onStatus:t=>{wait.textContent='… '+t}});
   wait.remove();const batch='b'+Date.now().toString(36)+Math.random().toString(36).slice(2,5);
   const r=A.apply(res,host,{batch,pending:S.preview&&res.actions.some(a=>a.type!=='clear')});
   const m=add('aia-m aia-a',res.message||(res.actions.length?'انجام شد':'(پاسخ بدون متن)'));
   const info=[];if(res.actions.length)info.push((r.added?'رسم شد: ':'')+A.summary(res));if(res.model)info.push('مدل: '+res.model);if(res.usedFallback)info.push('جایگزین فعال شد');if(res.attempted&&res.attempted.length>1)info.push('تلاش‌ها: '+res.attempted.join(' → '));
   if(res.rejected.length)info.push(res.rejected.length+' فرمان رد شد: '+res.rejected.slice(0,3).map(x=>x.reason).join(' | '));
   if(res.warnings.length)info.push(res.warnings.join(' | '));
   if(info.length)m.appendChild(el('div',{class:'aia-sm',text:info.join(' — ')}));
   if(r.added&&S.preview){const acts=el('div',{class:'aia-act'});
    acts.appendChild(el('button',{text:'✓ اعمال',class:'pri',onclick:()=>{A.commit(batch,r.clears,host);st.batches.push(batch);acts.remove();addSys('اعمال شد')}}));
    acts.appendChild(el('button',{text:'✕ لغو',onclick:()=>{A.discard(batch,host);acts.remove();addSys('لغو شد')}}));m.appendChild(acts)}
   else if(r.added){st.batches.push(batch)}
   st.history.push({role:'user',content:text});st.history.push({role:'assistant',content:(res.message||'')+(res.actions.length?' [actions: '+A.summary(res)+']':'')});
   if(st.history.length>20)st.history.splice(0,st.history.length-20)}
  catch(e){wait.remove();if(e.aborted)addSys('لغو شد');else add('aia-e',e.message||String(e))}
  finally{setBusy(false);st.ac=null}}
 sendB.onclick=send;stopB.onclick=()=>{if(st.ac)st.ac.abort()};
 ta.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send()}});
 fillSettings();setCard(cardOpen);chipInstall();addSys('پیش از استفاده در ⚙ کلید یکی از سرویس‌ها را وارد کنید.');
 A.send=send;A.undo=undo;A.fillSettings=fillSettings;
 return A};
root.AIA=A;if(typeof module!=='undefined'&&module.exports)module.exports=A;
})(typeof window!=='undefined'?window:globalThis);