import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureGroupKeys, groupModels } from "../src/groups.mjs";
const json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{"content-type":"application/json"}});
test("ensureGroupKeys reuses existing and creates missing", async()=>{
  const posts=[];
  const fetchImpl=async(url,init={})=>{const u=String(url);
    if(u.includes("groups/available")) return json({code:0,data:[{id:1,name:"GPT-限时福利",rate:0.1},{id:2,name:"特惠Claude-Max",rate:0.6}]});
    if(u.includes("api/v1/keys?")) return json({code:0,data:{items:[{name:"magpie-GPT-限时福利",key:"sk-existing",group_id:1,status:"active"}]}});
    if(u.endsWith("api/v1/keys")&&init.method==="POST"){posts.push(JSON.parse(init.body));return json({code:0,data:{key:"sk-created",name:posts[0].name}});}
    return json({},404);};
  const r=await ensureGroupKeys({session:{accessToken:"at"},fetchImpl});
  assert.equal(r.groups.length,2); assert.equal(r.reused,1); assert.equal(r.created,1);
  assert.equal(posts[0].name,"magpie-特惠Claude-Max"); assert.equal(posts[0].group_id,2);
});
test("groupModels prefixes ids with group slug", async()=>{
  const fetchImpl=async()=>json({data:[{id:"gpt-6-astra"}]});
  const rows=await groupModels([{name:"GPT-限时福利",slug:"gpt",rate:0.1,key:"sk-x"}],{fetchImpl});
  assert.equal(rows[0].id,"gpt/gpt-6-astra"); assert.match(rows[0].name,/0\.1x/);
});
