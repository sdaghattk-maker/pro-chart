
const A=require('./ai-assistant.js');
let pass=0,fail=0;const fails=[];
const ok=(n,c,m)=>{if(c)pass++;else{fail++;fails.push(n+(m?' :: '+m:''))}};
const eq=(n,a,b)=>ok(n,JSON.stringify(a)===JSON.stringify(b),JSON.stringify(a)+' != '+JSON.stringify(b));
const mkStore=()=>{const m={};return{getItem:k=>k in m?m[k]:null,setItem:(k,v)=>{m[k]=String(v)},removeItem:k=>{delete m[k]},_m:m}};
// snapshot & host
const candles=[];let p=100;for(let i=0;i<60;i++){const o=p,c=100+8*Math.sin(i/6),h=Math.max(o,c)+0.5,l=Math.min(o,c)-0.5;candles.push([i,o,h,l,c,10]);p=c}
const snap={symbol:'BTCUSDT',tf:'3m',base:1000,count:60,candles};
const mkHost=()=>{const h={shapes:[],cleared:[],removed:[],pend:[],getSnapshot:n=>snap,timeOf:gi=>1700000000+gi*180,addShape:s=>h.shapes.push(s),clear:(sc,o)=>h.cleared.push([sc,o&&o.except]),removeBatch:b=>h.removed.push(b),setPending:(b,v)=>h.pend.push([b,v])};return h};
const ctx=A.ctxFrom(snap);
// ---- extractJSON
eq('json plain',A.extractJSON('{"a":1}'),{a:1});
eq('json fenced',A.extractJSON('text\n```json\n{"message":"x","actions":[]}\n```\nbye'),{message:'x',actions:[]});
eq('json fenced no lang',A.extractJSON('```\n{"a":2}\n```'),{a:2});
eq('json embedded',A.extractJSON('Sure! {"message":"hi {there}","actions":[{"type":"hline","price":1}]} done'),{message:'hi {there}',actions:[{type:'hline',price:1}]});
eq('json braces in string',A.extractJSON('x {"m":"a } b","n":2} y'),{m:'a } b',n:2});
eq('json array',A.extractJSON('[{"type":"hline"}]'),[{type:'hline'}]);
ok('json none',A.extractJSON('no json here')===null);
ok('json broken',A.extractJSON('{"a":')===null);
ok('json null',A.extractJSON(null)===null);
eq('json second object',A.extractJSON('{bad} {"ok":1}'),{ok:1});
// ---- validate
let v=A.validate({message:'m',actions:[{type:'hline',price:101,label:'<img src=x onerror=1>R1'}]},ctx);
eq('hline ok',v.actions.length,1);ok('label sanitized',!/[<>]/.test(v.actions[0].label),v.actions[0].label);
v=A.validate({actions:[{type:'hline',price:99999}]},ctx);eq('price out of range rejected',[v.actions.length,v.rejected.length],[0,1]);
v=A.validate({actions:[{type:'hline',price:'abc'}]},ctx);eq('price nan rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'hline',price:'101.5'}]},ctx);eq('price numeric string ok',v.actions[0].price,101.5);
v=A.validate({actions:[{type:'support',price:100}]},ctx);eq('alias support->hline',v.actions[0].type,'hline');
v=A.validate({actions:[{type:'trend',i1:2,p1:100,i2:30,p2:101}]},ctx);eq('trend ok',v.actions.length,1);
v=A.validate({actions:[{type:'trend',i1:2,p1:100,i2:2,p2:101}]},ctx);eq('trend same index rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'trend',i1:-1,p1:100,i2:5,p2:101}]},ctx);eq('trend negative index rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'trend',i1:1,p1:100,i2:999,p2:101}]},ctx);eq('trend index too big rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'trend',i1:1.4,p1:100,i2:5.6,p2:101}]},ctx);eq('float index rounded',[v.actions[0].i1,v.actions[0].i2],[1,6]);
v=A.validate({actions:[{type:'zone',i1:30,i2:10,p1:99,p2:102}]},ctx);eq('zone normalized',[v.actions[0].i1,v.actions[0].i2,v.actions[0].p1,v.actions[0].p2],[10,30,102,99]);
v=A.validate({actions:[{type:'zone',i1:10,i2:10,p1:99,p2:102}]},ctx);eq('zone zero width rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'zone',i1:10,i2:20,p1:100,p2:100}]},ctx);eq('zone zero height rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'fib',i1:5,p1:105,i2:20,p2:98}]},ctx);eq('fib ok',v.actions.length,1);
v=A.validate({actions:[{type:'fib',i1:5,p1:100,i2:20,p2:100}]},ctx);eq('fib flat rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'signal',side:'long',i:40,price:100,sl:99,tp:102}]},ctx);eq('signal buy ok',[v.actions[0].side,v.actions[0].sl,v.actions[0].tp],['buy',99,102]);
v=A.validate({actions:[{type:'signal',side:'SELL',i:40,price:100,sl:99,tp:102}]},ctx);ok('signal sell wrong sl/tp dropped',v.actions[0].sl===undefined&&v.actions[0].tp===undefined&&v.warnings.length===2,JSON.stringify(v));
v=A.validate({actions:[{type:'signal',side:'short',i:40,price:100,sl:101,tp:98}]},ctx);eq('signal sell ok',[v.actions[0].sl,v.actions[0].tp],[101,98]);
v=A.validate({actions:[{type:'signal',side:'buy',i:40}]},ctx);eq('signal default price=close',v.actions[0].price,candles[40][4]);
v=A.validate({actions:[{type:'signal',side:'hold',i:40}]},ctx);eq('signal bad side rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'signal',side:'buy',i:400}]},ctx);eq('signal bad index rejected',v.rejected.length,1);
v=A.validate({actions:[{type:'clear',scope:'signals'},{type:'clear'},{type:'clear',scope:'weird'}]},ctx);eq('clear scopes',[v.actions.map(a=>a.scope),v.rejected.length],[['signals','all'],1]);
v=A.validate({actions:[{type:'drawCircle'}]},ctx);eq('unknown type rejected',v.rejected.length,1);
v=A.validate({actions:['x',null,5,[1]]},ctx);eq('non-object actions rejected',v.rejected.length,4);
v=A.validate({actions:Array.from({length:50},(_,i)=>({type:'hline',price:100+i*0.01}))},ctx);eq('max actions',[v.actions.length,v.warnings.length],[30,1]);
v=A.validate({actions:'oops'},ctx);ok('actions not array warning',v.warnings.length===1&&v.actions.length===0);
v=A.validate([{type:'hline',price:100}],ctx);eq('array response treated as actions',v.actions.length,1);
v=A.validate(null,ctx);eq('null response',v.rejected.length,1);
v=A.validate({message:'a'.repeat(9000)},ctx);eq('message clipped',v.message.length,A.LIMITS.maxMsg);
v=A.validate({actions:[{type:'hline',price:100,color:'red'},{type:'hline',price:100,color:'#AABBCC'}]},ctx);ok('color whitelist',v.actions[0].color===undefined&&v.actions[1].color==='#aabbcc');
v=A.validate({message:'<script>alert(1)</script>سلام',actions:[]},ctx);ok('message strips angle brackets',!/[<>]/.test(v.message));
v=A.validate({actions:[{type:'hline',price:100+0.2*(ctx.maxHigh-ctx.minLow)+ctx.maxHigh-100}]},ctx);ok('price slightly above high within 25% allowed',v.actions.length===1);
// ---- parseLocal
eq('local clear all',A.parseLocal('پاک کن'),{cmd:'clear',scope:'all'});
eq('local clear signals',A.parseLocal('سیگنال ها را پاک کن'),{cmd:'clear',scope:'signals'});
eq('local clear lines',A.parseLocal('خط ها رو حذف کن'),{cmd:'clear',scope:'lines'});
eq('local clear zones',A.parseLocal('ناحیه‌ها را پاک کن'),{cmd:'clear',scope:'zones'});
eq('local undo',A.parseLocal('undo'),{cmd:'undo'});eq('local undo fa',A.parseLocal('واگرد'),{cmd:'undo'});
eq('local clear last',A.parseLocal('آخرین را پاک کن'),{cmd:'undo'});
ok('long text goes to model',A.parseLocal('لطفا تحلیل کن و بعد از آن اگر لازم بود خطوط را پاک کن و دوباره بکش')===null);
ok('normal prompt not local',A.parseLocal('سطوح را بکش')===null);
// ---- settings
let stores={local:mkStore(),session:mkStore()};let s=A.loadSettings(stores);eq('defaults provider',s.provider,'openrouter');
s.provider='groq';s.providers.groq.key='gk';s.providers.groq.model='m1';s.nCandles=5000;s.temperature=9;A.saveSettings(s,stores);
let s2=A.loadSettings(stores);eq('settings roundtrip',[s2.provider,s2.providers.groq.key,s2.providers.groq.model],['groq','gk','m1']);eq('settings clamped',[s2.nCandles,s2.temperature],[A.LIMITS.maxCandles,2]);
ok('keys not in cfg json',!/gk/.test(stores.local._m.aia_cfg));
s2.remember=false;A.saveSettings(s2,stores);ok('remember=false: key not in localStorage',!('aia_keys' in stores.local._m)&&/gk/.test(stores.session._m.aia_keys));
s=A.loadSettings({local:mkStore(),session:mkStore()});s.provider='zzz';s.nCandles='abc';A.sanitizeSettings(s);eq('bad provider/candles fixed',[s.provider,s.nCandles],['openrouter',120]);
const bad=mkStore();bad.setItem('aia_cfg','{not json');ok('corrupt storage ignored',A.loadSettings({local:bad}).provider==='openrouter');
// ---- buildRequest
let r=A.buildRequest('openrouter','K1','openrouter/free',[{role:'system',content:'S'},{role:'user',content:'U'}],{temperature:0.3,origin:'https://x.app',jsonMode:true,maxTokens:50});
eq('openrouter url',r.url,'https://openrouter.ai/api/v1/chat/completions');eq('openrouter auth',r.init.headers.Authorization,'Bearer K1');eq('openrouter referer',r.init.headers['HTTP-Referer'],'https://x.app');
let b=JSON.parse(r.init.body);eq('openrouter body',[b.model,b.temperature,b.stream,b.max_tokens,b.response_format],['openrouter/free',0.3,false,50,{type:'json_object'}]);
r=A.buildRequest('openrouter','K','m',[{role:'user',content:'U'}],{origin:'null'});eq('openrouter file:// origin fallback',r.init.headers['HTTP-Referer'],'https://localhost');ok('no response_format by default',!('response_format' in JSON.parse(r.init.body)));
r=A.buildRequest('groq','G','llama',[{role:'user',content:'U'}],{});eq('groq url',r.url,'https://api.groq.com/openai/v1/chat/completions');ok('groq no referer',!('HTTP-Referer' in r.init.headers));
r=A.buildRequest('gemini','GK','gemini-2.0-flash',[{role:'system',content:'SYS'},{role:'user',content:'U1'},{role:'assistant',content:'A1'},{role:'user',content:'U2'}],{temperature:0.1,maxTokens:99});
eq('gemini url',r.url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent');eq('gemini header',r.init.headers['x-goog-api-key'],'GK');ok('gemini key not in url',!/GK/.test(r.url));
b=JSON.parse(r.init.body);eq('gemini roles',b.contents.map(c=>c.role),['user','model','user']);eq('gemini system',b.systemInstruction.parts[0].text,'SYS');eq('gemini gen cfg',[b.generationConfig.responseMimeType,b.generationConfig.maxOutputTokens,b.generationConfig.temperature],['application/json',99,0.1]);
r=A.buildRequest('gemini','K','models/we ird',[{role:'user',content:'U'}],{});ok('gemini model url-encoded',/models\/models%2Fwe%20ird:generateContent/.test(r.url),r.url);
try{A.buildRequest('nope','k','m',[],{});ok('unknown provider throws',false)}catch(e){ok('unknown provider throws',true)}
// ---- parseResponse
eq('openai parse',A.parseResponse('groq',{choices:[{message:{content:'hello'}}]}),'hello');
eq('openai parse parts',A.parseResponse('openrouter',{choices:[{message:{content:[{text:'a'},{text:'b'}]}}]}),'ab');
for(const [n,j] of [['openai empty',{choices:[{message:{content:''}}]}],['openai nochoices',{}],['openai error',{error:{message:'bad'}}]]){try{A.parseResponse('groq',j);ok(n,false)}catch(e){ok(n,true)}}
eq('gemini parse',A.parseResponse('gemini',{candidates:[{content:{parts:[{text:'x'},{text:'y'}]}}]}),'xy');
for(const [n,j] of [['gemini blocked',{promptFeedback:{blockReason:'SAFETY'}}],['gemini empty',{candidates:[{finishReason:'MAX_TOKENS',content:{parts:[]}}]}],['gemini error',{error:{message:'quota'}}]]){try{A.parseResponse('gemini',j);ok(n,false)}catch(e){ok(n,true)}}
// ---- httpError
for(const [c,t] of [[401,'کلید'],[429,'rate'],[404,'پیدا'],[403,'دسترسی'],[500,'سرور'],[400,'نامعتبر']])ok('httpError '+c,A.httpError(c,'{"error":{"message":"zz"}}').message.includes(t)&&A.httpError(c,'').status===c);
ok('httpError includes provider msg',A.httpError(400,'{"error":{"message":"model not found"}}').message.includes('model not found'));
// ---- fetch mocks
const sleeps=[];A.setSleep(async ms=>{sleeps.push(ms)});
const resp=(status,body)=>({ok:status>=200&&status<300,status,text:async()=>typeof body==='string'?body:JSON.stringify(body)});
const goodOA=txt=>resp(200,{choices:[{message:{content:txt}}]});
const GOOD='{"message":"تحلیل","actions":[{"type":"hline","price":100.5,"label":"R"},{"type":"signal","side":"buy","i":50,"price":100,"sl":99,"tp":102}]}';
(async()=>{
 // retry 429 then success
 let calls=0;A.setFetch(async()=>{calls++;return calls<3?resp(429,'{"error":{"message":"slow"}}'):goodOA('ok')});
 eq('retry 429 -> success',await A.withRetry('groq','k','m',[],{delays:[1,1]}),'ok');eq('retry count',calls,3);eq('backoff used',sleeps.slice(-2),[1,1]);
 // 401 no retry
 calls=0;A.setFetch(async()=>{calls++;return resp(401,'{"error":{"message":"bad key"}}')});
 try{await A.withRetry('groq','k','m',[],{delays:[1,1]});ok('401 throws',false)}catch(e){ok('401 throws no retry',e.status===401&&calls===1)}
 // 429 persistent
 calls=0;A.setFetch(async()=>{calls++;return resp(429,'{}')});
 try{await A.withRetry('groq','k','m',[],{delays:[1,1]});ok('429 persistent throws',false)}catch(e){ok('429 persistent after retries',e.status===429&&calls===3)}
 // 500 retry
 calls=0;A.setFetch(async()=>{calls++;return calls<2?resp(503,'down'):goodOA('x')});eq('503 retried',await A.withRetry('groq','k','m',[],{delays:[1]}),'x');
 // network error
 calls=0;A.setFetch(async()=>{calls++;throw new TypeError('Failed to fetch')});
 try{await A.withRetry('groq','k','m',[],{delays:[1,1]});ok('network throws',false)}catch(e){ok('network error flagged & retried',e.network===true&&calls===3&&/شبکه/.test(e.message))}
 // non-JSON body
 A.setFetch(async()=>resp(200,'<html>'));try{await A.callOnce('groq','k','m',[],{});ok('non-json throws',false)}catch(e){ok('non-json throws',/JSON/.test(e.message))}
 // timeout
 A.setFetch((u,i)=>new Promise((res,rej)=>{i.signal.addEventListener('abort',()=>rej(new Error('AbortError')))}));
 try{await A.callOnce('groq','k','m',[],{timeout:30});ok('timeout throws',false)}catch(e){ok('timeout -> 408',e.status===408)}
 // external abort
 const ac=new AbortController();A.setFetch((u,i)=>new Promise((res,rej)=>{i.signal.addEventListener('abort',()=>rej(new Error('AbortError')))}));
 setTimeout(()=>ac.abort(),20);try{await A.withRetry('groq','k','m',[],{signal:ac.signal,delays:[1,1]});ok('abort throws',false)}catch(e){ok('external abort flagged',e.aborted===true)}
 // pre-aborted
 const ac2=new AbortController();ac2.abort();A.setFetch((u,i)=>new Promise((res,rej)=>{i.signal.aborted?rej(new Error('x')):0}));
 try{await A.callOnce('groq','k','m',[],{signal:ac2.signal});ok('pre-aborted',false)}catch(e){ok('pre-aborted flagged',e.aborted===true)}
 // ---- ask end-to-end
 const host=mkHost();let st=A.defaults();st.providers.openrouter.key='K';
 let seen=null;A.setFetch(async(u,i)=>{seen={u,body:JSON.parse(i.body),h:i.headers};return goodOA('```json\n'+GOOD+'\n```')});
 let res=await A.ask({text:'سطوح؟',host,settings:st,history:[],delays:[]});
 eq('ask actions',res.actions.map(a=>a.type),['hline','signal']);eq('ask provider',res.provider,'openrouter');ok('ask message',res.message==='تحلیل');
 ok('ask sends system+user',seen.body.messages[0].role==='system'&&seen.body.messages.slice(-1)[0].content.includes('CHART_DATA')&&seen.body.messages.slice(-1)[0].content.includes('"base":1000'));
 ok('ask data compact (no pretty print)',!/\n  /.test(seen.body.messages.slice(-1)[0].content));
 // history trimming
 const hist=Array.from({length:30},(_,i)=>({role:i%2?'assistant':'user',content:'m'+i}));
 await A.ask({text:'t',host,settings:st,history:hist,delays:[]});eq('history trimmed',seen.body.messages.length,1+A.LIMITS.historyMsgs+1);
 ok('history keeps most recent',seen.body.messages[1].content==='m24'&&seen.body.messages[6].content==='m29');
 // non JSON output
 A.setFetch(async()=>goodOA('این یک پاسخ متنی است بدون JSON'));res=await A.ask({text:'x',host,settings:st,history:[],delays:[]});
 ok('non-JSON text shown w/ warning',res.message.includes('پاسخ متنی')&&res.actions.length===0&&res.warnings.length===1);
 // fallback: openrouter 500 -> groq ok
 st=A.defaults();st.providers.openrouter.key='K';st.providers.groq.key='G';const urls=[];
 A.setFetch(async(u)=>{urls.push(u);return u.includes('openrouter')?resp(500,'x'):goodOA(GOOD)});
 res=await A.ask({text:'x',host,settings:st,history:[],delays:[]});ok('fallback used',res.usedFallback&&res.provider==='groq'&&urls.some(u=>u.includes('groq')),urls.join());
 // fallback disabled
 st.fallback=false;urls.length=0;try{await A.ask({text:'x',host,settings:st,history:[],delays:[]});ok('no fallback throws',false)}catch(e){ok('no fallback -> error & groq untouched',e.status===500&&!urls.some(u=>u.includes('groq')))}
 // no key anywhere
 st=A.defaults();try{await A.ask({text:'x',host,settings:st,history:[],delays:[]});ok('no key throws',false)}catch(e){ok('no key error',e.noKey===true&&/OpenRouter/.test(e.message))}
 // active no key but other has key
 st=A.defaults();st.providers.gemini.key='GG';A.setFetch(async(u)=>u.includes('generativelanguage')?resp(200,{candidates:[{content:{parts:[{text:GOOD}]}}]}):resp(500,'x'));
 res=await A.ask({text:'x',host,settings:st,history:[],delays:[]});ok('missing key falls to gemini',res.provider==='gemini'&&res.actions.length===2);
 // abort not fallback
 st=A.defaults();st.providers.openrouter.key='K';st.providers.groq.key='G';const ac3=new AbortController();let n3=0;A.setFetch((u,i)=>{n3++;return new Promise((a,rj)=>i.signal.addEventListener('abort',()=>rj(new Error('A'))))});
 setTimeout(()=>ac3.abort(),20);try{await A.ask({text:'x',host,settings:st,history:[],signal:ac3.signal,delays:[]});ok('abort ask',false)}catch(e){ok('abort stops fallback chain',e.aborted===true&&n3===1)}
 // empty snapshot
 try{await A.ask({text:'x',host:{getSnapshot:()=>null},settings:st,history:[]});ok('no data throws',false)}catch(e){ok('no data error',/آماده/.test(e.message))}
 // test() and listModels
 st=A.defaults();st.providers.groq.key='G';A.setFetch(async()=>goodOA('{"message":"ok","actions":[]}'));const tr=await A.test('groq',st,{});ok('test ok',tr.ok&&tr.ms>=0);
 try{await A.test('gemini',st);ok('test no key',false)}catch(e){ok('test no key error',/کلید/.test(e.message))}
 A.setFetch(async()=>resp(200,{data:[{id:'a/b'},{id:'c'}]}));eq('models openrouter',await A.listModels('openrouter',''),['a/b','c']);
 A.setFetch(async(u,i)=>{ok('groq models auth',i.headers.Authorization==='Bearer G');return resp(200,{data:[{id:'llama'}]})});eq('models groq',await A.listModels('groq','G'),['llama']);
 A.setFetch(async(u,i)=>{ok('gemini models header',i.headers['x-goog-api-key']==='GK'&&!/GK/.test(u));return resp(200,{models:[{name:'models/gemini-x',supportedGenerationMethods:['generateContent']},{name:'models/emb',supportedGenerationMethods:['embedContent']}]})});eq('models gemini filtered',await A.listModels('gemini','GK'),['gemini-x']);
 try{await A.listModels('groq','');ok('models groq no key',false)}catch(e){ok('models groq no key',true)}
 A.setFetch(async()=>resp(401,'{}'));try{await A.listModels('openrouter','');ok('models 401',false)}catch(e){ok('models http error',e.status===401)}
 // ---- apply / commit / discard
 let h=mkHost();res=A.validate(JSON.parse(GOOD),ctx);res.snapBase=1000;res.ctx=ctx;
 let ap=A.apply(res,h,{batch:'B1',pending:false});eq('apply count',ap.added,2);ok('shapes tagged',h.shapes.every(s=>s.batch==='B1'&&s.pending===false&&s.id));
 eq('hline shape',h.shapes[0].price,100.5);eq('signal global index/time',[h.shapes[1].i1,h.shapes[1].t1],[1050,1700000000+1050*180]);
 res2=A.validate({actions:[{type:'zone',i1:3,i2:9,p1:101,p2:99}]},ctx);res2.snapBase=1000;h=mkHost();A.apply(res2,h,{batch:'B2',pending:false});eq('zone global indices',[h.shapes[0].i1,h.shapes[0].i2],[1003,1009]);
 h=mkHost();res3=A.validate({actions:[{type:'clear',scope:'lines'},{type:'hline',price:100}]},ctx);res3.snapBase=0;ap=A.apply(res3,h,{batch:'B3',pending:false});
 eq('clear executed with except=batch',h.cleared,[['lines','B3']]);
 h=mkHost();ap=A.apply(res3,h,{batch:'B4',pending:true});eq('pending defers clear',[h.cleared.length,ap.clears,h.shapes[0].pending],[0,['lines'],true]);
 A.commit('B4',ap.clears,h);eq('commit runs clears + unpends',[h.cleared,h.pend],[[['lines','B4']],[['B4',false]]]);
 A.discard('B4',h);eq('discard removes batch',h.removed,['B4']);
 ok('shape ids unique',(()=>{const hh=mkHost();A.apply(res,hh,{batch:'x'});A.apply(res,hh,{batch:'y'});return new Set(hh.shapes.map(s=>s.id)).size===4})());
 eq('summary',A.summary(res),'1 خط افقی، 1 سیگنال');
 console.log(JSON.stringify({pass,fail,fails}));
})();
