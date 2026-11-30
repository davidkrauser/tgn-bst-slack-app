import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog, loadCatalog, parsePost, readAnonymizedExample } from "../src/storefront/catalog.js";
import { applyAction, defaults, details, example, home, matches, pipeline, previewLines, restore, sandbox } from "../src/storefront/views.js";
import { registerStorefront } from "../src/storefront/handlers.js";
import { createFakeSlack } from "./helpers/fake-slack.js";

const sale = {kind:"sale", category:"watch", title:"Example diver", askingPrice:275, image:"diver"};
const rows = view => view.blocks.filter(block => block.type === "layout");
const controls = view => view.blocks.flatMap(block => block.elements ?? []);
const items = [...catalog, ...Array.from({length:105}, (_,i) => readAnonymizedExample(sale, i))];

test("approved examples extend fictional fixtures, preserve exact prices and discard source identifiers", t => {
  const dir = mkdtempSync(join(tmpdir(), "storefront-test-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir,"examples.json");
  assert.equal(loadCatalog(null), catalog);
  const add = extra => writeFileSync(file, JSON.stringify(extra));
  add([{...sale, currency:"CAD", threadUrl:"ignored", member:"ignored"}, {...sale, kind:"want", priceBand:"under $400"}]);
  const [first,second] = loadCatalog(file).slice(catalog.length);
  assert.equal(first.price, 275);
  assert.equal(first.terms, "CAD $275");
  assert.equal(second.terms, "under $400");
  assert.doesNotMatch(JSON.stringify(first), /ignored/);
  for (const row of [null, {...sale,title:""}, {...sale,category:"other"}, {...sale,kind:"other"}, {...sale,priceBand:"a\nb"}]) {
    add([row]); assert.throws(() => loadCatalog(file));
  }
  assert.equal(readAnonymizedExample({...sale, askingPrice:null, priceBand:"$1–$99"},0).terms, "Price unavailable");
  assert.equal(readAnonymizedExample({...sale,kind:"trade",priceBand:null},0).terms, "Trade terms not retained");
  assert.equal(readAnonymizedExample({...sale,kind:"want",priceBand:null},0).terms, "Amount not retained");
  assert.equal(parsePost(example).price,300);
  assert.equal(parsePost("[FS] Test\nPrice: $25\nPrice: $50").price,null);
  assert.equal(parsePost("[FS] Test\nPrice: $25 or $50").price,null);
  assert.equal(parsePost("").kind,null);
});

test("Home shows exact prices, 160px thumbnails, a detail button in each card, filters and complete pagination", () => {
  let view=home(defaults,items);
  assert.equal(view.blocks[0].text.text,"BST Storefront");
  assert.deepEqual(view.blocks[1].elements.map(e=>e.action_id),["bst_filter","bst_category","bst_closed"]);
  assert.equal(view.blocks[1].elements[0].initial_option.value,"sale");
  const seen=[];
  for (;;) {
    assert.doesNotMatch(JSON.stringify(view), /bst_pipeline|Data pipeline|Clear filters|bst_search/);
    const cards=rows(view);
    let blockCount=view.blocks.length;
    for (const card of cards) {
      const [image,column]=card.rows[0].items;
      const [date,title,price,button,...notes]=column.block.child_blocks;
      blockCount += 3 + column.block.child_blocks.length;
      assert.equal(card.grid_lines,"outer");
      assert.equal(image.block.type,"image");
      assert.equal(date.type,"context");
      assert.equal(title.elements[0].elements[0].color,"green");
      assert.match(price.text.text,/^\$[\d,]+$/);
      assert.equal(notes.length,0);
      assert.equal(button.elements[0].action_id,"bst_detail");
      seen.push(button.elements[0].value);
    }
    assert.ok(blockCount<=100);
    const next=controls(view).find(b=>b.action_id==="bst_next");
    if (!next) break;
    view=home(applyAction(restore(view),next),items);
  }
  assert.deepEqual(seen,matches(defaults,items).map(r=>r.id));
  assert.deepEqual(restore(home({page:9999},items)),restore(view));
  assert.ok(controls(view).some(b=>b.action_id==="bst_previous"));
  assert.equal(restore({private_metadata:"null"}).kind,"sale");
  assert.equal(applyAction(defaults,{action_id:"bst_next",value:"-1"}),defaults);
  assert.equal(applyAction(defaults,{action_id:"unknown"}),defaults);
  assert.equal(home({kind:"trade",category:"gear"},[]).blocks.at(-1).text.text,"No matches. Try All types or All items.");
  const all=home({kind:"all",closed:true},catalog);
  const images=rows(all).map(row=>row.rows[0].items[0].block);
  assert.ok(images.some(img=>img.alt_text==="No listing photo"));
  assert.ok(images.some(img=>new URL(img.image_url).searchParams.get("w")==="160"));
  for (const item of catalog) assert.equal(details(item).callback_id,"bst_detail_view");
  assert.equal(previewLines(catalog.find(i=>i.id==="pelican"))[3],"Shipping extra");
  assert.equal(previewLines({...sale, posted:"2026-11-26",terms:""})[0],"2026-11-26 · Time unavailable");
  assert.match(previewLines({...sale,kind:"trade",terms:""})[2],/unspecified/);
  assert.match(previewLines({...sale,terms:""})[0],/unavailable/);
  const wanted={...catalog[0],kind:"want",terms:"Open budget",shipping:"Unspecified"};
  const budget=rows(home({kind:"want"},[wanted]))[0].rows[0].items[1].block.child_blocks[2];
  assert.equal(budget.elements[0].elements[0].style.bold,true);
  const detail=pipeline(items.at(-1).id,items);
  const select=detail.blocks[1].elements[0];
  assert.equal(select.options.length,100);
  assert.equal(select.initial_option.value,items.at(-1).id);
});

function harness() {
  const handlers={};
  const app=Object.fromEntries(["event","action","view"].map(name=>[name,(_,fn)=>{handlers[name]=fn}]));
  registerStorefront(app,"T",items);
  const fake=createFakeSlack();
  const {client}=fake;
  const body={team:{id:"T"},view:home(),user:{id:"U"},trigger_id:"trigger"};
  const act=(action,b=body)=>handlers.action({ack:async()=>{},body:b,action,client});
  const open=(event,team="T")=>handlers.event({event:{tab:"home",user:"U",...event},body:{team_id:team},client});
  const modal=id=>({...body,view:{type:"modal",callback_id:id,id:"view",hash:"hash"}});
  return {fake,body,act,open,modal,handlers};
}

test("Home callbacks are workspace scoped and concurrent filter changes are retained",async()=>{
  const {open,act,fake,body}=harness();
  await open({},"another"); await open({tab:"messages"});
  await act({action_id:"bst_detail"},{...body,team:{id:"another"}});
  await act({action_id:"bst_detail",value:"missing"});
  await act({action_id:"unknown"});
  assert.equal(fake.calls.length,0);
  await open({});
  assert.equal(fake.calls[0].method,"views.publish");
  const actions=[
    {action_id:"bst_filter",selected_option:{value:"want"}},
    {action_id:"bst_category",selected_option:{value:"strap"}},
    {action_id:"bst_closed",selected_options:[{value:"closed"}]},
  ];
  await Promise.all(actions.map(a=>act(a)));
  const saved=fake.calls.at(-1).args.view;
  assert.deepEqual(restore(saved),{kind:"want",category:"strap",closed:true,page:0});
  await open({view:saved});
  assert.deepEqual(restore(fake.calls.at(-1).args.view),{...defaults,category:"strap",closed:true});
});

test("layout fallback retries, and Slack failures log only their code",async t=>{
  const {open,fake}=harness();
  const log=t.mock.method(console,"error",()=>{});
  fake.fail("views.publish",1,"invalid_blocks");
  await open({});
  const fallback=fake.calls[1].args.view;
  assert.equal(rows(fallback).length,0);
  assert.ok(fallback.blocks.some(b=>b.accessory?.action_id==="bst_detail"));
  fake.fail("views.publish",3,"ratelimited");
  await open({});
  assert.deepEqual(log.mock.calls[0].arguments,["storefront failed: ratelimited"]);
  await open({});
  assert.equal(fake.calls.length,4);
});

test("details and the private sample inspector open, update, validate and reset",async()=>{
  const {act,modal,body,fake,handlers}=harness();
  await act({action_id:"bst_detail",value:"turtle"});
  await act({action_id:"bst_source",value:"turtle"},modal("bst_detail_view"));
  await act({action_id:"bst_inspect",selected_option:{value:"square"}},modal("bst_pipeline_view"));
  await act({action_id:"bst_try"},modal("bst_pipeline_view"));
  assert.deepEqual(fake.calls.map(x=>x.method),["views.open","views.push","views.update","views.push"]);
  let response;
  const ack=async r=>{response=r};
  const state=value=>({values:{raw:{post:{value}}}});
  const submit=(value,b=body)=>handlers.view({ack,body:b,view:{state:state(value)}});
  await submit(example,{team:{id:"elsewhere"}});assert.equal(response,undefined);
  await submit("");assert.equal(response.response_action,"errors");
  await submit(example);assert.equal(response.response_action,"update");
  const dialog={...modal("bst_sandbox"),state:state(example)};
  await act({action_id:"bst_sold"},dialog);
  assert.match(JSON.stringify(fake.calls.at(-1).args.view),/Simulated seller reply/);
  await act({action_id:"bst_reset"},dialog);
  assert.doesNotMatch(JSON.stringify(fake.calls.at(-1).args.view),/Simulated seller reply/);
  assert.equal(sandbox().callback_id,"bst_sandbox");
});
