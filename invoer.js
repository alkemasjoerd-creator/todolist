// Snelle invoer: één regel lezen met vaste tekens. Alleen vaste regels, geen taalmodel.
//
//   #label     label, op het begin van de naam (#bes, #den) of de beginletters (#dh)
//   @naam      persoon (@jan, @jan_de_vries)
//   /wacht     wacht op een ander (ook /w); de datum is dan de dag om na te vragen
//   /radar     in de gaten houden (ook /r)
//   !datum     deadline (!vr, !12-12)
//   datum      als laatste woord: de dag waarop je het doet (vr, morgen, 12-12, +3, +2w)
//
// Een teken dat niet herkend wordt, blijft gewoon in de tekst staan.

const nul = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${nul(d.getMonth() + 1)}-${nul(d.getDate())}`;
const dagErbij = (nu, n) => iso(new Date(nu.getFullYear(), nu.getMonth(), nu.getDate() + n));

const DAGEN = new Map([
  ['zo', 0], ['zondag', 0], ['ma', 1], ['maandag', 1], ['di', 2], ['dinsdag', 2], ['wo', 3], ['woensdag', 3],
  ['do', 4], ['donderdag', 4], ['vr', 5], ['vrijdag', 5], ['za', 6], ['zaterdag', 6],
]);
const TUSSENVOEGSELS = new Set(['van', 'de', 'der', 'den', 'het', "'t", 'ten', 'ter', 'te', 'in', 'op', 'la', 'le', 'du', 'da']);

// Een weekdag is altijd de eerstvolgende, nooit vandaag: daarvoor is er "vandaag".
export function leesDatum(woord, nu = new Date()) {
  const s = woord.toLowerCase();
  if (s === 'vandaag') return dagErbij(nu, 0);
  if (s === 'morgen') return dagErbij(nu, 1);
  if (s === 'overmorgen') return dagErbij(nu, 2);
  if (DAGEN.has(s)) return dagErbij(nu, ((DAGEN.get(s) - nu.getDay() + 7) % 7) || 7);
  let m = s.match(/^\+(\d{1,3})(w?)$/);
  if (m) return dagErbij(nu, Number(m[1]) * (m[2] ? 7 : 1));
  m = s.match(/^(\d{1,2})[-/](\d{1,2})(?:[-/](\d{4}|\d{2}))?$/);
  if (!m) return null;
  const dag = Number(m[1]);
  const maand = Number(m[2]) - 1;
  const geldig = (jaar) => {
    const d = new Date(jaar, maand, dag);
    return d.getMonth() === maand && d.getDate() === dag ? iso(d) : null;
  };
  if (m[3]) return geldig(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]));
  // Zonder jaar: de eerstvolgende keer dat die datum komt.
  const ditJaar = geldig(nu.getFullYear());
  if (ditJaar && ditJaar >= iso(nu)) return ditJaar;
  return geldig(nu.getFullYear() + 1);
}

function leesStatus(woord) {
  const s = woord.toLowerCase();
  for (const status of ['wacht', 'radar']) if (status.startsWith(s) || s.startsWith(status)) return status;
  return null;
}

const plat = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const beginletters = (naam) => naam.trim().split(/\s+/).map((w) => plat(w).charAt(0)).join('');

// Eén label, of niets als het niet eenduidig is.
export function zoekLabel(woord, labels) {
  const z = plat(woord);
  if (!z) return null;
  for (const past of [
    (l) => plat(l.naam) === z,
    (l) => plat(l.naam).startsWith(z),
    (l) => /\s/.test(l.naam.trim()) && beginletters(l.naam) === z,
  ]) {
    const gevonden = labels.filter(past);
    if (gevonden.length) return gevonden.length === 1 ? gevonden[0] : null;
  }
  return null;
}

// @jan_de_vries wordt "Jan de Vries", @jan-willem wordt "Jan-Willem".
export function persoonNaam(woord) {
  return woord.replace(/_/g, ' ').trim().split(/\s+/)
    .map((w, i) => (i > 0 && TUSSENVOEGSELS.has(w.toLowerCase())
      ? w.toLowerCase()
      : w.replace(/(^|-)(\p{L})/gu, (_, voor, letter) => voor + letter.toUpperCase())))
    .join(' ');
}

const PERSOON = /^\p{L}[\p{L}\p{N}_'-]*$/u;
const LEESTEKENS = /[.,;:?)]+$/;

export function leesRegel(regel, labels = [], nu = new Date()) {
  const ruw = regel.trim().replace(/\s+/g, ' ');
  const uit = { tekst: ruw, label: null, persoon: null, status: null, wanneer: null, deadline: null, onbekend: [] };
  const rest = [];
  for (const woord of ruw.split(' ')) {
    const kern = woord.replace(LEESTEKENS, '');
    const teken = kern.charAt(0);
    const naam = kern.slice(1);
    if (naam) {
      if (teken === '#') {
        const label = zoekLabel(naam, labels);
        if (label) { uit.label = label; continue; }
        if (/^\p{L}/u.test(naam)) uit.onbekend.push(kern);
      } else if (teken === '@' && PERSOON.test(naam)) {
        uit.persoon = persoonNaam(naam);
        continue;
      } else if (teken === '!') {
        const datum = leesDatum(naam, nu);
        if (datum) { uit.deadline = datum; continue; }
      } else if (teken === '/') {
        const status = leesStatus(naam);
        if (status) { uit.status = status; continue; }
      }
    }
    rest.push(woord);
  }
  // Een datum zonder teken telt alleen als laatste woord, zodat "zo snel mogelijk" gewoon tekst blijft.
  if (rest.length > 1) {
    const datum = leesDatum(rest[rest.length - 1].replace(LEESTEKENS, ''), nu);
    if (datum) { uit.wanneer = datum; rest.pop(); }
  }
  // Blijft er geen tekst over, dan is de regel zelf de actie.
  if (!rest.length) return { ...uit, tekst: ruw, label: null, persoon: null, status: null, deadline: null, onbekend: [] };
  return { ...uit, tekst: rest.join(' ') };
}
