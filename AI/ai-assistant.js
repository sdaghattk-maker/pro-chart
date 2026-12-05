/* ai-assistant.js — دستیار چت هوش مصنوعی برای چارت (Gemini / Groq / OpenRouter)
   وابستگی ندارد. با AIA.init(host) به چارت وصل می‌شود. نسخه 1.1 */
(function(root){
'use strict';
const A={version:'1.1.0'};
const LIMITS={maxActions:30,maxLabel:40,maxMsg:3000,minCandles:30,maxCandles:300,historyMsgs:6};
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
 const out={message:'',actions:[],rejected:[],warnings:[]};
 if(Array.isArray(resp))resp={actions:resp};
 if(!resp||typeof resp!=='object'){out.rejected.push({action:null,reason:'پاسخ JSON معتبر نیست'});return out}
 out.message=cleanMsg(resp.message!=null?resp.message:(resp.text!=null?resp.text:(resp.analysis!=null?resp.analysis:'')),LIMITS.maxMsg);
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
   const ii=I(a.i,'i');if(ii.err){rej(ii.err);continue}
   let price=ctx.closes[ii.v];
   if(a.price!=null){const p=P(a.price,'price');if(p.err){rej(p.err);continue}price=p.v}
   const sg=Object.assign(base,{side,i:ii.v,price});
   if(a.sl!=null){const s=P(a.sl,'sl');if(s.err)out.warnings.push('sl نادیده گرفته شد: '+s.err);else if(side==='buy'?s.v<price:s.v>price)sg.sl=s.v;else out.warnings.push('sl در سمت اشتباه بود و نادیده گرفته شد')}
   if(a.tp!=null){const t=P(a.tp,'tp');if(t.err)out.warnings.push('tp نادیده گرفته شد: '+t.err);else if(side==='buy'?t.v>price:t.v<price)sg.tp=t.v;else out.warnings.push('tp در سمت اشتباه بود و نادیده گرفته شد')}
   out.actions.push(sg);continue}
 }
 return out}
A.validate=validate;
function ctxFrom(snap){const cs=snap.candles;let lo=Infinity,hi=-Infinity;const closes=[];
 for(const c of cs){if(c[3]<lo)lo=c[3];if(c[2]>hi)hi=c[2];closes.push(c[4])}
 return{n:cs.length,minLow:lo,maxHigh:hi,closes}}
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
const defaults=()=>({provider:'openrouter',temperature:0.2,nCandles:120,jsonMode:false,preview:true,fallback:true,remember:true,
 providers:{openrouter:{key:'',model:'openrouter/free'},groq:{key:'',model:'llama-3.3-70b-versatile'},gemini:{key:'',model:'gemini-2.0-flash'}}});
A.defaults=defaults;
function loadSettings(stores){const s=defaults();stores=stores||{};
 try{const c=JSON.parse((stores.local&&stores.local.getItem('aia_cfg'))||'null');
  if(c){for(const k of ['provider','temperature','nCandles','jsonMode','preview','fallback','remember'])if(c[k]!==undefined)s[k]=c[k];
   if(c.models)for(const p of Object.keys(PROV))if(c.models[p])s.providers[p].model=String(c.models[p])}}catch(e){}
 for(const st of [stores.local,stores.session]){try{const k=JSON.parse((st&&st.getItem('aia_keys'))||'null');if(k)for(const p of Object.keys(PROV))if(typeof k[p]==='string'&&k[p])s.providers[p].key=k[p]}catch(e){}}
 return sanitizeSettings(s)}
function sanitizeSettings(s){if(!PROV[s.provider])s.provider='openrouter';
 s.temperature=Math.min(2,Math.max(0,num(s.temperature)||0));s.nCandles=Math.min(LIMITS.maxCandles,Math.max(LIMITS.minCandles,Math.round(num(s.nCandles)||120)));
 s.jsonMode=!!s.jsonMode;s.preview=!!s.preview;s.fallback=!!s.fallback;s.remember=!!s.remember;return s}
function saveSettings(s,stores){stores=stores||{};s=sanitizeSettings(s);
 const cfg={provider:s.provider,temperature:s.temperature,nCandles:s.nCandles,jsonMode:s.jsonMode,preview:s.preview,fallback:s.fallback,remember:s.remember,models:{}};
 const keys={};for(const p of Object.keys(PROV)){cfg.models[p]=s.providers[p].model;keys[p]=s.providers[p].key}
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
  return{url:P.base+'/chat/completions',init:{method:'POST',headers,body:JSON.stringify(body)}}}
 const sys=messages.filter(m=>m.role==='system').map(m=>m.content).join('\n\n');
 const contents=messages.filter(m=>m.role!=='system').map(m=>({role:m.role==='assistant'?'model':'user',parts:[{text:m.content}]}));
 const gen={temperature:opt.temperature!=null?opt.temperature:0.2,responseMimeType:'application/json'};if(opt.maxTokens)gen.maxOutputTokens=opt.maxTokens;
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
A._fetch=(...a)=>root.fetch(...a);A._sleep=ms=>new Promise(r=>setTimeout(r,ms));
A.setFetch=f=>{A._fetch=f};A.setSleep=f=>{A._sleep=f};
async function callOnce(provider,key,model,messages,opt){
 const rq=buildRequest(provider,key,model,messages,opt);
 const ac=new AbortController();const timeout=opt.timeout||60000;let timedOut=false;
 const tm=setTimeout(()=>{timedOut=true;ac.abort()},timeout);
 const onAbort=()=>ac.abort();if(opt.signal){if(opt.signal.aborted)ac.abort();else opt.signal.addEventListener('abort',onAbort)}
 try{const res=await A._fetch(rq.url,Object.assign({},rq.init,{signal:ac.signal}));
  const txt=await res.text();
  if(!res.ok)throw httpError(res.status,txt);
  let j;try{j=JSON.parse(txt)}catch(e){throw mkErr('پاسخ سرور JSON نبود')}
  return parseResponse(provider,j)}
 catch(e){
  if(opt.signal&&opt.signal.aborted)throw mkErr('لغو شد',{aborted:true});
  if(timedOut)throw mkErr('زمان انتظار تمام شد',{status:408});
  if(e.status!==undefined||e.message&&!(e instanceof TypeError))throw e;
  throw mkErr('خطای شبکه (اینترنت، فیلترینگ یا CORS)',{network:true})}
 finally{clearTimeout(tm);if(opt.signal)opt.signal.removeEventListener('abort',onAbort)}}
async function withRetry(provider,key,model,messages,opt){const delays=opt.delays||[800,2000];let last;
 for(let k=0;k<=delays.length;k++){
  try{return await callOnce(provider,key,model,messages,opt)}
  catch(e){last=e;if(e.aborted)throw e;const retry=e.network||e.status===429||e.status===408||(e.status>=500);
   if(!retry||k===delays.length)throw e;await A._sleep(delays[k])}}
 throw last}
A.callOnce=callOnce;A.withRetry=withRetry;
/* ---------- پرامپت ---------- */
const SYSTEM=`You are a chart-analysis assistant embedded in a trading chart app.
You receive compact market data (CHART_DATA) and the user's request. Reply with ONE JSON object only (no markdown):
{"message":"short explanation in the user's language (Persian by default)","actions":[ ... ]}
Action types (all candle indices "i","i1","i2" refer to the first number of each candle row in CHART_DATA.candles; prices must be realistic numbers inside the data range):
 {"type":"hline","price":N,"label":"text","color":"#rrggbb"}
 {"type":"trend","i1":N,"p1":N,"i2":N,"p2":N,"label":"text"}
 {"type":"zone","i1":N,"i2":N,"p1":N,"p2":N,"label":"text"}   // p1 upper price, p2 lower price
 {"type":"fib","i1":N,"p1":N,"i2":N,"p2":N}
 {"type":"signal","side":"buy"|"sell","i":N,"price":N,"sl":N,"tp":N,"label":"reason"}
 {"type":"clear","scope":"all"|"signals"|"lines"|"zones"|"last"}
Rules: use only the supplied data; never invent prices or indices; at most 12 actions; add a signal only if the data clearly supports it and state the reason in "label"/"message"; sl must be below price for buy and above for sell (reverse for tp). This is educational analysis, not financial advice. If the request needs no drawing, return "actions":[].`;
A.SYSTEM=SYSTEM;
function buildMessages(text,snap,history){const msgs=[{role:'system',content:SYSTEM}];
 const h=(history||[]).filter(m=>m&&(m.role==='user'||m.role==='assistant')&&m.content).slice(-LIMITS.historyMsgs);
 for(const m of h)msgs.push({role:m.role,content:String(m.content).slice(0,1500)});
 msgs.push({role:'user',content:String(text).slice(0,2000)+'\n\nCHART_DATA:\n'+JSON.stringify(snap)});return msgs}
A.buildMessages=buildMessages;
/* ---------- پرسش کامل ---------- */
A.ask=async function(o){const{text,host,settings,history,signal}=o;
 const snap=host.getSnapshot(settings.nCandles);
 if(!snap||!snap.candles||!snap.candles.length)throw mkErr('داده چارت هنوز آماده نیست');
 const ctx=ctxFrom(snap);const messages=buildMessages(text,snap,history);
 const order=[settings.provider].concat(settings.fallback?Object.keys(PROV).filter(p=>p!==settings.provider&&settings.providers[p].key):[]);
 let lastErr=null;
 for(const p of order){const c=settings.providers[p];
  if(!c.key){lastErr=mkErr('کلید '+PROV[p].label+' وارد نشده است',{noKey:true});continue}
  try{const raw=await withRetry(p,c.key,c.model,messages,{temperature:settings.temperature,jsonMode:settings.jsonMode,maxTokens:o.maxTokens||2500,signal,origin:o.origin,delays:o.delays,timeout:o.timeout});
   const parsed=extractJSON(raw);let res;
   if(parsed)res=validate(parsed,ctx);else{res=validate({message:raw,actions:[]},ctx);res.warnings.push('خروجی مدل JSON نبود؛ فقط متن نمایش داده شد')}
   res.provider=p;res.raw=raw;res.ctx=ctx;res.snapBase=snap.base;res.usedFallback=p!==settings.provider;return res}
  catch(e){lastErr=e;if(e.aborted)throw e}}
 throw lastErr||mkErr('درخواست ناموفق بود')};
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
 const S=loadSettings(stores);A.settings=S;A.host=host;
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
.aia-pick{width:100%;max-width:100%;align-self:stretch;white-space:normal}.aia-pick .aia-pl{max-height:200px;overflow:auto;direction:ltr;font-size:11px;border:1px solid #363a45;border-radius:4px;margin-top:4px}.aia-pick .aia-pi{padding:4px 6px;cursor:pointer;border-bottom:1px solid #2a2e39}.aia-pick .aia-pi:hover{background:#2a2e39}.aia-pick .aia-pi.cur{background:#2a3350}`;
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
 const jsonCk=el('input',{type:'checkbox',id:'aia-json'}),prevCk=el('input',{type:'checkbox',id:'aia-prev'}),fbCk=el('input',{type:'checkbox',id:'aia-fb'}),remCk=el('input',{type:'checkbox',id:'aia-rem'});
 set.appendChild(el('label',null,[el('span',{text:'دمای مدل'}),tempIn]));set.appendChild(el('label',null,[el('span',{text:'تعداد کندل'}),candIn]));
 set.appendChild(el('label',null,[jsonCk,el('span',{text:'حالت JSON (response_format)',style:'width:auto'})]));
 set.appendChild(el('label',null,[prevCk,el('span',{text:'پیش‌نمایش قبل از اعمال',style:'width:auto'})]));
 set.appendChild(el('label',null,[fbCk,el('span',{text:'جایگزینی خودکار ارائه‌دهنده',style:'width:auto'})]));
 set.appendChild(el('label',null,[remCk,el('span',{text:'کلیدها را در مرورگر ذخیره کن',style:'width:auto'})]));
 set.appendChild(el('div',{class:'aia-act'},[el('button',{text:'ذخیره',class:'pri',id:'aia-save'}),el('button',{text:'تست اتصال',id:'aia-test'}),el('button',{text:'دریافت لیست مدل‌ها',id:'aia-lm'})]));
 set.appendChild(el('div',{class:'aia-sm',text:'کلید فقط در مرورگر شما می‌ماند و مستقیم به ارائه‌دهنده ارسال می‌شود. با دیگران به اشتراک نگذارید.'}));
 const msgs=el('div',{id:'aia-msgs'});
 const quick=el('div',{class:'aia-q'});
 [['سطوح مهم','سطوح حمایت و مقاومت مهم را روی چارت بکش'],['ساختار روند','ساختار روند و ناحیه‌های مهم قیمت را رسم کن'],['سیگنال؟','اگر داده‌ها یک ستاپ معتبر نشان می‌دهند سیگنال با حد ضرر و هدف بگذار؛ وگرنه توضیح بده'],['فیبوناچی','فیبوناچی آخرین موج اصلی را رسم کن']].forEach(([l,p])=>quick.appendChild(el('button',{text:l,onclick:()=>{ta.value=p;send()}})));
 quick.appendChild(el('button',{text:'↶ واگرد',onclick:()=>undo()}));quick.appendChild(el('button',{text:'🗑 پاک‌کردن AI',onclick:()=>{host.clear('all',{});addSys('همه ترسیم‌های AI پاک شد')}}));
 const ta=el('textarea',{id:'aia-in',placeholder:'درخواست خود را بنویسید… (Enter = ارسال)'});const sendB=el('button',{text:'ارسال',class:'pri',id:'aia-send'}),stopB=el('button',{text:'■',id:'aia-stop',style:'display:none',title:'توقف'});
 const inRow=el('div',{class:'aia-in'},[ta,sendB,stopB]);
 const panel=el('div',{id:'aia-panel'},[head,set,msgs,quick,inRow]);
 doc.body.appendChild(btn);doc.body.appendChild(panel);
 function fillSettings(){provSel.value=S.provider;modelIn.value=S.providers[S.provider].model;for(const p of Object.keys(PROV))keyIn[p].value=S.providers[p].key;tempIn.value=S.temperature;candIn.value=S.nCandles;jsonCk.checked=S.jsonMode;prevCk.checked=S.preview;fbCk.checked=S.fallback;remCk.checked=S.remember}
 function readSettings(){S.provider=provSel.value;S.providers[S.provider].model=modelIn.value.trim()||S.providers[S.provider].model;for(const p of Object.keys(PROV))S.providers[p].key=keyIn[p].value.trim();
  S.temperature=parseFloat(tempIn.value);S.nCandles=parseFloat(candIn.value);S.jsonMode=jsonCk.checked;S.preview=prevCk.checked;S.fallback=fbCk.checked;S.remember=remCk.checked;sanitizeSettings(S);saveSettings(S,stores)}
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
 doc.getElementById('aia-lm').onclick=async()=>{readSettings();const p=S.provider;try{addSys('در حال دریافت لیست مدل‌های '+PROV[p].label+' ...');const ids=await A.listModels(p,S.providers[p].key);st.models[p]=ids;setModels(p);if(!ids.length)addSys('لیست خالی بود');else showModelPicker(p,ids)}catch(e){add('aia-e',e.message)}};
 function undo(){const b=st.batches.pop();if(!b){addSys('چیزی برای واگرد نیست');return}host.removeBatch(b);addSys('آخرین پاسخ AI برگردانده شد')}
 function setBusy(b){st.busy=b;sendB.disabled=b;stopB.style.display=b?'':'none'}
 async function send(){if(st.busy)return;const text=ta.value.trim();if(!text)return;ta.value='';add('aia-u',text);
  const lc=parseLocal(text);
  if(lc){if(lc.cmd==='undo')undo();else{host.clear(lc.scope,{});addSys('پاک شد: '+({all:'همه',signals:'سیگنال‌ها',lines:'خطوط',zones:'ناحیه‌ها'}[lc.scope]))}return}
  readSettings();setBusy(true);st.ac=new AbortController();const wait=add('aia-s','… در حال دریافت پاسخ');
  try{const res=await A.ask({text,host,settings:S,history:st.history,signal:st.ac.signal,origin:root.location&&root.location.origin});
   wait.remove();const batch='b'+Date.now().toString(36)+Math.random().toString(36).slice(2,5);
   const r=A.apply(res,host,{batch,pending:S.preview&&res.actions.some(a=>a.type!=='clear')});
   const m=add('aia-m aia-a',res.message||(res.actions.length?'انجام شد':'(پاسخ بدون متن)'));
   const info=[];if(res.actions.length)info.push((r.added?'رسم شد: ':'')+A.summary(res));if(res.usedFallback)info.push('با '+PROV[res.provider].label+' (جایگزین)');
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
 fillSettings();addSys('پیش از استفاده در ⚙ کلید یکی از سرویس‌ها را وارد کنید.');
 A.send=send;A.undo=undo;A.fillSettings=fillSettings;
 return A};
root.AIA=A;if(typeof module!=='undefined'&&module.exports)module.exports=A;
})(typeof window!=='undefined'?window:globalThis);
