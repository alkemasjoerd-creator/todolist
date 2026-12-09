import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { leesRegel } from './invoer.js';

const STANDAARD_LABELS = [
  { naam: 'Werk', kleur: '#2563eb' },
  { naam: 'Privé', kleur: '#64748b' },
];
const VIEWS = [
  ['vandaag', 'Vandaag'],
  ['inbox', 'Inbox'],
  ['week', 'Week'],
  ['wacht', 'Wacht'],
  ['alles', 'Alles'],
  ['radar', 'Radar'],
  ['klaar', 'Klaar'],
];
const BRON = { handmatig: '', plak: 'geplakt', mail: 'mail', meeting: 'meeting', agent: 'agent' };
// Wacht en Radar zijn geen acties voor vandaag: de knop Vandaag bij het invoeren geldt er niet voor.
const LATER = new Set(['wacht', 'radar']);
const HINT = 'Snel: #label  @persoon  /wacht  /radar  !deadline  en als laatste woord vr, morgen of 12-12';

const S = { acties: [], labels: [], view: 'vandaag', label: null, zoek: '', nieuwVandaag: true, bewerkId: null, bewerkSoort: 'actie' };
const $ = (id) => document.getElementById(id);

/* ---------- hulpjes ---------- */

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(c));
  }
  return e;
}

const nul = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${nul(d.getMonth() + 1)}-${nul(d.getDate())}`;
const vandaag = () => iso(new Date());
function plusDagen(n) { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); }
function volgendeMaandag() { const d = new Date(); d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7)); return iso(d); }
function alsDatum(s) { return new Date(s + 'T12:00:00'); }
function dagNaam(s, lang) {
  if (s === vandaag()) return 'vandaag';
  if (s === plusDagen(1)) return 'morgen';
  if (s === plusDagen(-1)) return 'gisteren';
  return alsDatum(s).toLocaleDateString('nl-NL', lang
    ? { weekday: 'long', day: 'numeric', month: 'long' }
    : { weekday: 'short', day: 'numeric', month: 'short' });
}
const hoofd = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const nieuwId = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

let meldingKlok;
function meld(tekst) {
  const m = $('melding');
  m.textContent = tekst;
  m.hidden = false;
  clearTimeout(meldingKlok);
  meldingKlok = setTimeout(() => { m.hidden = true; }, 5000);
}

/* ---------- opslag: proef (dit apparaat) of Supabase ---------- */

function proefOpslag() {
  const SLEUTEL = 'acties-proef';
  let geheugen = null;
  const lees = () => {
    try { return JSON.parse(localStorage.getItem(SLEUTEL)) || { labels: [], acties: [] }; }
    catch { return geheugen || { labels: [], acties: [] }; }
  };
  const bewaar = (d) => {
    geheugen = d;
    try { localStorage.setItem(SLEUTEL, JSON.stringify(d)); } catch { /* alleen in het geheugen */ }
  };
  return {
    proef: true,
    async laad() { return geheugen || lees(); },
    async voegToe(rijen) { const d = lees(); d.acties.push(...rijen); bewaar(d); },
    async wijzig(id, stuk) { const d = lees(); Object.assign(d.acties.find((a) => a.id === id) || {}, stuk); bewaar(d); },
    async verwijder(id) { const d = lees(); d.acties = d.acties.filter((a) => a.id !== id); bewaar(d); },
    async labelErbij(l) { const d = lees(); d.labels.push(l); bewaar(d); },
    async labelWijzig(id, stuk) { const d = lees(); Object.assign(d.labels.find((l) => l.id === id) || {}, stuk); bewaar(d); },
    async labelWeg(id) {
      const d = lees();
      d.labels = d.labels.filter((l) => l.id !== id);
      d.acties.forEach((a) => { if (a.label_id === id) a.label_id = null; });
      bewaar(d);
    },
  };
}

function supabaseOpslag(sb) {
  const ok = ({ error, data }) => { if (error) throw error; return data; };
  return {
    proef: false,
    async laad() {
      const [labels, acties] = await Promise.all([
        sb.from('labels').select('*').order('volgorde').then(ok),
        sb.from('acties').select('*').or(`status.neq.klaar,klaar_op.gte.${plusDagen(-30)}`).order('aangemaakt').then(ok),
      ]);
      return { labels, acties };
    },
    async voegToe(rijen) { ok(await sb.from('acties').insert(rijen)); },
    async wijzig(id, stuk) { ok(await sb.from('acties').update(stuk).eq('id', id)); },
    async verwijder(id) { ok(await sb.from('acties').delete().eq('id', id)); },
    async labelErbij(l) { ok(await sb.from('labels').insert(l)); },
    async labelWijzig(id, stuk) { ok(await sb.from('labels').update(stuk).eq('id', id)); },
    async labelWeg(id) { ok(await sb.from('labels').delete().eq('id', id)); },
  };
}

let opslag;
let sb = null;

async function verversen() {
  try {
    const d = await opslag.laad();
    S.labels = d.labels;
    S.acties = d.acties;
    teken();
  } catch (e) {
    meld('Laden lukt niet. Controleer de verbinding.');
    console.error(e);
  }
}

// Eerst het scherm bijwerken, dan opslaan. Mislukt het opslaan, dan opnieuw laden.
async function bewaar(werk) {
  teken();
  try { await werk(); }
  catch (e) { console.error(e); meld('Opslaan is niet gelukt. De lijst is opnieuw geladen.'); await verversen(); }
}

/* ---------- acties ---------- */

function wijzigActie(id, stuk) {
  const a = S.acties.find((x) => x.id === id);
  if (!a) return;
  stuk = { ...stuk, bijgewerkt: new Date().toISOString() };
  Object.assign(a, stuk);
  return bewaar(() => opslag.wijzig(id, stuk));
}

function zetKlaar(a, klaar) {
  return wijzigActie(a.id, klaar
    ? { status: 'klaar', klaar_op: new Date().toISOString() }
    : { status: 'open', klaar_op: null });
}

function zetVandaag(a) {
  const t = vandaag();
  const aan = !(a.wanneer && a.wanneer <= t);
  return wijzigActie(a.id, { wanneer: aan ? t : null, status: a.status === 'inbox' && aan ? 'open' : a.status });
}

const schoon = (r) => r.replace(/^\s*(?:[-*•–]|\[[ xX]?\]|\d+[.)])\s+/, '').trim();

function regelsUitInvoer() {
  return $('nieuw-tekst').value.split(/\r?\n/).map(schoon).filter(Boolean);
}

// Een gelezen regel (zie invoer.js) wordt een actie. Wat de regel zelf zegt, gaat voor de keuzes onder het invoerveld.
function nieuweRij(g, basis, bron) {
  const label_id = g.label ? g.label.id : ($('nieuw-label').value || null);
  const wanneer = g.wanneer || (S.nieuwVandaag && !LATER.has(g.status) ? vandaag() : null);
  const status = g.status || (label_id || wanneer || g.deadline ? 'open' : 'inbox');
  const rij = { ...basis, id: nieuwId(), tekst: g.tekst, notitie: null, label_id, wanneer, deadline: g.deadline, status, bron };
  if (g.persoon) rij.persoon = g.persoon; // alleen meesturen als hij er is
  return rij;
}

function waarHeen(r) {
  if (S.label && (S.label === 'geen' ? r.label_id : r.label_id !== S.label)) {
    const lab = S.labels.find((l) => l.id === r.label_id);
    return `Toegevoegd onder ${lab ? lab.naam : 'Zonder label'}.`;
  }
  if (r.status === 'inbox') return 'Toegevoegd aan de Inbox.';
  if (r.status === 'wacht') return `Toegevoegd aan Wacht${r.persoon ? ` (${r.persoon})` : ''}.`;
  if (r.status === 'radar') return 'Toegevoegd aan Radar.';
  return eerste(r) ? `Gepland voor ${dagNaam(eerste(r))}.` : 'Toegevoegd aan Alles.';
}

function voegToe(alsEen) {
  const ruw = $('nieuw-tekst').value.trim();
  const regels = regelsUitInvoer();
  if (!regels.length) return;
  const nu = new Date().toISOString();
  const basis = { deadline: null, klaar_op: null, bron_ref: null, aangemaakt: nu, bijgewerkt: nu };
  let rijen;
  if (alsEen && regels.length > 1) {
    rijen = [{ ...basis, id: nieuwId(), tekst: regels[0].slice(0, 140), notitie: ruw, label_id: $('nieuw-label').value || null, wanneer: null, status: 'inbox', bron: 'plak' }];
  } else {
    const bron = regels.length > 1 ? 'plak' : 'handmatig';
    rijen = regels.map((r) => nieuweRij(leesRegel(r, S.labels), basis, bron));
  }
  S.acties.push(...rijen);
  $('nieuw-tekst').value = '';
  invoerBijwerken();
  // Zeg waar een actie heen ging als hij niet in de huidige weergave staat.
  const zichtbaar = new Set(groepen().flatMap((g) => g.items.map((a) => a.id)));
  const elders = rijen.filter((r) => !zichtbaar.has(r.id));
  if (!elders.length) $('melding').hidden = true; // een oude melding hoort niet bij deze actie
  else if (elders.length === 1) meld(waarHeen(elders[0]));
  else if (elders.length > 1) {
    meld(elders.every((r) => r.status === 'inbox') ? `${elders.length} acties toegevoegd aan de Inbox.` : `${elders.length} acties staan in een andere weergave.`);
  }
  return bewaar(() => opslag.voegToe(rijen));
}

/* ---------- weergave ---------- */

function gefilterd() {
  let l = S.acties;
  if (S.label === 'geen') l = l.filter((a) => !a.label_id);
  else if (S.label) l = l.filter((a) => a.label_id === S.label);
  if (S.zoek) {
    const z = S.zoek.toLowerCase();
    l = l.filter((a) => [a.tekst, a.notitie, a.persoon].filter(Boolean).join(' ').toLowerCase().includes(z));
  }
  return l;
}

const eerste = (a) => [a.wanneer, a.deadline].filter(Boolean).sort()[0] || null;
const isVandaag = (a, t) => a.status !== 'klaar' && eerste(a) !== null && eerste(a) <= t;
const opDatum = (x, y) => (eerste(x) || '9999').localeCompare(eerste(y) || '9999') || x.aangemaakt.localeCompare(y.aangemaakt);

function groepen() {
  const t = vandaag();
  const l = gefilterd();
  const open = l.filter((a) => a.status !== 'klaar');
  if (S.view === 'vandaag') {
    const klaar = l.filter((a) => a.status === 'klaar' && a.klaar_op && iso(new Date(a.klaar_op)) === t);
    return [
      { kop: null, items: open.filter((a) => isVandaag(a, t)).sort(opDatum) },
      { kop: 'Klaar vandaag', items: klaar },
    ];
  }
  if (S.view === 'inbox') return [{ kop: null, items: open.filter((a) => a.status === 'inbox') }];
  if (S.view === 'wacht') {
    // Per persoon, op naam; wat op niemand in het bijzonder wacht onderaan.
    const per = new Map();
    for (const a of open.filter((x) => x.status === 'wacht').sort(opDatum)) {
      const k = a.persoon || '';
      if (!per.has(k)) per.set(k, []);
      per.get(k).push(a);
    }
    return [...per].sort(([x], [y]) => (!x) - (!y) || x.localeCompare(y, 'nl'))
      .map(([k, items]) => ({ kop: k || 'Zonder persoon', items }));
  }
  if (S.view === 'radar') return [{ kop: null, items: open.filter((a) => a.status === 'radar').sort(opDatum) }];
  if (S.view === 'week') {
    const grens = plusDagen(7);
    const per = new Map();
    for (const a of open.filter((x) => eerste(x) && eerste(x) <= grens).sort(opDatum)) {
      const d = eerste(a) < t ? 'Te laat' : hoofd(dagNaam(eerste(a), true));
      if (!per.has(d)) per.set(d, []);
      per.get(d).push(a);
    }
    return [...per].map(([kop, items]) => ({ kop, items }));
  }
  if (S.view === 'alles') {
    const g = S.labels.map((lab) => ({ kop: lab.naam, kleur: lab.kleur, items: open.filter((a) => a.label_id === lab.id).sort(opDatum) }));
    const bekend = new Set(S.labels.map((x) => x.id));
    g.push({ kop: 'Zonder label', items: open.filter((a) => !bekend.has(a.label_id)).sort(opDatum) });
    return g;
  }
  return [{ kop: null, items: l.filter((a) => a.status === 'klaar').sort((x, y) => (y.klaar_op || '').localeCompare(x.klaar_op || '')).slice(0, 200) }];
}

const LEEG = {
  vandaag: 'Niets voor vandaag. Zet een actie op vandaag met de knop achter de actie.',
  inbox: 'De Inbox is leeg.',
  week: 'Niets gepland voor de komende zeven dagen.',
  wacht: 'Je wacht nergens op. Zet /wacht @naam achter een actie, of kies "Wacht op" bij het bewerken.',
  radar: 'Niets op de radar. Zet /radar achter iets wat je in de gaten wilt houden.',
  alles: 'Nog geen acties.',
  klaar: 'Nog niets afgerond.',
};

function rij(a) {
  const t = vandaag();
  const lab = S.labels.find((l) => l.id === a.label_id);
  const klaar = a.status === 'klaar';
  const meta = [];
  if (lab) meta.push(h('span', { class: 'lab' }, h('i', { style: `background:${lab.kleur}` }), lab.naam));
  if (a.status === 'inbox') meta.push(h('span', { class: 'merk' }, 'inbox'));
  if (a.status === 'wacht') {
    // In de weergave Wacht staat de persoon al in de kop.
    if (S.view !== 'wacht') meta.push(h('span', { class: 'merk' }, a.persoon ? `wacht op ${a.persoon}` : 'wacht'));
  } else if (a.persoon) meta.push(h('span', {}, '@' + a.persoon));
  if (a.status === 'radar' && S.view !== 'radar') meta.push(h('span', { class: 'merk' }, 'radar'));
  if (!klaar && a.wanneer) meta.push(h('span', { class: a.wanneer < t ? 'laat' : '' }, (a.status === 'wacht' ? 'navragen ' : '') + dagNaam(a.wanneer)));
  if (!klaar && a.deadline) meta.push(h('span', { class: a.deadline < t ? 'laat' : '' }, 'deadline ' + dagNaam(a.deadline)));
  if (klaar && a.klaar_op) meta.push(h('span', {}, 'klaar ' + dagNaam(iso(new Date(a.klaar_op)))));
  if (BRON[a.bron]) meta.push(h('span', {}, BRON[a.bron]));
  if (a.notitie) meta.push(h('span', {}, 'notitie'));
  const opVandaag = !klaar && a.wanneer && a.wanneer <= t;
  return h('li', { class: 'actie' + (klaar ? ' is-klaar' : '') },
    h('button', {
      class: 'vink', type: 'button', role: 'checkbox', 'aria-checked': String(klaar),
      'aria-label': (klaar ? 'Terugzetten: ' : 'Afronden: ') + a.tekst, onclick: () => zetKlaar(a, !klaar),
    }),
    h('button', { class: 'inhoud', type: 'button', onclick: () => openBewerk(a.id) },
      h('span', { class: 'tekst' }, a.tekst),
      meta.length ? h('span', { class: 'meta' }, meta) : null),
    klaar ? null : h('button', {
      class: 'pil klein-pil', type: 'button', 'aria-pressed': String(!!opVandaag),
      'aria-label': opVandaag ? 'Van vandaag afhalen' : 'Op vandaag zetten', onclick: () => zetVandaag(a),
    }, 'Vandaag'),
  );
}

function teken() {
  const t = vandaag();
  $('datum').textContent = hoofd(new Date().toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' }));

  const basis = gefilterd();
  const tel = {
    vandaag: basis.filter((a) => isVandaag(a, t)).length,
    inbox: basis.filter((a) => a.status === 'inbox').length,
  };
  $('tabs').replaceChildren(...VIEWS.map(([id, naam]) => h('button', {
    type: 'button', class: 'tab', 'aria-pressed': String(S.view === id),
    onclick: () => { S.view = id; S.nieuwVandaag = id === 'vandaag'; invoerBijwerken(); teken(); window.scrollTo(0, 0); },
  }, naam, tel[id] ? h('b', {}, String(tel[id])) : null)));

  const chip = (id, naam, kleur) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(S.label === id),
    onclick: () => { S.label = S.label === id ? null : id; $('nieuw-label').value = S.label && S.label !== 'geen' ? S.label : ''; teken(); },
  }, kleur ? h('i', { style: `background:${kleur}` }) : null, naam);
  $('chips').replaceChildren(
    h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!S.label), onclick: () => { S.label = null; $('nieuw-label').value = ''; teken(); } }, 'Alle'),
    ...S.labels.map((l) => chip(l.id, l.naam, l.kleur)),
    chip('geen', 'Zonder label'),
  );

  const g = groepen().filter((x) => x.items.length);
  const lijst = $('lijst');
  if (!g.length) {
    lijst.replaceChildren(h('p', { class: 'leeg' }, S.zoek ? 'Niets gevonden.' : LEEG[S.view]));
  } else {
    lijst.replaceChildren(...g.flatMap((x) => [
      x.kop ? h('h2', { class: 'groep' }, x.kleur ? h('i', { style: `background:${x.kleur}` }) : null, x.kop, h('span', {}, String(x.items.length))) : null,
      h('ul', {}, x.items.map(rij)),
    ]).filter(Boolean));
  }

  const keuze = (sel, waarde) => {
    sel.replaceChildren(h('option', { value: '' }, 'Geen label'), ...S.labels.map((l) => h('option', { value: l.id }, l.naam)));
    sel.value = S.labels.some((l) => l.id === waarde) ? waarde : '';
  };
  keuze($('nieuw-label'), $('nieuw-label').value || (S.label !== 'geen' && S.label) || '');
  $('nieuw-vandaag').setAttribute('aria-pressed', String(S.nieuwVandaag));
}

function invoerBijwerken() {
  const ta = $('nieuw-tekst');
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 180) + 'px';
  ta.style.overflowY = ta.scrollHeight > 180 ? 'auto' : 'hidden';
  const regels = regelsUitInvoer();
  const n = regels.length;
  $('nieuw-een').hidden = n < 2;
  $('nieuw-knop').textContent = n > 1 ? `${n} acties` : 'Toevoegen';
  $('nieuw-vandaag').setAttribute('aria-pressed', String(S.nieuwVandaag));
  tekenUitleg(regels);
}

// Onder het invoerveld: wat de snelle invoer herkent, zodat je het ziet vóór je toevoegt.
function tekenUitleg(regels) {
  const uitleg = $('nieuw-uitleg');
  if (!regels.length) {
    if (document.activeElement === $('nieuw-tekst')) uitleg.replaceChildren(h('span', {}, HINT));
    else uitleg.replaceChildren();
    return;
  }
  if (regels.length > 1) { uitleg.replaceChildren(); return; }
  const g = leesRegel(regels[0], S.labels);
  const delen = [];
  if (g.label) delen.push(h('span', { class: 'lab' }, h('i', { style: `background:${g.label.kleur}` }), g.label.naam));
  if (g.status === 'wacht') delen.push(h('span', { class: 'merk' }, g.persoon ? `wacht op ${g.persoon}` : 'wacht'));
  else if (g.persoon) delen.push(h('span', {}, '@' + g.persoon));
  if (g.status === 'radar') delen.push(h('span', { class: 'merk' }, 'radar'));
  if (g.wanneer) delen.push(h('span', {}, (g.status === 'wacht' ? 'navragen ' : '') + dagNaam(g.wanneer)));
  if (g.deadline) delen.push(h('span', {}, 'deadline ' + dagNaam(g.deadline)));
  for (const w of g.onbekend) delen.push(h('span', { class: 'laat' }, `${w}: onbekend label`));
  uitleg.replaceChildren(...delen);
}

/* ---------- bewerken ---------- */

function openBewerk(id) {
  const a = S.acties.find((x) => x.id === id);
  if (!a) return;
  S.bewerkId = id;
  $('b-tekst').value = a.tekst;
  const sel = $('b-label');
  sel.replaceChildren(h('option', { value: '' }, 'Geen label'), ...S.labels.map((l) => h('option', { value: l.id }, l.naam)));
  sel.value = a.label_id || '';
  $('b-wanneer').value = a.wanneer || '';
  $('b-deadline').value = a.deadline || '';
  $('b-notitie').value = a.notitie || '';
  $('b-persoon').value = a.persoon || '';
  const namen = [...new Set(S.acties.map((x) => x.persoon).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'nl'));
  $('personen').replaceChildren(...namen.map((naam) => h('option', { value: naam })));
  $('b-soort-veld').hidden = a.status === 'klaar';
  zetSoort(LATER.has(a.status) ? a.status : 'actie');
  const bron = BRON[a.bron] ? `Bron: ${BRON[a.bron]}${a.bron_ref ? ' (' + a.bron_ref + ')' : ''}. ` : '';
  $('b-bron').textContent = `${bron}Aangemaakt ${dagNaam(iso(new Date(a.aangemaakt)))}.`;
  $('bewerk').showModal();
}

function zetSoort(soort) {
  S.bewerkSoort = soort;
  document.querySelectorAll('#b-soort button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.soort === soort)));
  $('b-wanneer-label').textContent = soort === 'wacht' ? 'Wanneer navragen' : 'Wanneer doe ik het';
}

function bewerkOpslaan() {
  const a = S.acties.find((x) => x.id === S.bewerkId);
  const tekst = $('b-tekst').value.trim();
  if (!a || !tekst) return;
  const stuk = {
    tekst,
    label_id: $('b-label').value || null,
    wanneer: $('b-wanneer').value || null,
    deadline: $('b-deadline').value || null,
    notitie: $('b-notitie').value.trim() || null,
  };
  const persoon = $('b-persoon').value.trim() || null;
  if (persoon !== (a.persoon || null)) stuk.persoon = persoon;
  if (a.status !== 'klaar') {
    if (LATER.has(S.bewerkSoort)) stuk.status = S.bewerkSoort;
    else if (LATER.has(a.status)) stuk.status = 'open';
    else if (a.status === 'inbox' && (stuk.label_id || stuk.wanneer || stuk.deadline)) stuk.status = 'open';
  }
  $('bewerk').close();
  wijzigActie(a.id, stuk);
}

function bewerkVerwijderen() {
  const id = S.bewerkId;
  if (!confirm('Deze actie verwijderen?')) return;
  $('bewerk').close();
  S.acties = S.acties.filter((a) => a.id !== id);
  bewaar(() => opslag.verwijder(id));
}

/* ---------- labels ---------- */

function tekenLabels() {
  $('labels-lijst').replaceChildren(...S.labels.map((l) => h('div', { class: 'label-rij' },
    h('input', {
      type: 'color', value: l.kleur, 'aria-label': 'Kleur van ' + l.naam,
      onchange: (e) => { l.kleur = e.target.value; bewaar(() => opslag.labelWijzig(l.id, { kleur: l.kleur })); },
    }),
    h('input', {
      type: 'text', value: l.naam, 'aria-label': 'Naam van het label',
      onchange: (e) => {
        const naam = e.target.value.trim();
        if (!naam) { e.target.value = l.naam; return; }
        l.naam = naam;
        bewaar(() => opslag.labelWijzig(l.id, { naam }));
      },
    }),
    h('button', {
      type: 'button', class: 'tekstknop gevaar', onclick: () => {
        const n = S.acties.filter((a) => a.label_id === l.id && a.status !== 'klaar').length;
        if (!confirm(`Label "${l.naam}" verwijderen?${n ? ` ${n} open acties komen zonder label te staan.` : ''}`)) return;
        S.labels = S.labels.filter((x) => x.id !== l.id);
        S.acties.forEach((a) => { if (a.label_id === l.id) a.label_id = null; });
        if (S.label === l.id) S.label = null;
        tekenLabels();
        bewaar(() => opslag.labelWeg(l.id));
      },
    }, 'Verwijderen'),
  )));
}

function labelErbij() {
  const l = { id: nieuwId(), naam: 'Nieuw label', kleur: '#0891b2', volgorde: S.labels.length };
  S.labels.push(l);
  tekenLabels();
  bewaar(() => opslag.labelErbij(l));
  const velden = $('labels-lijst').querySelectorAll('input[type=text]');
  const veld = velden[velden.length - 1];
  veld.focus();
  veld.select();
}

/* ---------- start ---------- */

function koppel() {
  $('nieuw').addEventListener('submit', (e) => { e.preventDefault(); voegToe(false); });
  $('nieuw-een').addEventListener('click', () => voegToe(true));
  $('nieuw-tekst').addEventListener('input', invoerBijwerken);
  $('nieuw-tekst').addEventListener('focus', invoerBijwerken);
  $('nieuw-tekst').addEventListener('blur', invoerBijwerken);
  $('nieuw-tekst').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const muis = matchMedia('(pointer: fine)').matches;
    if (e.ctrlKey || e.metaKey || (muis && !e.shiftKey && !e.target.value.includes('\n'))) { e.preventDefault(); voegToe(false); }
  });
  $('nieuw-vandaag').addEventListener('click', () => { S.nieuwVandaag = !S.nieuwVandaag; invoerBijwerken(); });

  $('knop-zoek').addEventListener('click', () => {
    const z = $('zoek');
    z.hidden = !z.hidden;
    $('knop-zoek').setAttribute('aria-expanded', String(!z.hidden));
    if (z.hidden) { z.value = ''; S.zoek = ''; teken(); } else z.focus();
  });
  $('zoek').addEventListener('input', (e) => { S.zoek = e.target.value.trim(); teken(); });

  $('bewerk-form').addEventListener('submit', (e) => { e.preventDefault(); bewerkOpslaan(); });
  $('b-annuleer').addEventListener('click', () => $('bewerk').close());
  $('b-weg').addEventListener('click', bewerkVerwijderen);
  document.querySelectorAll('#b-soort button').forEach((b) => b.addEventListener('click', () => zetSoort(b.dataset.soort)));
  document.querySelectorAll('#bewerk .snel button[data-dag]').forEach((b) => b.addEventListener('click', () => {
    const d = b.dataset.dag;
    $('b-wanneer').value = d === '' ? '' : d === 'ma' ? volgendeMaandag() : plusDagen(Number(d));
  }));

  $('knop-labels').addEventListener('click', () => { tekenLabels(); $('labels').showModal(); });
  $('label-erbij').addEventListener('click', labelErbij);
  $('labels-dicht').addEventListener('click', () => $('labels').close());
  $('labels').addEventListener('close', teken);
  for (const d of [$('bewerk'), $('labels')]) d.addEventListener('click', (e) => { if (e.target === d) d.close(); });

  // Bijwerken als de app weer in beeld komt, zodat wijzigingen van een ander apparaat zichtbaar worden.
  const stil = () => !$('bewerk').open && !$('labels').open && document.activeElement !== $('nieuw-tekst');
  document.addEventListener('visibilitychange', () => { if (!document.hidden && stil()) verversen(); });
  setInterval(() => { if (!document.hidden && stil()) verversen(); }, 60000);
}

async function startApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  $('proef').hidden = !opslag.proef;
  await verversen();
  if (!S.labels.length) {
    S.labels = STANDAARD_LABELS.map((l, i) => ({ ...l, id: nieuwId(), volgorde: i }));
    await bewaar(async () => { for (const l of S.labels) await opslag.labelErbij(l); });
  }
  invoerBijwerken();
}

function toonLogin() {
  $('app').hidden = true;
  $('login').hidden = false;
  let adres = '';
  const fout = (t) => { $('login-fout').textContent = t; };
  $('login-mail').onsubmit = async (e) => {
    e.preventDefault();
    fout('');
    adres = $('login-adres').value.trim();
    const { error } = await sb.auth.signInWithOtp({ email: adres, options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) { fout('Versturen lukt niet: ' + error.message); return; }
    $('login-mail').hidden = true;
    $('login-code').hidden = false;
    $('login-uitleg').textContent = `Er is een mail gestuurd naar ${adres}. Vul de code in, of open de link in de mail.`;
    $('login-token').focus();
  };
  $('login-code').onsubmit = async (e) => {
    e.preventDefault();
    fout('');
    const { error } = await sb.auth.verifyOtp({ email: adres, token: $('login-token').value.trim(), type: 'email' });
    if (error) fout('De code klopt niet of is verlopen.');
  };
  $('login-terug').onclick = () => { $('login-code').hidden = true; $('login-mail').hidden = false; fout(''); };
}

async function start() {
  koppel();
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    opslag = proefOpslag();
    return startApp();
  }
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  sb = createClient(SUPABASE_URL, SUPABASE_KEY);
  opslag = supabaseOpslag(sb);
  $('uitloggen').hidden = false;
  $('uitloggen').addEventListener('click', async () => { $('labels').close(); await sb.auth.signOut(); });
  let binnen = false;
  sb.auth.onAuthStateChange((gebeurtenis, sessie) => {
    // Niet direct in deze callback de database aanroepen: dat kan de Supabase-client blokkeren.
    if (sessie && !binnen) { binnen = true; setTimeout(startApp, 0); }
    if (!sessie && (gebeurtenis === 'SIGNED_OUT' || gebeurtenis === 'INITIAL_SESSION')) { binnen = false; toonLogin(); }
  });
}

start().catch((e) => { console.error(e); meld('De app kon niet starten.'); });
