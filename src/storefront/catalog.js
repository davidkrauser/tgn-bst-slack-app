import fs from 'node:fs';
const load = name => JSON.parse(fs.readFileSync(new URL(name, import.meta.url), 'utf8'));
const photos = load('./photos.json');

export const kinds = {all:'All types', sale:'For sale', want:'Wanted', trade:'For trade'};
export const categories = {all:'All items', watch:'Watches', strap:'Accessories', gear:'Gear'};
export const statuses = {listed:'Listed · unconfirmed', available:'Confirmed available', pending:'Pending', sold:'Sold', withdrawn:'Withdrawn', fulfilled:'Fulfilled'};
export const closedStatuses = new Set(['pending', 'sold', 'withdrawn', 'fulfilled']);
const categoryKeys = {watches:'watch', accessories:'strap', gear:'gear'};
const tags = {fs:'sale', wtb:'want', wtt:'trade'};
const labels = /^(price|budget|trade|category|condition|location|shipping|posted|status):\s*(.+)$/i;
const dollars = /^(?:(?:up to|under|budget)\s+)?(?:CAD )?\$([\d]+(?:,\d{3})*(?:\.\d{1,2})?)(?:\s+(?:usd|shipped|shipping included|plus (?:shipping|postage)))*$/i;

export function parsePost(raw) {
  const lines = raw.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const first = lines.shift() ?? '';
  const tag = first.match(/^\[(FS|WTB|WTT)\]\s*/i);
  const fields = {};
  const prose = [];
  for (const line of lines) {
    const match = line.match(labels);
    if (!match) { prose.push(line); continue; }
    const key = match[1].toLowerCase();
    fields[key] = key in fields && fields[key] !== match[2] ? null : match[2];
  }
  const kind = tags[tag?.[1]?.toLowerCase()] ?? null;
  const terms = fields[{sale:'price', want:'budget', trade:'trade'}[kind]] ?? '';
  const amount = terms.match(dollars);
  const status = fields.status?.toLowerCase();
  return {kind, title:first.slice(tag?.[0].length ?? 0), description:prose.join('\n'),
    category:Object.hasOwn(categoryKeys, fields.category?.toLowerCase()) ? categoryKeys[fields.category.toLowerCase()] : null, terms,
    price:amount ? Number(amount[1].replaceAll(',','')) : null,
    condition:fields.condition, location:fields.location, shipping:fields.shipping,
    posted:/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(fields.posted) ? fields.posted.slice(0,10) : null,
    postedAt:/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(fields.posted) && Number.isFinite(Date.parse(fields.posted)) ? Date.parse(fields.posted) : null,
    status:Object.hasOwn(statuses,status) ? status : 'listed'};
}

export function readListing({id, image, raw}) {
  return {id, photo:photos[image], raw, ...parsePost(raw)};
}

export function readAnonymizedExample({title,kind,category,askingPrice,currency='USD',priceBand,image},index) {
  const tag = {sale:'FS',want:'WTB',trade:'WTT'}[kind];
  const priceLabel = {sale:'Price',want:'Budget',trade:'Trade'}[kind];
  // Only a single asking price from a sale post may be displayed as its price.
  let terms = priceBand || (kind==='trade'?'Trade terms not retained':'Amount not retained');
  if (kind === 'sale') {
    const known = Number.isFinite(askingPrice) && askingPrice >= 0 && ['USD','CAD'].includes(currency);
    terms = known ? (currency === 'CAD' ? 'CAD ' : '') + '$' +
      askingPrice.toLocaleString('en-US', {maximumFractionDigits:2}) : 'Price unavailable';
  }
  // Demo dates depend only on the example index, never on a member's posting time.
  const exampleAt = Date.UTC(2026,10,28,18) - (index*7727 % 39600)*60000;
  const raw = [
    '['+tag+'] '+title,
    kind === 'sale' ? 'Anonymized catalog example. The price is the asking price from a sale post. The display date is illustrative.' :
      'Anonymized catalog example. The display date is illustrative.',
    'Category: '+categories[category], priceLabel+': '+terms,
    'Posted: '+new Date(exampleAt).toISOString()
  ].join('\n');
  return {...readListing({id:'example-'+(index+1),raw,image}),anonymized:true};
}

export const catalog = load('./sample-posts.json').map(readListing);

export function loadCatalog(path) {
  if (!path) return catalog;
  const examples = JSON.parse(fs.readFileSync(path, 'utf8'));
  if (!Array.isArray(examples) || !examples.every(row => row && typeof row.title === 'string'
    && row.title.trim() && row.title.length <= 75 && !/[\r\n]/.test(row.title)
    && ['sale','want','trade'].includes(row.kind) && ['watch','strap','gear'].includes(row.category)
    && (row.priceBand == null || (typeof row.priceBand === 'string' && row.priceBand.length <= 100
      && !/[\r\n]/.test(row.priceBand))))) {
    throw new TypeError('Invalid storefront catalog');
  }
  return [...catalog, ...examples.map(readAnonymizedExample)];
}
