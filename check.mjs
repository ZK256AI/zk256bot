// Offline integration tests. The worker uses in-memory SQLite and a fake clock.
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { subjects } from './subjects.mjs';
import { cleanMessage, writeReply } from './replies.mjs';
import { fingerprint, overlaps } from './signal.mjs';

process.env.ZKAI_SELFTEST = '1';
process.env.X_EXPECTED_USERNAME = 'fixture';
let now = Date.now();
Date.now = () => now;
let calls = 0, mode = 'normal', release, incoming;
const sent = [], used = [];
const ok = value => Response.json(value);
const model = value => ok({ choices: [{ message: { content: JSON.stringify(value) } }] });
const pass = label => console.log('PASS ' + label);
const token = () => Array.from({ length: 6 }, () => String.fromCharCode(randomInt(97,123))).join('');
const noise = () => Array.from({ length: 12 },token).join(' ');

globalThis.fetch = async (url, options) => {
  const path = new URL(url).pathname;
  const body = options.body && JSON.parse(options.body);
  if (path === '/2/users/me') return ok({ data: { id: '1', username: 'fixture' } });
  if (path.endsWith('/rules')) return ok({ data: [{ value: 'to:fixture -is:retweet' }] });
  if (path.endsWith('/stream')) {
    return new Response(new ReadableStream({ start(c) {
      incoming = item => c.enqueue(new TextEncoder().encode(JSON.stringify({data:item})+'\n'));
      options.signal.addEventListener('abort', () => c.close(), { once: true });
    }}));
  }
  if (path === '/2/tweets') {
    sent.push(body);
    return ok({ data: { id: String(sent.length + 1) } });
  }
  assert.equal(path, '/v1/chat/completions');
  const input = JSON.parse(body.messages[1].content);
  if (input.incoming) return model({ answer: token(), qualification: '', walletRequest: false });
  calls++;
  assert.equal(body.store, false);
  assert.deepEqual(Object.keys(input).sort(), ['angle','primitive','recentEndings','terms','topic']);
  if (mode === 'failure') return new Response(null, {status:503});
  if (mode === 'invalid') return model({paragraphs:[]});
  if (mode === 'slow') await new Promise(resolve => {release=resolve});
  if (mode === 'normal') {
    assert(!used.slice(-10).includes(input.primitive));
    used.push(input.primitive);
  }
  const {topic, primitive, terms} = input;
  return model({ paragraphs: [['i','quantum',topic,primitive,terms[0],noise()].join(' '),noise()] });
};

const {action,publish} = await import('./worker.mjs');
const state = () => action({op:'state'});
const start = () => action({op:'start'});
const pause = () => action({op:'pause'});
const tick = () => new Promise(resolve => setImmediate(resolve));
const config = (auto,originals) => action({op:'config',min:10,max:20,auto,originals});
await action({op:'connect',consumer:'test',secret:'test',token:'test',tokenSecret:'test',bearer:'test'});
await config(false,true);
await assert.rejects(start,/OpenAI/);
await action({op:'connect',ai:'test'});
await start();
const initial=await state();
assert(!('queue' in initial));
assert(!('draft' in initial));
assert.equal(calls,0);
await publish();
assert.equal(calls,0);
assert.equal(sent.length,0);
pass('No prewritten posts, startup generation or future text in state');

assert.equal(new Set(subjects.map(s=>s.name)).size,subjects.length);
for (let i=0;i<30;i++) {
  const {next}=await state();
  assert(next-now>=600000 && next-now<=1200000);
  now=next;
  await Promise.all([publish(),publish()]);
  assert.equal(sent.length,i+1);
  assert.equal(calls,i+1);
}
assert.equal(new Set(sent.map(p=>p.text)).size,30);
pass('Thirty publishing windows, one fresh generation per window and no recent primitive reuse');

for (mode of ['failure','invalid']) {
  now=(await state()).next;
  await publish();
  const s=await state();
  assert.equal(sent.length,30);
  assert(s.next>now && s.postError);
}
pass('Provider failure and malformed output skip delivery without fallback text');
mode='slow';
now=(await state()).next;
const pending=publish();
await tick();
assert.equal((await state()).generating,true);
await pause();
release();
await pending;
assert.equal(sent.length,30);
pass('Pausing during generation prevents delivery');

assert.equal(fingerprint('A B'),fingerprint('a, b!'));
assert(overlaps('alpha beta gamma delta',['gamma delta alpha beta']));
assert(!cleanMessage('see https://example.invalid').includes('https'));
await assert.rejects(writeReply('test',{q:'wallet?'},async()=>model({
  answer:token(),qualification:'',walletRequest:true
})));
pass('Duplicate detection, redaction and wallet policy');

await config(true,false);
await start();
await tick();
const event={referenced_tweets:[{type:'replied_to',id:'3'}],id:'9',author_id:'7',in_reply_to_user_id:'1',text:'@fixture '+token()};
incoming(event);
incoming(event);
await tick();
const jobs=(await state()).pending;
assert.equal(jobs.length,1);
assert(jobs[0].dueAt-now>=30000 && jobs[0].dueAt-now<=60000);
incoming({...event,id:'10',text:'@fixture STOP'});
await tick();
incoming({...event,id:'11'});
await tick();
assert.equal((await state()).pending.length,0);
await pause();
assert.equal(sent.length,30);
pass('Reply timing, deduplication and opt-out cancellation');


