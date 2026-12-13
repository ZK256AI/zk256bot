import {subjects} from './subjects.mjs';
import {compose,overlaps} from './signal.mjs';
import {randomInt} from 'node:crypto';

export const chains=['Solana','Bitcoin','Ethereum'];
export const themes=subjects.map(s=>s.topic);
export const quantumAngle=/\b(?:quantum|shor|grover|qubits?|ml dsa|slh dsa|ml kem)\b/i;
const includesTerm=(text,term)=>new RegExp('\\b'+term+'s?\\b','i').test(text);
export function technical(text,subject){
  if(!quantumAngle.test(text))return false;
  const fits=s=>includesTerm(text,s.name)&&s.terms.some(t=>includesTerm(text,t))&&
    (!chains.includes(s.topic)||includesTerm(text,s.topic));
  if(subject?!fits(subject):!subjects.some(fits))return false;
  if(/\b(?:shor|grover)(?:'s)? (?:algorithm )?(?:(?:could|can|would|will|might) )?(?:breaks?|cracks?|inverts?|solves?|defeats?) (?:the )?(?:aes-256|ml-kem|ml-dsa|slh-dsa|hqc|chacha20|sha3-256)\b/i.test(text))return false;
  if(/\b(?:shor|grover)(?:'s)? (?:algorithm )?(?:(?:could|can|would|will|might) )?(?:breaks?|cracks?|inverts?|solves?|defeats?) (?:the )?(?:bitcoin mining|sha-?256|sha-?512)\b/i.test(text))return false;
  if(/\bgrover(?:'s)? (?:algorithm )?(?:(?:could|can|would|will|might) )?(?:solves?|breaks?|cracks?) (?:the )?(?:elliptic curve )?(?:discrete log\w*|secp256k1|ed25519|ecdsa)\b/i.test(text))return false;
  return true;
}
export const editorialVoice=`You write as ZKai, an automated account with the voice of an opinionated cryptographer addressing peers. Write in lowercase, in the first person when expressing a judgment. Be exacting, skeptical and personally invested. Use sophisticated vocabulary for a specific reason. Name the operative assumption, articulate the consequence and qualify the conclusion. Prefer the actual term of art to generalities like "quantum risk" or "better security". A well-placed subordinate clause can show exactly where a claim stops being true. Express urgency through the stakes. No ornamental jargon, canned punchlines, imaginary anecdotes, generic ominous endings, lectures, rhetorical questions or acronym lists. Never claim credentials, insider knowledge or firsthand research. This account has no wallet or receiving address on any network and accepts no funds. Never solicit transfers or imply personal holdings. Mention this only when relevant.`;
const persona=editorialVoice+' Each original takes a defensible position. Vary whether the technical premise, concrete exception or policy judgment comes first. Make paragraph two advance the argument.';
const broadcast=`Write 2 compact paragraphs of 180 to 245 characters TOTAL, each at most 160 characters. Return prose paragraphs only. No Morse or suffix. Include a first-person pronoun, the assigned primitive, one listed technical term verbatim, and quantum, Shor or Grover. Spell out the mathematical assumption or operational consequence. Use formal vocabulary where it gives the argument precision, e.g. computational intractability, cryptographic agility, asymmetric exposure, protocol ossification, consensus coordination, retrospective confidentiality, signature deprecation or migration incentives. Choose only language justified by the fact. If assigned a blockchain name include it. Use your own wording. Vary the argument and syntax from recent posts. Never reproduce a reference verbatim. Use only the technical fact provided. Keep future attacks hypothetical. Distinguish proposals from deployments. No guaranteed security, predictions of prices or dates, invented events, quotes, links, instructions or news. ASCII only, no decorative symbols.`;
const angles = [
  'Identify the assumption that would fail first.',
  'Contrast the cost of migration with the cost of waiting.',
  'Examine what remains secure if one assumption fails.',
  'Trace one consequence for people using the protocol.',
  'Separate the theoretical result from hardware requirements.',
  'Challenge a common inference about the security property.'
];

export async function generate(key, {recentSubjects=[], avoid=[], signal}, request=fetch) {
  if(!key)throw Error('OpenAI key required.');
  signal.throwIfAborted();
  const eligible=subjects.filter(s=>!recentSubjects.slice(0,10).includes(s.name));
  const previous=subjects.find(s=>s.name===recentSubjects[0]);
  const choices=eligible.filter(s=>s.topic!==previous?.topic);
  const {topic,name:primitive,terms,fact}=choices[randomInt(choices.length)];
  const angle=angles[randomInt(angles.length)];
  const recentEndings=avoid.map(text=>text.slice(-80));
  const research='Technical fact for this post: '+fact;
  for(let i=0;i<2;i++){
    const res=await request('https://api.openai.com/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model:'gpt-4.1-mini',store:false,max_completion_tokens:220,
        messages:[{role:'system',content:[persona,research,broadcast].join(' ')+(i?' Try two sentences of about 100 characters each. Include the assigned primitive and one exact technical term. Begin one paragraph with a first-person position.':'')},
          {role:'user',content:JSON.stringify({topic,primitive,terms,angle,recentEndings})}],
        response_format:{type:'json_schema',json_schema:{name:'transmission',strict:true,schema:{type:'object',additionalProperties:false,
          required:['paragraphs'],properties:{paragraphs:{type:'array',items:{type:'string'}}}}}}})});
    if(!res.ok)throw Error('OpenAI returned '+res.status+'. Check key, billing and limits.');
    try{
      const {paragraphs}=JSON.parse((await res.json()).choices[0].message.content);
      if(!Array.isArray(paragraphs)||paragraphs.length!==2)continue;
      if(paragraphs.some(p=>typeof p!=='string'||!p.trim()||p.length>160))continue;
      const fragments=paragraphs.map(p=>p.toLowerCase().replace(/\s+/g,' ').trim());
      if(fragments[0]===fragments[1])continue;
      const post=compose(fragments.join('\n\n'));
      const body=fragments.join(' ');
      if(/[\/@#_]|\.{3}|-{3}/.test(body))continue;
      if(!/\b(?:i|i'm|i've|i'd|me|my)\b/.test(body)||body.length<140||!fragments.some(p=>p.length>=75))continue;
      if(/["]|\.{4}|\b(?:cracked|broken|compromised|hacked|stolen|broke|leak\w*|guarantees? anonymity|always private|all zk proofs|every zk proof|yesterday|last week|breaking news|room went quiet|i asked)\b/.test(body))continue;
      if(/\d/.test(body.replace(/\b(?:ed25519|edwards25519|secp256k1|sha-?256|sha-?512|sha3-256|bls12-381|groth16|2\^128|aes-256|x25519mlkem768|x25519|chacha20|ml-kem-768)\b/g,'')))continue;
      if(/\b(?:quantum|qubits?|shor)\b/.test(body)&&/\b(?:already|today|now|currently|can|will)\b/.test(body)&&/\b(?:break|breaks|forge|forges|recover|recovers|steal|steals|crack|cracks|drain|drains|decrypt|decrypts)\b/.test(body))continue;
      if(!technical(body,{topic,name:primitive,terms}))continue;
      if(/\b(?:breaks?|forge[sd]?|recover[sy]?|steals?|cracks?|drains?|decrypts?|bypass(?:es)?)\b/.test(body)&&!/\b(?:if|could|might|would|future|sufficiently)\b/.test(body))continue;
      if(recentEndings.some(s=>s.length>12&&body.endsWith(s.toLowerCase())))continue;
      if(overlaps(body,avoid)||overlaps(body,[fact]))continue;
      return {text:post.text,key:post.key,subject:primitive};
    }catch{}
  }
  throw Error('No valid original returned. Nothing sent.');
}
