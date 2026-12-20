const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function fixture(fetch){
 const source=fs.readFileSync(path.join(__dirname,'../site/dashboard.js'),'utf8');
 const block=source.slice(source.indexOf('let seasonLoading='),source.indexOf('function closeViewMenu('));
 const rendered=[];
 const context={fetch,renderSeasonStats:data=>rendered.push(data),seasonResponse:null,
  setTimeout,clearTimeout,AbortController,$:()=>({})};
 vm.runInNewContext(block,context);
 return {rendered,refresh:context.refreshSeasonStats};
}

test('season history revalidates, keeps the previous pair on error and handles removal of ETag',async()=>{
 const calls=[];
 const responses=[
  new Response('{"n":1}',{headers:{ETag:'"a"'}}),
  new Response(null,{status:304}),
  new Response('invalid',{headers:{ETag:'"b"'}}),
  new Response('{"n":2}'),
  new Response('{"n":3}',{headers:{ETag:'"c"'}})
 ];
 const view=fixture(async(url,{headers})=>{
  calls.push(headers['If-None-Match']);
  return responses.shift();
 });
 for(let i=0;i<5;i++)await view.refresh();
 assert.deepEqual(calls,[undefined,'"a"','"a"','"a"',undefined]);
 assert.deepEqual(view.rendered.map(x=>x.n),[1,1,2,3]);
});

test('overlapping history requests share one transfer and unsolicited 304 cannot create a record',async()=>{
 let calls=0;
 const view=fixture(async()=>++calls===1?new Response(null,{status:304}):new Response('{}'));
 await Promise.all([view.refresh(),view.refresh()]);
 assert.equal(calls,1);
 assert.equal(view.rendered.length,0);
 await view.refresh();
 assert.equal(view.rendered.length,1);
});
