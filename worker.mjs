import {mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {randomInt} from 'node:crypto';

import {compose} from './signal.mjs';
import {library as sources} from './notes.mjs';
import {generate} from './voice.mjs';
import {writeReply} from './replies.mjs';
import {xApi,eligible,accountMention} from './x.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const testing=process.env.ZKAI_SELFTEST==='1';
const env=testing?{}:process.env;
const keys={ai:env.OPENAI_API_KEY,consumer:env.X_API_KEY,secret:env.X_API_SECRET,token:env.X_ACCESS_TOKEN,tokenSecret:env.X_ACCESS_TOKEN_SECRET,bearer:env.X_BEARER_TOKEN};
const folder=process.env.BOT_DATA||root+'data';
if(!testing)mkdirSync(folder,{recursive:true});
const db=new DatabaseSync(testing?':memory:':folder+'/bot.db');
db.exec('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT); CREATE TABLE IF NOT EXISTS log(at INTEGER,kind TEXT,info TEXT,id TEXT); CREATE TABLE IF NOT EXISTS seen(k TEXT PRIMARY KEY)');
const read=(k,f)=>JSON.parse(db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v??'null')??f;
const write=(k,v)=>db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run(k,JSON.stringify(v));
const lock=k=>!!db.prepare('INSERT OR IGNORE INTO seen VALUES(?)').run(k).changes;
const seen=k=>db.prepare('SELECT k FROM seen WHERE k=?').get(k);
const log=(kind,info,id='')=>db.prepare('INSERT INTO log VALUES(?,?,?,?)').run(Date.now(),kind,info,id);
const defaults={min:10,max:20,auto:true,originals:true,enterprise:false};
const saved=read('config',{});
let config=Object.fromEntries(Object.entries(defaults).map(([key,value])=>[key,saved[key]??value]));
let api,uid,live=false,next=0,sending=false,listening='Off',stream,epoch=0;
if(Object.keys(saved).some(k=>!Object.hasOwn(defaults,k)))write('config',config);
const jobs=read('jobs',[]);
const replyGap=()=>randomInt(30,61)*1000;
let lastAttempt=read('lastAttempt',0);
for(const j of jobs){
  if(!Number.isInteger(j.gap)||j.gap<30000||j.gap>60000){
    j.gap=replyGap();j.receivedAt=Date.now();
    if(!j.check)j.status='Waiting';
  }
  delete j.answer;delete j.previous;
}
let lastReply=read('lastReply',null),streamError='',postError='';
function replyNeeds(){
  return [!uid&&'X account',!keys.bearer&&'stream bearer token',!keys.ai&&'OpenAI key'].filter(Boolean);
}
const persist=()=>write('jobs',jobs);
for(const j of jobs)if(!j.check)j.status='Waiting';
if(jobs.length)persist();
const lastSend=()=>Math.max(lastAttempt,lastReply?.sent||0);
const due=(j,previous)=>Math.max(j.at||0,Math.max(j.receivedAt,previous)+j.gap);
function pendingReplies(){
  let previous=lastSend();
  return jobs.map(j=>{
    const {id,q,status,check}=j;
    let dueAt=null;
    if(live&&config.auto&&!check)dueAt=previous=Math.max(Date.now(),due(j,previous));
    return {id,q,status,check,dueAt};
  });
}
// Keep a small, in-memory window of public exchanges. Never mix separate reply branches.
const threads=new Map();
function remember(j,id){
  threads.set(id,{author:j.author,turns:[...(j.earlier||[]),{post:j.parent,question:j.q}].slice(-2)});
  if(threads.size>250)threads.delete(threads.keys().next().value);
}
const recent=()=>db.prepare("SELECT info FROM log WHERE kind='Posted' ORDER BY at DESC LIMIT 6").all().map(r=>r.info);
function state(){
  return {sources,lastReply,streamError,postError,replyNeeds:replyNeeds(),pending:pendingReplies(),connected:!!uid,ai:!!keys.ai,bearer:!!keys.bearer,live,next,listening,config,generating:sending,
    activity:db.prepare('SELECT * FROM log ORDER BY at DESC LIMIT 100').all(),
    totals:db.prepare("SELECT kind,count(*) n FROM log WHERE at>? GROUP BY kind").all(Date.now()-86400000)};
}
function schedule(){next=Date.now()+randomInt(config.min*60,config.max*60+1)*1000}
// Each listener and draft request captures its starting epoch. Advancing it
// invalidates late results even if a request completes during cancellation.
function pause(){
  original?.abort();live=false;epoch++;next=0;stream?.abort();writing?.abort();clearTimeout(retryTimer);listening='Off';streamError='';
}
// No content exists until this timer fires. Only confirmed posts enter history.
let original;
export async function publish(){
  if(!live||!config.originals||!next||sending||Date.now()<next)return;
  sending=true;
  const controller=original=new AbortController();
  const previous=read('recentSubjects',[]);
  let delivering=false;
  try{
    const post=await generate(keys.ai,{
      recentSubjects:previous,avoid:recent(),signal:controller.signal
    });
    if(controller.signal.aborted||!live)return;
    if(!lock(post.key))throw Error('Duplicate');
    delivering=true;
    const id=await api.send(post.text);
    log('Posted',post.text,id);
    write('parent:'+id,post.text);
    write('recentSubjects',[post.subject,...previous].slice(0,10));
    if(!controller.signal.aborted&&live){postError='';schedule()}
  }catch(error){
    if(controller.signal.aborted&&!delivering)return;
    if(delivering){
      next=0;
      postError='Delivery unconfirmed. Check X before restarting originals.';
      if(!config.auto)pause();
    }else{
      // Never publish stored text or repeatedly call the model on failure.
      if(live)schedule();
      postError='Skipped this interval. Generation failed or repeated an earlier post.';
    }
    log('Notice',postError);
  }finally{
    if(original===controller)original=undefined;
    sending=false;
  }
}
const optOutFooter='\n\nSTOP to opt out';
const resumed=/^start[.!]?$/i;
const stopped=/^(?:(?:please\s+)?stop(?:\s+(?:please|replying))?|unsubscribe|opt\s*out)[.! ]*$|\b(leave me alone|no more replies|do not reply|don.t reply|stop replying to me)\b/i;
function receive(t,parent,run){
  if(!live||!config.auto||run!==epoch||!t.author_id||t.author_id===uid||t.in_reply_to_user_id!==uid)return;
  const q=t.text.replace(accountMention(),'').trim(),opt='out:'+t.author_id;
  if(stopped.test(q)){
    write(opt,true);
    if(jobs.some(j=>j.author===t.author_id&&busy.has(j.id)&&!j.check))writing?.abort();
    for(let i=jobs.length-1;i>=0;i--)if(jobs[i].author===t.author_id&&!jobs[i].check)finishJob(jobs[i]);
    drainReplies();return
  }
  if(resumed.test(q)){write(opt,false);return}
  if(read(opt,false)||!eligible(t,uid,config.enterprise)||seen('in:'+t.id)||jobs.some(j=>j.id===t.id))return;
  const parentId=t.referenced_tweets?.find(r=>r.type==='replied_to')?.id;
  const thread=threads.get(parentId);
  const earlier=thread?.author===t.author_id?thread.turns:[];
  const original=(parentId&&read("parent:"+parentId,""))||parent||(parentId&&db.prepare("SELECT info FROM log WHERE id=? AND kind IN ('Replied','Posted','Quoted') LIMIT 1").get(parentId)?.info)||'';
  jobs.push({id:t.id,receivedAt:Date.now(),createdAt:t.created_at,author:t.author_id,q:q.slice(0,1200),earlier,phrase:parentId?read("morse:"+parentId,""):"",parent:original.replace(/\n\nSTOP to opt out$/,'').slice(0,800),status:'Waiting',gap:replyGap(),at:0,tries:0});
  persist();drainReplies()
}
function finishJob(j){
  lock('in:'+j.id);
  const i=jobs.indexOf(j);if(i!==-1)jobs.splice(i,1);persist()
}
const busy=new Set();
const drafts=new WeakMap();
let retryTimer,writing;
async function prepareReply(job,run){
  busy.add(job.id);
  const controller=writing=new AbortController();
  job.status='Writing with OpenAI';
  try{
    const result=await writeReply(keys.ai,job,fetch,controller.signal);
    if(controller.signal.aborted||run!==epoch||!jobs.includes(job))return;
    drafts.set(job,result);job.status='Waiting to send';persist();
  }catch(e){
    if(controller.signal.aborted||run!==epoch||!jobs.includes(job))return;
    job.aiTries=(job.aiTries||0)+1;
    const reason=/^OpenAI returned \d+/.test(e.message)?e.message:'OpenAI could not produce an answer.';
    if(job.aiTries>=3||/^OpenAI returned (401|403)/.test(reason)){
      job.check=true;job.status=reason+' Not sent. Review before retrying.';
    }else{
      job.at=Date.now()+(job.aiTries===1?5000:15000);
      job.status=reason+' Retrying.';
    }
    log('Reply pending',job.status,job.id);persist();
  }finally{
    if(writing===controller)writing=undefined;
    busy.delete(job.id);queueMicrotask(drainReplies);
  }
}
// Choose the gap once per event. A burst cannot start multiple sends in parallel.
function drainReplies(){
  clearTimeout(retryTimer);
  if(!live||!config.auto||busy.size)return;
  for(const job of [...jobs]){
    if(job.check)continue;
    if(seen('in:'+job.id)||read('out:'+job.author,false)){finishJob(job);continue}
    // Draft the next answer during its wait, preserving the gap between X sends.
    if(!drafts.has(job)){
      const backoff=(job.at||0)-Date.now();
      if(backoff>0){retryTimer=setTimeout(drainReplies,backoff);return}
      void prepareReply(job,epoch);return;
    }
    const wait=due(job,lastSend())-Date.now();
    if(wait>0){retryTimer=setTimeout(drainReplies,wait);return}
    busy.add(job.id);
    void processReply(job);
    return;
  }
}
async function processReply(j){
  try{
    const result=drafts.get(j);
    const answer=result.text+optOutFooter;
    j.status='Sending · check X if interrupted';j.check=true;persist();
    lastAttempt=Date.now();write('lastAttempt',lastAttempt);
    const id=await api.send(answer,j.id);
    const sent=Date.now(),created=Date.parse(j.createdAt);
    lastReply={id,sent,processing:j.receivedAt?Math.max(0,sent-j.receivedAt):null,
      total:Number.isFinite(created)&&created<=sent?sent-created:null};
    write('lastReply',lastReply);
    write('parent:'+id,result.plain);write('morse:'+id,result.phrase);remember(j,id);log('Replied',answer,id);finishJob(j);
  }catch(e){
    if(!jobs.includes(j))return;
    if(e.message.startsWith('X API 429 ')){
      j.check=false;j.tries++;
      j.at=Date.now()+900000;
      j.status=e.message+' Retry pending';
    }else if(!j.check||/^X API 4\d\d /.test(e.message)){
      // A deleted or restricted post must not stall unrelated replies.
      j.check=true;j.status='Not sent. '+e.message;
    }else{j.status='Delivery uncertain. Check the thread before retrying.'}
    if(j.tries<=1||j.check)log('Reply pending',j.status,j.id);
    persist()
  }finally{busy.delete(j.id);queueMicrotask(drainReplies)}
}

async function listen(run){
  stream=new AbortController();
  const signal=stream.signal;
  let wait=5000,disconnected=Date.now();
  while(live&&!signal.aborted&&epoch===run){
    listening='Connecting';
    try{
      await api.listen(signal,(t,p)=>void receive(t,p,run),()=>{if(!signal.aborted){listening='Listening';streamError='';wait=5000;if(Date.now()-disconnected>3000)void api.catchUp(uid,disconnected,(t,p)=>receive(t,p,run)).catch(e=>log('Stream gap',e.message))}});
    }catch(e){if(!signal.aborted){streamError=e.message;log('Stream',e.message)}}
    if(signal.aborted)return;
    if(listening==='Listening')disconnected=Date.now()-5000;listening='Reconnecting';
    await new Promise(resolve=>{const end=()=>{clearTimeout(t);signal.removeEventListener('abort',end);resolve()};const t=setTimeout(end,wait);signal.addEventListener('abort',end,{once:true})});wait=Math.min(wait*2,120000);
  }
}
export async function action(d){
  if(d.op==='test'){
    const q=String(d.q||'').trim().slice(0,1200);
    if(!q)throw Error('Enter a question or comment.');
    const clean=q.replace(accountMention(),'').trim();
    if(stopped.test(clean)||resumed.test(clean)){
      return {control:stopped.test(clean)?'STOP would cancel waiting replies and opt this person out. No reply sent.':'START would resume replies to future messages. No reply sent.'};
    }
    const parent=String(d.parent??'').slice(0,800);
    const earlier=Array.isArray(d.earlier)?d.earlier.slice(-2).map(t=>({question:String(t.question).slice(0,1200),post:String(t.post).slice(0,800)})):[];
    const phrase=String(d.phrase||'');
    const post=await writeReply(keys.ai,{q:clean,parent,earlier,phrase,preview:true});
    return {post,delivery:post.text+optOutFooter,source:'OpenAI · live wait 30–60 s'};
  }
  if(d.op==='pause'){pause();log('Paused','Paused.');return state()}
  if(d.op==='resolve'){
    const j=jobs.find(j=>j.id===d.id);
    if(!j?.check||busy.has(d.id))throw Error('Delivery still in progress or already resolved.');
    if(d.retry){j.aiTries=0;j.check=false;j.at=0;j.receivedAt=Date.now();j.gap=replyGap();j.status='Waiting';persist()}else finishJob(j);
    drainReplies();
    return state()
  }
  if(d.op==='connect'){
    if(live)throw Error('Pause before changing connections.');
    const proposed={...keys};
    for(const k of Object.keys(keys))if(typeof d[k]==='string'&&d[k].trim())proposed[k]=d[k].trim();
    if(d.consumer||d.token||d.secret||d.tokenSecret||d.verify||d.bearer){
      if(!proposed.consumer||!proposed.secret||!proposed.token||!proposed.tokenSecret)throw Error('Complete all four X access fields.');
      const candidate=xApi(proposed);
      const verifiedId=await candidate.me();
      if(proposed.bearer)await candidate.verifyStream();
      if(live)throw Error('Pause before changing connections.');
      uid=verifiedId;api=candidate;log('Connected',proposed.bearer?'Verified X account and stream rule access':'Verified X account');
    }
    Object.assign(keys,proposed);
    if(d.ai)log('Settings','OpenAI key loaded for this session.');
  }else if(d.op==='config'){
    if(live)throw Error('Pause before changing settings.');
    const min=Number(d.min),max=Number(d.max);
    if(!Number.isInteger(min)||!Number.isInteger(max)||min<1||max<min||max>1440)throw Error('Use whole minutes from 1 to 1440, minimum first.');
    if(!d.auto&&d.originals===false)throw Error('Choose replies, scheduled posts, or both.');
    config={min,max,auto:!!d.auto,originals:d.originals!==false,enterprise:!!d.enterprise};write('config',config);
  }else if(d.op==='start'){
    if(live)return state();
    if(config.auto&&replyNeeds().length)throw Error('Needed for auto-replies: '+replyNeeds().join(', ')+'.');
    if(!uid)throw Error('Connect X account first.');
    if(config.originals&&!keys.ai)throw Error('Connect OpenAI to generate posts.');
    live=true;postError='';streamError='';
    if(config.auto){void listen(++epoch);drainReplies()}
    if(config.originals)schedule();
    log('Started',config.auto?(next?'Live replies and scheduled posts.':'Live replies only.'):'Scheduled posts only.');
  }else if(d.op==='switchReplies'){
    if(d.enabled===false&&!config.originals)throw Error('Pause the bot to stop replies-only mode.');
    if(d.enabled&&live&&replyNeeds().length)throw Error('Pause first and finish reply setup.');
    if(config.auto!==!!d.enabled){
      config.auto=!!d.enabled;write('config',config);
      if(live&&config.auto){void listen(++epoch);drainReplies()}
      else if(!config.auto){
        epoch++;stream?.abort();writing?.abort();clearTimeout(retryTimer);listening='Off';streamError='';
        if(live&&!next)pause();
      }
    }
  }else if(d.op==='quote'){
    if(!uid||!config.enterprise)throw Error('X Enterprise access required for API quotes.');
    const m=String(d.url).match(/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/\w+\/status\/(\d+)(?:\?.*)?$/);
    if(!m)throw Error('Use an X post URL.');
    const p=compose(d.draft);
    if(!lock('quote:'+m[1]))throw Error('Quote already attempted. Check X.');
    const id=await api.send(p.text,null,m[1]);write('morse:'+id,p.phrase);log('Quoted',p.text,id);
  }else if(d.op==='preview'){return compose(String(d.draft||''))}
  else if(d.op!=='state')throw Error('Unknown action.');
  return state()
}

if(!testing)setInterval(()=>void publish(),1000).unref();
