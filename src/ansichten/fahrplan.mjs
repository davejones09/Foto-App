// Fahrplan: gelber Abfahrtsplan mit Zeit, Halt und Anschluss. Halte lassen sich benennen.
// Dazu das Finale der Blindfahrt.
import { Z, registriere, zeige, neuLaden } from '../zustand.mjs';
import { T, f } from '../texte.mjs';
import { $, el, frage, melde, meldungWeg, uhrzeit, datumKurz, tagSchluessel } from '../ui.mjs';
import { kennzahlen, TEMPI } from '../kennzahlen.mjs';
import { fahrtAbspielen } from '../ausgabe.mjs';
import * as db from '../speicher.mjs';
import { protokolliere } from '../diagnose.mjs';
import { ausbessern, unrettbar, nachNaehen } from '../naehwerk.mjs';
import { ersetzeHalt } from '../einfuhr.mjs';
import { ladeWarten, ladeEnde } from '../laden.mjs';

const v = $('#v-fahrplan');
const tabelle = $('.fp-tabelle', v);
const zahlen = $('.fp-kennzahlen', v);
const dateiEl = $('#datei-ersetzen');
const bilder = [];
let ersetzenFuer = null;
const WOCHENTAG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

const haltName = (h) => h.name || f(T.unbenannt, { n: h.index + 1 });

async function benennen(h) {
  const r = await frage(haltName(h), [
    { text: T.abbrechen, wert: false },
    { text: T.uebernehmen, wert: true, haupt: true },
  ], { eingabe: h.name || '' });
  if (!r.wert) return;
  try {
    await db.aendereHalt(h.id, { name: r.text.slice(0, 60) });
    await aufbauen();
  } catch (err) {
    protokolliere('benennen', err);
    melde(T.allgemein);
  }
}

async function aufbauen() {
  await neuLaden();
  const halte = Z.halte;
  const k = kennzahlen(halte);
  zahlen.textContent = f(T.kennzahlen, { n: k.n, x: k.schnitt ?? '–' });
  for (const u of bilder.splice(0)) URL.revokeObjectURL(u);
  const zeilen = [el('div', { klasse: 'fp-zeile kopfz', role: 'row' }, ...T.spalten.map((s, i) => el('span', { text: s, role: 'columnheader', style: i === 2 ? 'text-align:right' : '' })), el('span', { role: 'columnheader' }))];
  let tag = null;
  for (const h of halte) {
    const t = tagSchluessel(h.zeit);
    if (t !== tag) {
      tag = t;
      zeilen.push(el('div', { klasse: 'fp-tagz', text: `${WOCHENTAG[new Date(h.zeit).getDay()]}, ${datumKurz(h.zeit)}`.toUpperCase() }));
    }
    const kaputt = !!h.beschaedigt || unrettbar(h);
    const bild = el('img', { klasse: 'fp-bild', alt: '' });
    if (h.vorschau) db.blob(h, 'vorschau').then((b) => { if (b) { const u = URL.createObjectURL(b); bilder.push(u); bild.src = u; } }).catch(() => {});
    zeilen.push(el('div', { klasse: 'fp-zeile' + (kaputt ? ' kaputt' : ''), role: 'row', 'data-index': String(h.index) },
      el('span', { klasse: 'fp-zeit', text: uhrzeit(h.zeit), role: 'cell' }),
      el('button', { klasse: 'fp-name', role: 'cell', onclick: () => benennen(h) }, bild, el('span', { text: kaputt ? `${haltName(h)} · ${T.beschaedigt}` : haltName(h) })),
      kaputt
        ? el('button', { klasse: 'fp-loeschen', text: T.loeschen, role: 'cell', onclick: () => beschaedigtLoeschen(h) })
        : el('span', { klasse: 'fp-wert', text: h.wert == null ? '–' : String(h.wert), role: 'cell' }),
      el('button', { klasse: 'fp-aendern', text: T.fotoAendern, role: 'cell', 'aria-label': f(T.fotoAendernZu, { name: haltName(h) }), onclick: () => aendern(h) })));
  }
  tabelle.replaceChildren(...zeilen);
}

// --- Foto ändern: ersetzen, verschieben, entfernen. Danach werden nur die betroffenen Übergänge neu gerechnet. ---
async function aendern(h) {
  const n = Z.halte.length;
  const r = await frage(f(T.fotoAendernFrage, { name: haltName(h) }), [
    { text: T.abbrechen, wert: null },
    ...(n > 1 ? [{ text: T.fotoEntfernen, wert: 'entfernen' }] : []),
    ...(h.index < n - 1 ? [{ text: T.fotoNachHinten, wert: 'hinten' }] : []),
    ...(h.index > 0 ? [{ text: T.fotoNachVorn, wert: 'vorn' }] : []),
    { text: T.fotoErsetzen, wert: 'ersetzen', haupt: true, sofort: () => { ersetzenFuer = h; dateiEl.value = ''; dateiEl.click(); } },
  ]);
  if (!r.wert || r.wert === 'ersetzen') return;
  if (r.wert === 'entfernen') return entfernen(h);
  const nachbar = Z.halte[h.index + (r.wert === 'vorn' ? -1 : 1)];
  if (!nachbar) return;
  await arbeiten(async (fort) => {
    await db.tauscheHalte(h.id, nachbar.id);
    const lo = Math.min(h.index, nachbar.index);
    return nachNaehen(Z.strecke.id, [lo, lo + 1, lo + 2], { fortschritt: fort });
  });
}

async function entfernen(h) {
  const r = await frage(f(T.fotoEntfernenFrage, { name: haltName(h) }), [
    { text: T.behalten, wert: false },
    { text: T.fotoEntfernen, wert: true, haupt: true },
  ]);
  if (!r.wert) return;
  await arbeiten(async (fort) => {
    await db.loescheHalt(h.id);
    return nachNaehen(Z.strecke.id, [h.index], { fortschritt: fort });
  });
}

dateiEl.addEventListener('change', async () => {
  const datei = dateiEl.files?.[0];
  const h = ersetzenFuer;
  ersetzenFuer = null;
  if (!datei || !h) return;
  await arbeiten((fort) => ersetzeHalt(h, datei, { fortschritt: fort }), T.importFehler);
});

// Gemeinsamer Ablauf: Ladeanzeige, Fortschritt, Fehler melden, Liste neu aufbauen.
async function arbeiten(fn, fehlerText = T.allgemein) {
  ladeWarten();
  v.dataset.arbeitet = '1';
  melde(f(T.wirdGebaut, { p: 0 }), [], 0);
  try {
    const e = await fn((p) => melde(f(T.wirdGebaut, { p: Math.round(p * 100) }), [], 0));
    if (e?.gescheitert) melde(f(T.neuNaehenTeils, { n: e.gescheitert }));
    else meldungWeg();
  } catch (err) {
    protokolliere('foto-aendern', err);
    melde(err instanceof db.SpeicherVoll ? T.speicherVoll : fehlerText);
  } finally {
    ladeEnde();
    delete v.dataset.arbeitet;
  }
  await aufbauen();
}

// Beschädigten Halt löschen: Die späteren rücken auf, der Nachfolger wird an den neuen Vorgänger genäht.
async function beschaedigtLoeschen(h) {
  const r = await frage(f(T.beschaedigtLoeschen, { n: h.index + 1 }), [
    { text: T.behalten, wert: false },
    { text: T.loeschen, wert: true, haupt: true },
  ]);
  if (!r.wert) return;
  try {
    await db.loescheHalt(h.id);
    melde(f(T.wirdGebaut, { p: 0 }), [], 0);
    await ausbessern(Z.strecke.id);
    meldungWeg();
  } catch (err) {
    protokolliere('loeschen', err);
    melde(T.allgemein);
  }
  await aufbauen();
}

$('#fp-zurueck').addEventListener('click', () => zeige('strecke'));
registriere('fahrplan', { betreten: aufbauen });

// --- Finale der Blindfahrt: die Fahrt läuft einmal im Vollbild ---
const finaleCanvas = $('#v-finale .finale');
let stopp = null;
const beenden = () => { stopp?.(); stopp = null; zeige('strecke'); };
finaleCanvas.addEventListener('click', beenden);
registriere('finale', {
  async betreten() {
    await neuLaden();
    const halte = Z.halte.filter((h) => h.bild);
    if (!halte.length) { zeige('strecke'); return; }
    stopp = fahrtAbspielen(finaleCanvas, Z.strecke, halte, TEMPI[1], { fertig: () => setTimeout(beenden, 1200) });
  },
  verlassen() { stopp?.(); stopp = null; },
});
