import {randomBytes,createHmac} from 'node:crypto';
const base='https://api.x.com/2';
const esc=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
export function sign(k,method,url,params,nonce=randomBytes(16).toString('hex'),time=Math.floor(Date.now()/1000)){
  const o={oauth_consumer_key:k.consumer,oauth_token:k.token,oauth_nonce:nonce,oauth_timestamp:String(time),oauth_signature_method:'HMAC-SHA1',oauth_version:'1.0'};
  const fields={...params,...o};
  const normalized=Object.keys(fields).sort().map(f=>esc(f)+'='+esc(fields[f])).join('&');
  const input=[method,url,normalized].map(esc).join('&');
  o.oauth_signature=createHmac('sha1',esc(k.secret)+'&'+esc(k.tokenSecret)).update(input).digest('base64');
  return 'OAuth '+Object.keys(o).map(f=>f+'="'+esc(o[f])+'"').join(', ');
}
export function accountName(){
  const name=(process.env.X_EXPECTED_USERNAME||'').trim().replace(/^@/,'').toLowerCase();
  if(!/^[a-z0-9_]{1,15}$/.test(name))throw Error('Set X_EXPECTED_USERNAME to the intended X handle.');
  return name;
}
export function accountMention(){
  return new RegExp('@'+accountName()+'\\b','gi');
}
export function xApi(k,request=fetch){
  async function api(path,{params={},body,app=false,stream=false,signal}={}){
    const url=base+path, method=body?'POST':'GET';
    const auth=app?'Bearer '+k.bearer:sign(k,method,url,params);
    const res=await request(url+(Object.keys(params).length?'?'+new URLSearchParams(params):''),{
      method,headers:{Authorization:auth,...(body?{'Content-Type':'application/json'}:{})},redirect:'error',
      signal:signal||AbortSignal.timeout(15000),body:body?JSON.stringify(body):undefined});
    if(!res.ok) throw Error('X API '+res.status+' on '+path+(res.status===429?'. Rate limit reached.':'. Check access, tokens and credits.'));
    return stream?res.body:res.json();
  }
  const path='/tweets/search/stream';
  return {
    async me(){
      const expected=accountName();
      const {data}=await api('/users/me');
      if(!data?.id||data.username?.toLowerCase()!==expected)throw Error('Account mismatch. Check the configured X account.');
      return data.id;
    },
    async verifyStream(){
      const result=await api(path+'/rules',{app:true});
      if(result.errors?.length||(!Array.isArray(result.data)&&result.meta?.result_count!==0))
        throw Error('Could not verify filtered stream rules. Check the app bearer token.');
    },
    async send(text,reply,quote){
      if(!text?.trim()||text.length>280)throw Error("Refusing an empty or oversized post.");
      const payload={text};
      if(reply)payload.reply={in_reply_to_tweet_id:reply};
      if(quote)payload.quote_tweet_id=quote;
      const {data}=await api('/tweets',{body:payload});
      if(!data?.id)throw Error('X did not confirm delivery.');
      return data.id;
    },
    async catchUp(id,start,receive){
      let token;const missed=[];
      do{
        const page=await api('/users/'+id+'/mentions',{params:{start_time:new Date(start).toISOString(),max_results:'100',
          'tweet.fields':'author_id,in_reply_to_user_id,referenced_tweets,possibly_sensitive,entities,created_at',
          expansions:'referenced_tweets.id',...(token?{pagination_token:token}:{})}});
        for(const t of page.data||[]){
          const parent=t.referenced_tweets?.find(r=>r.type==='replied_to');
          if(parent)missed.push([t,page.includes?.tweets?.find(p=>p.id===parent.id)?.text||'']);
        }
        token=page.meta?.next_token;
      }while(token);
      for(const [t,p] of missed.reverse())receive(t,p)
    },
    async listen(signal,receive,connected){
      const rules=path+'/rules',value='to:'+accountName()+' -is:retweet';
      const list=await api(rules,{app:true});
      if(!list.data?.some(r=>r.value===value)){
        const r=await api(rules,{app:true,body:{add:[{value,tag:'replies'}]}});
        if(!r.data?.length)throw Error('X rejected the reply stream rule.');
      }
      const abort=new AbortController();
      const connectTimer=setTimeout(()=>abort.abort(),30000);
      let body;
      try{body=await api(path,{app:true,stream:true,signal:AbortSignal.any([abort.signal,signal,AbortSignal.timeout(2147483000)]),
        params:{'tweet.fields':'author_id,in_reply_to_user_id,referenced_tweets,possibly_sensitive,entities,created_at','expansions':'referenced_tweets.id'}});
      }finally{clearTimeout(connectTimer)}
      if(signal.aborted){await body?.cancel();return}
      connected();
      let pending='',watch=setTimeout(()=>abort.abort(),35000);
      const decoder=new TextDecoder();
      try{
        for await(const chunk of body){
          clearTimeout(watch);watch=setTimeout(()=>abort.abort(),35000);
          pending+=decoder.decode(chunk,{stream:true});
          // Network chunks can split a JSON object. Keep its unfinished line
          // until the next chunk supplies the rest of the event.
          const rows=pending.split('\n');pending=rows.pop();
          for(const row of rows){
            if(!row.trim())continue;
            const {data,includes}=JSON.parse(row);
            if(!data)continue;
            const ref=data.referenced_tweets?.find(r=>r.type==='replied_to');
            if(ref) receive(data,includes?.tweets?.find(t=>t.id===ref.id)?.text||'');
          }
        }
      }finally{clearTimeout(watch);abort.abort()}
    }
  }
}
export function eligible(t,id,enterprise){
  return !!(t.author_id && t.author_id!==id && t.in_reply_to_user_id===id && !t.possibly_sensitive &&
    !t.entities?.mentions?.some(m=>m.username.toLowerCase()!==accountName()) &&
    (enterprise || accountMention().test(t.text)));
}
