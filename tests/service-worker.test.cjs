const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync('site/sw.js', 'utf8');
const {shell} = JSON.parse(fs.readFileSync('site/version.json'));
const scope = 'https://example.org/nashe-svitlo/';

function worker({offline = false, missing = false, slow = false} = {}) {
  const events = {}, reads = [], network = [], writes = [];
  const context = {
    self: {registration: {scope}, location: new URL(scope),
           addEventListener(name, handler) { events[name] = handler; }},
    caches: {
      async match(key, options) {
        reads.push([key.url || key, options?.cacheName]);
        return missing ? undefined : 'installed';
      },
      async open() { return {put: async request => writes.push(request.url || request)}; }
    },
    URL, Response, setTimeout, clearTimeout,
    async fetch(request, options) {
      network.push([request.url, options?.cache]);
      if (offline) throw new Error('offline');
      if (slow) await new Promise(resolve=>setTimeout(resolve,420));
      return {ok:true, clone:()=>({}), body:'network'};
    }
  };
  vm.runInNewContext(source, vm.createContext(context));
  async function read(path, init = {}) {
    let response;
    const pending = [];
    events.fetch({
      request:{url:new URL(path,scope).href, method:'GET', ...init},
      waitUntil:p=>pending.push(p), respondWith:p=>{response=p;}
    });
    const value = await response;
    await Promise.all(pending);
    return value;
  }
  return {read, reads, network, writes};
}

test('installed CSS and scripts are served only from the current release', async()=>{
  const w = worker();
  for (const name of ['ecoflow.css','ecoflow-live.js','ecoflow.js']) {
    assert.equal(await w.read(name+'?v='+shell), 'installed');
  }
  assert.equal(w.network.length, 0);
  assert.ok(w.reads.every(([,key])=>key==='nashe-svitlo-static-v'+shell));
});

test('a new release bypasses the old cache and cannot overwrite it', async()=>{
  const w = worker();
  assert.equal((await w.read('ecoflow.js?v='+(shell+1))).body,'network');
  assert.equal((await w.read('./',{mode:'navigate'})).body,'network');
  assert.deepEqual(w.reads, []);
  assert.deepEqual(w.writes, []);
});

test('explicit reload and missing asset fetch and repair the exact version', async()=>{
  for (const missing of [false,true]) {
    const w = worker({missing});
    const path = 'ecoflow.css?v='+shell;
    assert.equal((await w.read(path, missing ? {} : {cache:'reload'})).body,'network');
    assert.deepEqual(w.writes,[scope+path]);
  }
});

test('offline navigation uses installed HTML and never substitutes old readings', async()=>{
  const w = worker({offline:true});
  assert.equal(await w.read('./',{mode:'navigate'}),'installed');
  for (const path of ['data.json?t=1','ecoflow-live-config.json','ecoflow-snapshot.json']) {
    await assert.rejects(w.read(path), /offline/);
  }
  assert.deepEqual(w.reads,[['./','nashe-svitlo-static-v'+shell]]);
  assert.equal(await w.read('https://other.example/snapshot'), undefined);
  assert.equal(await w.read('case-study/',{mode:'navigate'}), undefined);
});

test('slow dashboard navigation uses only installed HTML while data still requires network',async()=>{
 const w=worker({slow:true});
 assert.equal(await w.read('./?launch=1',{mode:'navigate'}),'installed');
 assert.deepEqual(w.reads,[['./','nashe-svitlo-static-v'+shell]]);
 assert.equal((await w.read('data.json')).body,'network');
 assert.equal(w.reads.length,1);
 const cold=worker({slow:true,missing:true});
 assert.equal((await cold.read('index.html',{mode:'navigate'})).body,'network');
 assert.equal(cold.network.length,1);
});
