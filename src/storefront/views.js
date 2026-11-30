import { randomUUID } from 'node:crypto';
import { catalog, kinds, categories, statuses, closedStatuses, parsePost } from './catalog.js';

export const defaults = {kind:'sale', category:'all', closed:false,page:0};
const homeBlockLimit = 100;
const storefrontTitle = 'BST Storefront';
const plain = text => ({type:'plain_text', text});
const md = text => ({type:'mrkdwn', text});
const esc = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const section = text => ({type:'section', text});
const context = text => ({type:'context', elements:[plain(text)]});
const button = (action_id, label, value) => ({type:'button', action_id, text:plain(label),
  ...(value ? {value} : {})});
const actions = elements => ({type:'actions', elements});
const divider = () => ({type:'divider'});
const option = ([value, label]) => ({value,text:plain(label)});
const visible = (item,state) => state.closed || !closedStatuses.has(item.status);
const modal = (label, blocks) => ({type:'modal', title:plain(label), close:plain('Back'), blocks});
const photoCredit = p => md('Reference photo of '+esc(p.alt)+' · <'+p.page+'|'+esc(p.author)+'> · '+(p.licenseUrl ? '<'+p.licenseUrl+'|'+esc(p.license)+'>' : esc(p.license)));
const noPhoto = {type:'image',image_url:'https://placehold.co/160x160/858585/858585.png',alt_text:'No listing photo'};
const badgeColors = {sale:'green',want:'red',trade:'orange'};

export function matches(state, items=catalog) {
  const rows = items.filter(item => visible(item,state) && (state.kind==='all' || item.kind===state.kind)
    && (state.category==='all' || item.category===state.category));
  return rows.sort((a,b)=>{
    return (b.postedAt ?? (Date.parse(b.posted) || 0)) - (a.postedAt ?? (Date.parse(a.posted) || 0)) || a.id.localeCompare(b.id);
  });
}

const closedOption = option(['closed','Include pending / closed']);
function homeControls(state, items) {
  const kindOptions = ['sale','want','trade','all'].map(key => {
    const count = items.filter(item => (key === 'all' || item.kind === key) && visible(item,state)).length;
    return option([key,kinds[key]+' · '+count]);
  });
  const categoryOptions = Object.entries(categories).map(option);
  return [
    {type:'header',text:plain(storefrontTitle)},
    actions([
      {type:'static_select',action_id:'bst_filter',placeholder:plain('Listing type'),options:kindOptions,
        initial_option:kindOptions.find(o => o.value === state.kind)},
      {type:'static_select',action_id:'bst_category',placeholder:plain('Category'),options:categoryOptions,
        initial_option:categoryOptions.find(o => o.value === state.category)},
      {type:'checkboxes',action_id:'bst_closed',options:[closedOption],...(state.closed?{initial_options:[closedOption]}:{})}])
  ];
}
const fallbackClock = new Intl.DateTimeFormat('en-US',{
  timeZone:'UTC',weekday:'short',month:'short',day:'numeric',year:'numeric',
  hour:'numeric',minute:'2-digit',timeZoneName:'short'
});

export function previewLines(item) {
  const date = item.postedAt != null ? fallbackClock.format(item.postedAt)
    : item.posted ? item.posted+' · Time unavailable' : 'Post date and time unavailable';
  const terms = item.terms?.trim() || '';
  const price = terms.replace(/\s+(shipped|shipping included|plus (?:shipping|postage))$/i,'')
    || (item.kind==='trade'?'Trade terms unspecified':'Price unspecified');
  const shipping = item.shipping || (/\bplus (shipping|postage)$/i.test(terms) ? 'Shipping extra'
    : /\b(shipped|shipping included)$/i.test(terms) ? 'Shipping included' : 'Shipping unspecified');
  const lines = [date,kinds[item.kind]+' '+item.title,(item.kind==='want'?'Budget: ':'')+price];
  if (!/^(?:shipping\s+)?(?:included|unspecified|not specified)$/i.test(shipping.trim())) lines.push(shipping);
  return lines;
}

function listingRow(item) {
  const [date,title,price,shipping] = previewLines(item);
  const timestamp = item.postedAt == null ? null : Math.floor(item.postedAt/1000);
  const format = '{date_long}, {time}';
  const fallbackDate = timestamp == null ? esc(date) : '<!date^'+timestamp+'^'+format+'|'+esc(date)+'>';
  const summary = md(fallbackDate+'\n*'+esc(title)+'*');
  const dateLine = {type:'context',elements:[md(fallbackDate)]};
  const heading = {type:'rich_text',elements:[{type:'rich_text_section',elements:[
    {type:'tag',text:kinds[item.kind],color:badgeColors[item.kind]},
    {type:'text',text:' '+item.title,style:{bold:true}}
  ]}]};
  let amount = section(plain(price));
  if (item.kind !== 'trade' && /\d/.test(price) && price.length <= 150) {
    amount = {type:'header',level:1,text:plain(price)};
  } else if (item.kind === 'want') {
    amount = {type:'rich_text',elements:[{type:'rich_text_section',
      elements:[{type:'text',text:price,style:{bold:true}}]}]};
  }
  const open = button('bst_detail','View listing',item.id);
  const image = item.photo?.thumbnailUrl
    ? {type:'image',image_url:item.photo.thumbnailUrl,alt_text:'Reference photo: '+item.photo.alt}
    : noPhoto;
  // Keep the date in the body to use Slack's smaller context typography.
  const emptyHeader = {type:'rich_text',elements:[{type:'rich_text_section',elements:[]}]};
  const shippingNotes = shipping ? [context(shipping)] : [];
  const body = {type:'container',rich_text_title:emptyHeader,width:'full',
    child_blocks:[dateLine,heading,amount,actions([open]),...shippingNotes]};
  return {type:'layout',label:item.title,grid_lines:'outer',rows:[{items:[
    {width:'narrow',horizontal_alignment:'end',block:image},
    {width:'wide',block:body}
  ]}],fallback:[
    {type:'context',elements:[image,summary]},
    amount,...shippingNotes,
    {...section(plain(statuses[item.status] || 'Listed')),accessory:open}
  ]};
}

function listingPages(rows, fixedBlocks) {
  const pages = [[]];
  let used = fixedBlocks;
  for (const item of rows) {
    const row = listingRow(item);
    const body = row.rows[0].items[1].block;
    // Count the layout, all layout items, container title and body blocks.
    const cost = 2 + row.rows.reduce((sum,r)=>sum+r.items.length,0) + body.child_blocks.length;
    if (used + cost > homeBlockLimit) {
      pages.push([]);
      used = fixedBlocks;
    }
    pages.at(-1).push(row);
    used += cost;
  }
  return pages;
}

export function home(input=defaults, items=catalog) {
  const state = {...defaults,...input};
  const rows = matches(state, items);
  const blocks = homeControls(state, items);
  blocks.push(context(rows.length+' '+(state.kind==='want'?'request':'listing')+(rows.length===1?'':'s')));
  const pages = listingPages(rows, blocks.length + 2);
  const lastPage = pages.length - 1;
  state.page = Math.min(lastPage,Math.max(0,Number.isSafeInteger(state.page)?state.page:0));
  blocks.push(...pages[state.page]);
  if (lastPage>0) {
    const navigation = [];
    if (state.page>0) navigation.push(button('bst_previous','Previous',String(state.page-1)));
    if (state.page<lastPage) navigation.push(button('bst_next','Next',String(state.page+1)));
    blocks.push(context('Page '+(state.page+1)+' of '+(lastPage+1)),actions(navigation));
  }
  if (!rows.length) blocks.push(section(plain('No matches. Try All types or All items.')));
  return {type:'home',callback_id:'bst_browse',private_metadata:JSON.stringify(state),blocks};
}

export function restore(view) {
  let s;
  try { s=JSON.parse(view?.private_metadata); } catch {return {...defaults};}
  return {kind:Object.hasOwn(kinds,s?.kind)?s.kind:defaults.kind,category:Object.hasOwn(categories,s?.category)?s.category:'all',
    closed:s?.closed===true,page:Number.isSafeInteger(s?.page)&&s.page>=0?s.page:0};
}
export function applyAction(state,a) {
  const id=a.action_id, selected=a.selected_option?.value;
  if (id==='bst_previous' || id==='bst_next') {
    const page=Number(a.value);
    return Number.isSafeInteger(page)&&page>=0 ? {...state,page} : state;
  }
  if(id==='bst_clear') return {...defaults};
  if(id==='bst_closed') return {...state,page:0,closed:!!a.selected_options?.some(o=>o.value==='closed')};
  const kind=id.startsWith('bst_mode_')?id.slice(9):id==='bst_filter'?selected:null;
  const category=id.startsWith('bst_cat_')?id.slice(8):id==='bst_category'?selected:null;
  if(Object.hasOwn(kinds,kind)) return {...state,kind,page:0};
  if(Object.hasOwn(categories,category)) return {...state,category,page:0};
  return state;
}

function specs(i) {
  const pairs=[['Listing type',kinds[i.kind]],['Category',categories[i.category]],['Price / trade',i.terms],
    ['Status',statuses[i.status]],['Condition',i.condition],['Location',i.location],['Posted',i.posted]];
  if(i.shipping) pairs.push(['Shipping',i.shipping]);
  return {type:'section',fields:pairs.map(([k,v])=>plain(k+'\n'+(v||'Unspecified')))};
}
export function details(i) {
  const blocks=[];
  if(i.photo) {
    const detailUrl = 'https://wsrv.nl/?'+new URLSearchParams({url:i.photo.url,w:'500',output:'jpg'});
    blocks.push({type:'image',image_url:detailUrl,alt_text:'Reference photo: '+i.photo.alt},
      {type:'context',elements:[photoCredit(i.photo)]});
  }
  blocks.push({type:'header',text:plain(i.title)},section(plain(i.description)),specs(i),divider(),
    context(i.anonymized ? 'Example listing · No seller or source thread attached.' : 'Fictional snapshot · No seller thread is attached to this example.'),
    actions([button('bst_source','Inspect sample post',i.id)]));
  return {...modal('Listing details',blocks),callback_id:'bst_detail_view'};
}
export const example='[FS] Seiko SKX007\nBlack dial on rubber. Box included.\nPrice: $300 USD\nCategory: Watches\nLocation: US-MA\nCondition: Good';
export function pipeline(id, items=catalog) {
  const i=items.find(row=>row.id===id)??items[0];
  // Slack accepts up to 100 options per static select. Keep the inspected item reachable.
  const visible=items.slice(0,100);
  if (!visible.includes(i)) visible[visible.length-1]=i;
  const options=visible.map(row=>option([row.id,row.title]));
  return {...modal('From post to listing',[
    section(plain('Choose a catalog example to compare its sample text with the fields extracted by the parser.')),
    actions([{type:'static_select',action_id:'bst_inspect',options,initial_option:options.find(o=>o.value===i.id)}]),
    section(md(i.anonymized?'*Reconstructed example*':'*Original sample post*')),section(plain(i.raw)),divider(),section(md('*Parsed fields*')),specs(i),
    actions([button('bst_try','Try a local update')])]),callback_id:'bst_pipeline_view'};
}
export function sandbox(raw=example,replay=false,parsed=false) {
  const i=parsePost(raw);
  const blocks=[{type:'input',block_id:'raw_'+randomUUID(),label:plain('Fictional post'),element:{
    type:'plain_text_input',multiline:true,max_length:1200,initial_value:raw,action_id:'post'}}];
  if(parsed) {
    blocks.push(section(md('*Parsed result*')),section(plain(i.title||'Untitled')),specs(replay?{...i,status:'sold'}:i));
    if(replay) blocks.push(context('Simulated seller reply: SOLD. The catalog is unchanged.'));
  }
  blocks.push(actions([...(parsed&&!replay?[button('bst_sold','Replay seller SOLD')]:[]),button('bst_reset','Reset example')]));
  return {...modal('Parser sandbox',blocks),callback_id:'bst_sandbox',submit:plain('Parse post')};
}
