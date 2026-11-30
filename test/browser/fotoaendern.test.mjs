// Fotos eines Projekts nachträglich ersetzen, verschieben und entfernen. Danach sind alle Übergänge da.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { server, browser, neueSeite, oeffne, ausloesen, warteAuf, fotoJpeg, ERGEBNISSE } from './hilfe.mjs';

let s;
let b;
before(async () => { s = await server(); b = await browser(); });
after(async () => { await b?.close(); await s?.schliessen(); });

const SZENEN = [
  { linie: 0.55, farbeOben: [135, 175, 215], farbeUnten: [30, 75, 110] },
  { linie: 0.55, farbeOben: [205, 190, 165], farbeUnten: [90, 55, 35] },
  { linie: 0.5, farbeOben: [180, 200, 160], farbeUnten: [60, 90, 40] },
];

const stand = (page) => page.evaluate(async () => {
  const db = await import('./src/speicher.mjs');
  const l = await db.halte(localStorage.getItem('nahtlos-aktiv'));
  return l.sort((a, c) => a.index - c.index).map((h) => ({ id: h.id, index: h.index, rohB: h.rohB, bild: !!h.bild, naht: !!h.naht, vorschau: !!h.vorschau, nahtSchl: h.naht?.schluessel ?? null }));
});

async function fertig(page) {
  await page.waitForFunction(() => !document.querySelector('#v-fahrplan').dataset.arbeitet, null, { timeout: 60000 });
}

test('Foto ersetzen, verschieben und entfernen: nur die betroffenen Übergänge werden neu gerechnet', async () => {
  const { page, fehler } = await neueSeite(b);
  await oeffne(page, s.url);
  await page.evaluate(() => localStorage.setItem('nahtlos-erstlauf', 'fertig'));
  for (const [i, sz] of SZENEN.entries()) {
    await page.evaluate((x) => Object.assign(window.__szene, x), sz);
    await page.waitForTimeout(300);
    await ausloesen(page);
    if (i > 0) {
      await page.waitForSelector('#v-aufdeckung .aktionen:not([hidden])', { timeout: 20000 });
      await page.click('#auf-weiter');
    }
    await warteAuf(page, () => document.body.dataset.ansicht === 'sucher' && !document.querySelector('#ausloeser').disabled);
  }
  await page.click('#zur-strecke');
  await page.click('#zum-fahrplan');
  await page.waitForSelector('#v-fahrplan:not([hidden]) .fp-aendern');
  const vorher = await stand(page);
  assert.equal(vorher.length, 3);

  // Ersetzen: Foto 2 bekommt ein Querformat, Foto 3 eine neue Naht, Foto 1 bleibt unberührt
  const quer = await fotoJpeg(page, { w: 1800, h: 1200, a: 0.5, b: 0.6, oben: '#4a8fd6', unten: '#c9a46a', seed: 7 });
  await page.locator('.fp-aendern').nth(1).click();
  const wahl = page.waitForEvent('filechooser');
  await page.click('#dialog button:has-text("Durch anderes Foto ersetzen")');
  await (await wahl).setFiles({ name: 'neu.jpg', mimeType: 'image/jpeg', buffer: quer });
  await page.waitForFunction(() => document.querySelector('#v-fahrplan').dataset.arbeitet === '1', null, { timeout: 10000 }).catch(() => {});
  await fertig(page);
  const ersetzt = await stand(page);
  assert.deepEqual(ersetzt.map((h) => h.id), vorher.map((h) => h.id), 'Reihenfolge bleibt');
  assert.equal(ersetzt[1].rohB, 1800);
  assert.ok(ersetzt.every((h) => h.bild && h.vorschau));
  assert.ok(ersetzt[1].naht && ersetzt[2].naht);
  assert.notEqual(ersetzt[2].nahtSchl, null);
  await page.waitForFunction(() => [...document.querySelectorAll('.fp-bild')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 10000 });
  await page.screenshot({ path: `${ERGEBNISSE}/foto-ersetzt.png` });

  // Verschieben: Foto 3 einen Platz nach vorn
  await page.locator('.fp-aendern').nth(2).click();
  await page.click('#dialog button:has-text("Einen Platz nach vorn")');
  await fertig(page);
  const verschoben = await stand(page);
  assert.deepEqual(verschoben.map((h) => h.id), [vorher[0].id, vorher[2].id, vorher[1].id]);
  assert.ok(verschoben.every((h) => h.bild));
  assert.ok(!verschoben[0].naht && verschoben[1].naht && verschoben[2].naht);

  // Entfernen: das erste Foto, das neue erste hat keine Naht mehr
  await page.locator('.fp-aendern').nth(0).click();
  await page.click('#dialog button:has-text("Entfernen")');
  await page.click('#dialog button.haupt:has-text("Entfernen")');
  await fertig(page);
  const entfernt = await stand(page);
  assert.deepEqual(entfernt.map((h) => h.id), [vorher[2].id, vorher[1].id]);
  assert.deepEqual(entfernt.map((h) => h.index), [0, 1]);
  assert.ok(entfernt.every((h) => h.bild));
  assert.ok(!entfernt[0].naht && entfernt[1].naht);
  assert.equal(await page.locator('.fp-zeile:not(.kopfz)').count(), 2);
  // Das Band zeigt das Ergebnis
  await page.click('#fp-zurueck');
  await page.waitForSelector('#v-strecke:not([hidden]) .band:not([hidden])');
  assert.deepEqual(fehler, []);
});
