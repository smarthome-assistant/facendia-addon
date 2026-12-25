/*
 * Facendia – Weboberfläche des Home-Assistant-Add-ons (über Ingress im HA-Seitenmenü, auch über Nabu Casa).
 *
 * Regeln:
 *  - Nur relative URLs (die Seite liegt unter einem unbekannten Ingress-Präfix).
 *  - Ausgaben nur per DOM/textContent, nie innerHTML mit Daten.
 *  - Kein eval, kein Inline-Script (CSP), keine fremden Dateien.
 *  - Gesundheit: nur anzeigen, was der Nutzer eingetragen hat. Keine Bewertung, keine eigenen Zielwerte,
 *    keine Diagnose. Fehlende Nährwerte erscheinen als „–“, nie als 0.
 *  - Feldnamen wie in android/app/src/main/java/de/facendia/app/data/Entities.kt.
 *  - Aussehen wie die App (Einkaufszettel-Stil): Papier und Risskanten wie ui/theme/Zettel.kt, Handschrift nur für
 *    Artikel, Gerichte, Aufgaben und Werte, Symbole aus symbole.json (tools/symbole/tinte.py web).
 */
'use strict';

(function () {

  // ---------------------------------------------------------------------------------------------
  // Grundlagen: Formatierung, DOM, Symbole
  // ---------------------------------------------------------------------------------------------

  const HAUSHALT = ['shopping_lists', 'list_items', 'todos', 'recipes', 'recipe_ingredients', 'meal_plan', 'foods', 'price_entries'];
  const GESUNDHEIT = ['diary_entries', 'body_measurements', 'lab_values', 'targets'];
  const NEU_LADEN_MS = 20000;

  const zahlFormate = new Map();
  function zahl(wert, stellen = 1) {
    if (wert == null || !Number.isFinite(wert)) return '–';
    let f = zahlFormate.get(stellen);
    if (!f) {
      f = new Intl.NumberFormat('de-DE', { maximumFractionDigits: stellen, minimumFractionDigits: 0 });
      zahlFormate.set(stellen, f);
    }
    return f.format(wert);
  }
  const EURO = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
  const euro = (cent) => EURO.format(cent / 100);

  const DF_DATUM = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const DF_TAG_MONAT = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'numeric' });
  const DF_WOCHENTAG = new Intl.DateTimeFormat('de-DE', { weekday: 'long' });
  const DF_WOCHENTAG_KURZ = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
  const DF_ZEIT = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });

  const zwei = (n) => String(n).padStart(2, '0');
  /** Datum → "YYYY-MM-DD" in der Zeitzone des Browsers. */
  const isoTag = (d) => `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
  function ausIso(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }
  function datumText(iso) {
    const d = ausIso(iso);
    return d ? DF_DATUM.format(d) : String(iso || '');
  }
  const msDatum = (ms) => DF_DATUM.format(new Date(ms));
  const msDatumZeit = (ms) => `${DF_DATUM.format(new Date(ms))}, ${DF_ZEIT.format(new Date(ms))}`;
  const tagesbeginn = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const heuteIso = () => isoTag(new Date());

  /** Deutsche Zahleneingabe ("1,5", "1.234,5", "82.4") → Zahl, sonst null. */
  function leseZahl(text) {
    let t = String(text == null ? '' : text).trim().replace(/\s/g, '').replace(/€/g, '');
    if (!t) return null;
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }

  function anhaengen(el, kinder) {
    for (const k of kinder.flat(Infinity)) {
      if (k == null || k === false) continue;
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
  }

  /** Element bauen. Texte landen immer als Textknoten (kein innerHTML). */
  function h(tag, eig, ...kinder) {
    const el = document.createElement(tag);
    let wert;
    if (eig) {
      for (const [k, v] of Object.entries(eig)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'value') wert = v;
        else if (k === 'checked' || k === 'disabled' || k === 'required' || k === 'selected') el[k] = true;
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    anhaengen(el, kinder);
    if (wert !== undefined) el.value = wert;
    return el;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  function s(tag, eig, ...kinder) {
    const el = document.createElementNS(SVG_NS, tag);
    if (eig) for (const [k, v] of Object.entries(eig)) if (v != null) el.setAttribute(k, String(v));
    for (const k of kinder.flat(Infinity)) {
      if (k == null || k === false) continue;
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
    return el;
  }

  // Material-Symbole (Apache 2.0, Google), als Pfade eingebettet.
  const PFADE = {
    einkauf: 'M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zM1 2v2h2l3.6 7.59-1.35 2.45c-.16.28-.25.61-.25.96 0 1.1.9 2 2 2h12v-2H7.42c-.14 0-.25-.11-.25-.25l.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49A1.003 1.003 0 0020 4H5.21l-.94-2H1zm16 16c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2z',
    todo: 'M22 7h-9v2h9V7zm0 8h-9v2h9v-2zM5.54 11L2 7.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41L5.54 11zm0 8L2 15.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41L5.54 19z',
    rezepte: 'M21 5c-1.11-.35-2.33-.5-3.5-.5-1.95 0-4.05.4-5.5 1.5-1.45-1.1-3.55-1.5-5.5-1.5S2.45 4.9 1 6v14.65c0 .25.25.5.5.5.1 0 .15-.05.25-.05C3.1 20.45 5.05 20 6.5 20c1.95 0 4.05.4 5.5 1.5 1.35-.85 3.8-1.5 5.5-1.5 1.65 0 3.35.3 4.75 1.05.1.05.15.05.25.05.25 0 .5-.25.5-.5V6c-.6-.45-1.25-.75-2-1zm0 13.5c-1.1-.35-2.3-.5-3.5-.5-1.7 0-4.15.65-5.5 1.5V8c1.35-.85 3.8-1.5 5.5-1.5 1.2 0 2.4.15 3.5.5v11.5z',
    plan: 'M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20a2 2 0 002 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zM9 14H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2zm-8 4H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2z',
    preise: 'M15 18.5c-2.51 0-4.68-1.42-5.76-3.5H15l1-2H8.58c-.05-.33-.08-.66-.08-1s.03-.67.08-1H15l1-2H9.24C10.32 6.92 12.5 5.5 15 5.5c1.61 0 3.09.59 4.23 1.57L21 5.3C19.41 3.87 17.3 3 15 3c-3.92 0-7.24 2.51-8.48 6H3l-1 2h4.06c-.04.33-.06.66-.06 1s.02.67.06 1H3l-1 2h4.52c1.24 3.49 4.56 6 8.48 6 2.31 0 4.41-.87 6-2.3l-1.78-1.77c-1.13.98-2.6 1.57-4.22 1.57z',
    gesundheit: 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z',
    plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
    schliessen: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    mehr: 'M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
    runter: 'M7 10l5 5 5-5z',
    links: 'M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z',
    rechts: 'M10 6L8.59 7.41 13.17 12l-4.58 4.58L10 18l6-6z',
    minus: 'M19 13H5v-2h14v2z',
    zurueck: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
    bearbeiten: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a.996.996 0 000-1.41l-2.34-2.34a.996.996 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
    loeschen: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
    neu: 'M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
    haken: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
    suche: 'M15.5 14h-.79l-.28-.27A6.471 6.471 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.27-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
    ausklappen: 'M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z',
    einklappen: 'M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z',
    tagebuch: 'M11 9H9V2H7v7H5V2H3v7c0 2.12 1.66 3.84 3.75 3.97V22h2.5v-9.03C11.34 12.84 13 11.12 13 9V2h-2v7zm5-3v8h2.5v8H21V2c-2.76 0-5 2.24-5 4z',
    koerper: 'M15.11 12.45L14 10.24l-3.11 6.21c-.16.34-.51.55-.89.55s-.73-.21-.89-.55L7.38 13H2v5c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2v-5h-6c-.38 0-.73-.21-.89-.55zM20 4H4c-1.1 0-2 .9-2 2v5h6c.38 0 .73.21.89.55L10 13.76l3.11-6.21c.34-.68 1.45-.68 1.79 0L16.62 11H22V6c0-1.1-.9-2-2-2z',
    verlauf: 'M4 9h4v11H4zm12 4h4v7h-4zm-6-9h4v16h-4z',
    info: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
  };
  function icon(name) {
    return s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true', focusable: 'false' }, s('path', { d: PFADE[name] }));
  }
  function symbolknopf(name, label, onclick, klein = false, eig = null) {
    return h('button', { type: 'button', class: 'symbolknopf' + (klein ? ' klein' : ''), 'aria-label': label, title: label, onclick, ...(eig || {}) }, icon(name));
  }
  function knopf(text, art, onclick, symbol) {
    return h('button', { type: 'button', class: 'knopf ' + (art || 'text'), onclick }, symbol ? icon(symbol) : null, text);
  }

  // ---------------------------------------------------------------------------------------------
  // Zettel: abgerissene Papierstücke wie ui/theme/Zettel.kt. Benachbarte Stücke eines Bogens teilen dieselbe
  // Risskante: Beide berechnen sie aus derselben Grenze (Gruppe, Zeile, Spalte, Richtung).
  // ---------------------------------------------------------------------------------------------

  const HALBER_SPALT = 3;
  const AUSSCHLAG = 2.5;
  const RAND = 1.5;

  /** Fester Zufall je Kante (FNV-1a als Startwert, mulberry32). */
  function zufall(text) {
    let a = 2166136261;
    for (let i = 0; i < text.length; i++) a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Punkte einer Risskante: [Lage entlang der Kante, Ausschlag quer dazu], Enden ohne Ausschlag. */
  function riss(kennung, laenge) {
    const r = zufall(kennung);
    const punkte = [[0, 0]];
    for (let t = 5 + r() * 7; t < laenge - 3; t += 5 + r() * 7) punkte.push([t, (r() * 2 - 1) * AUSSCHLAG]);
    punkte.push([laenge, 0]);
    return punkte;
  }
  function umriss(gruppe, index, anzahl, spalten, w, hh) {
    const z = Math.floor(index / spalten), sp = index % spalten;
    const rechtsNachbar = sp + 1 < spalten && index + 1 < anzahl;
    const untenNachbar = index + spalten < anzahl;
    const kante = (zeile, spalte, waagerecht) => `${gruppe}|${zeile}|${spalte}|${waagerecht ? 'w' : 's'}`;
    const a = HALBER_SPALT;
    // Grenzen der Fläche: Jede Kante wird darauf geklemmt, damit an den Ecken keine Spitzen überstehen.
    const links = sp > 0 ? a : 0, rechts = rechtsNachbar ? w - a : w;
    const oben = z === 0 ? RAND : a, unten = untenNachbar ? hh - a : hh - RAND;
    const x = (t) => Math.min(rechts, Math.max(links, t));
    const y = (t) => Math.min(unten, Math.max(oben, t));
    const p = [];
    for (const [t, o] of riss(kante(z - 1, sp, true), w)) p.push([x(t), z === 0 ? RAND + Math.abs(o) * 0.7 : a + o]);
    if (rechtsNachbar) for (const [t, o] of riss(kante(z, sp, false), hh)) p.push([w - a + o, y(t)]);
    else p.push([w, oben], [w, unten]);
    for (const [t, o] of riss(kante(z, sp, true), w).reverse()) p.push([x(t), untenNachbar ? hh - a + o : hh - RAND - Math.abs(o) * 0.7]);
    if (sp > 0) for (const [t, o] of riss(kante(z, sp - 1, false), hh).reverse()) p.push([a + o, y(t)]);
    else p.push([0, unten], [0, oben]);
    return 'M' + p.map(([px, py]) => `${px.toFixed(1)} ${py.toFixed(1)}`).join('L') + 'Z';
  }

  /** Zeichnet alle Stücke eines Bogens; ein Stück ohne Bogen steht für sich. */
  function reisse(bogenEl, stuecke) {
    const stil = getComputedStyle(bogenEl);
    const spalten = stil.display === 'grid' ? Math.max(1, stil.gridTemplateColumns.split(' ').length) : 1;
    const masse = stuecke.map((el) => [el.offsetWidth, el.offsetHeight]);
    stuecke.forEach((el, i) => {
      const [w, hh] = masse[i];
      if (!w || !hh) return;
      const d = umriss(bogenEl.dataset.gruppe || 'einzeln', i, stuecke.length, spalten, w, hh);
      for (const pfad of el.firstChild.children) pfad.setAttribute('d', d);
    });
  }
  /**
   * Passt ein Wort nicht in die Zeile (Browser ohne deutsche Silbentrennung), wird die Handschrift kleiner statt mitten
   * im Wort umzubrechen; erst unter der kleinsten Größe darf der Browser brechen.
   */
  function passeSchriftAn(el) {
    for (const t of el.querySelectorAll('.nm, .passend')) {
      t.style.fontSize = '';
      t.classList.add('ganz');
      let px = parseFloat(getComputedStyle(t).fontSize);
      while (t.scrollWidth > t.clientWidth && px > (el.classList.contains('kompakt') ? 13 : 15)) t.style.fontSize = --px + 'px';
      if (t.scrollWidth > t.clientWidth) t.classList.remove('ganz');
    }
  }
  // Meldet neue Stücke und jede Größenänderung vor dem Bildaufbau, deshalb flackert nichts.
  const waechter = new ResizeObserver((meldungen) => {
    const boegen = new Set();
    for (const m of meldungen) {
      const el = m.target;
      if (!el.isConnected) { waechter.unobserve(el); continue; }
      passeSchriftAn(el);
      if (el.parentElement.classList.contains('bogen')) boegen.add(el.parentElement); else reisse(el, [el]);
    }
    for (const b of boegen) reisse(b, Array.from(b.children).filter((k) => k.classList.contains('zettel')));
  });

  /** Ein Zettelstück. eig.papier 'grau' = graues Papier (sonst creme), eig.tag = Element (sonst div). */
  function zettel({ papier, tag = 'div', class: klasse, gruppe, ...rest }, ...kinder) {
    const el = h(tag, { ...rest, class: 'zettel' + (papier === 'grau' ? ' grau' : '') + (klasse ? ' ' + klasse : ''), 'data-gruppe': gruppe },
      s('svg', { class: 'papier', 'aria-hidden': 'true', focusable: 'false' }, s('path', { class: 'schatten' }), s('path', { class: 'blatt' })), kinder);
    waechter.observe(el);
    return el;
  }
  /** Zusammenhängender Bogen aus Zettelstücken; mit klasse als Raster. */
  function bogen(gruppe, klasse, kinder, tag = 'div') {
    return h(tag, { class: 'bogen' + (klasse ? ' ' + klasse : ''), 'data-gruppe': gruppe }, kinder);
  }
  const gruppenTitel = (text, ...rest) => h('h2', { class: 'gruppe' }, text, rest);

  /** Eigenes Tinte-Symbol zum Emoji, sonst das Emoji selbst (wie SymbolBild.kt). */
  function symbolBild(emoji) {
    const teile = S.symbole[String(emoji || '').replace(/\ufe0f/g, '')];
    if (!teile) return h('span', { class: 'sym', 'aria-hidden': 'true' }, emoji);
    return s('svg', { class: 'sym', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' }, teile.map(([d, f]) => s('path', { d, fill: f || 'none' })));
  }

  // ---------------------------------------------------------------------------------------------
  // Kennungen: neue Datensätze (UUID v4) und Folge-Aufgaben (UUID v3 wie java.util.UUID.nameUUIDFromBytes)
  // ---------------------------------------------------------------------------------------------

  function neueId() {
    // crypto.randomUUID gibt es nur in sicheren Kontexten (https); HA läuft oft über http im Heimnetz.
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      try { return window.crypto.randomUUID(); } catch (e) { /* weiter unten */ }
    }
    const b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    return uuidText(b);
  }
  function uuidText(b) {
    const x = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
  }

  /** MD5 (RFC 1321) über Bytes – nur für die abgeleitete Kennung der Folge-Aufgabe, nicht für Sicherheit. */
  function md5(bytes) {
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    const R = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    const len = bytes.length;
    const bloecke = ((len + 8) >>> 6) + 1;
    const buf = new Uint8Array(bloecke * 64);
    buf.set(bytes);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    const bits = len * 8;
    dv.setUint32(buf.length - 8, bits >>> 0, true);
    dv.setUint32(buf.length - 4, Math.floor(bits / 4294967296) >>> 0, true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let off = 0; off < buf.length; off += 64) {
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + dv.getUint32(off + g * 4, true)) >>> 0;
        A = D; D = C; C = B;
        B = (B + ((F << R[i]) | (F >>> (32 - R[i])))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new Uint8Array(16);
    const ov = new DataView(out.buffer);
    ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
    return out;
  }
  function uuidAusName(text) {
    const b = md5(new TextEncoder().encode(text));
    b[6] = (b[6] & 0x0f) | 0x30;
    b[8] = (b[8] & 0x3f) | 0x80;
    return uuidText(b);
  }

  // ---------------------------------------------------------------------------------------------
  // Zustand, Speicher im Browser (nur Bequemlichkeit), Schnittstelle
  // ---------------------------------------------------------------------------------------------

  function gemerkt(schluessel, vorgabe) {
    try { const v = window.localStorage.getItem('facendia.' + schluessel); return v == null ? vorgabe : v; } catch (e) { return vorgabe; }
  }
  function merke(schluessel, wert) {
    try { window.localStorage.setItem('facendia.' + schluessel, wert); } catch (e) { /* privat oder gesperrt */ }
  }

  const S = {
    info: null,
    t: {},
    geladenAm: null,
    stand: null, // Kennung des zuletzt geladenen Datenstands und wofür sie gilt
    gezeichnetAm: null,
    ladeFehler: null,
    laedt: false,
    schreibt: 0,
    ausstehend: false,
    katalog: { categories: [], items: [] },
    symbole: {},
    regeln: null,
    bereich: 'einkauf',
    einkauf: { listeId: gemerkt('listeId', null), text: '', bearbeiten: false, alleGekauft: false, nachKategorie: gemerkt('nachKategorie', '') === '1' },
    todo: { text: '', erledigteOffen: false, alle: false },
    rezepte: { suche: '', id: null },
    plan: { montag: montag(new Date()) },
    preise: { suche: '', artikel: null },
    tagebuch: { datum: heuteIso(), verlauf: false, portionen: {} },
    koerper: { reiter: 'koerper', typ: null, labor: null, tage: 90, laborJahre: 0, alle: false },
    mehr: { suche: '' },
    ki: { daten: null, laedt: false, fehler: null, skill: null, skillOffen: false },
  };

  class ApiFehler extends Error {
    constructor(code, nachricht, status) { super(nachricht); this.code = code; this.status = status || 0; }
  }

  async function api(methode, pfad, daten) {
    const opt = { method: methode, headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' };
    if (daten !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(daten);
    }
    let antwort;
    try {
      antwort = await fetch(pfad, opt);
    } catch (e) {
      throw new ApiFehler('netz', 'Keine Verbindung zum Facendia-Add-on.');
    }
    if (antwort.status === 204) return null;
    const text = await antwort.text();
    let inhalt = null;
    if (text) { try { inhalt = JSON.parse(text); } catch (e) { inhalt = null; } }
    if (!antwort.ok) {
      const code = inhalt && inhalt.error ? String(inhalt.error) : 'http_' + antwort.status;
      let nachricht = inhalt && inhalt.message ? String(inhalt.message) : `Fehler ${antwort.status} vom Add-on.`;
      if (antwort.status === 401 && !(inhalt && inhalt.message)) nachricht = 'Nicht angemeldet – bitte Home Assistant neu laden.';
      throw new ApiFehler(code, nachricht, antwort.status);
    }
    return inhalt;
  }

  const aktiv = (tabelle) => (S.t[tabelle] || []).filter((r) => r && !r.deleted);
  const finde = (tabelle, id) => (S.t[tabelle] || []).find((r) => r.id === id) || null;

  function ersetzeLokal(tabelle, satz) {
    const liste = S.t[tabelle] || (S.t[tabelle] = []);
    const i = liste.findIndex((r) => r.id === satz.id);
    if (satz.deleted) { if (i >= 0) liste.splice(i, 1); return; }
    if (i >= 0) liste[i] = satz; else liste.push(satz);
  }
  function entferneLokal(tabelle, id) {
    const liste = S.t[tabelle] || [];
    const i = liste.findIndex((r) => r.id === id);
    if (i >= 0) liste.splice(i, 1);
  }
  /** Nimmt die Kinder eines gelöschten Datensatzes aus der Ansicht; ihre Löschmarken setzt der Dienst. */
  function entferneKinderLokal(tabelle, feld, elternId) {
    if (S.t[tabelle]) S.t[tabelle] = S.t[tabelle].filter((r) => !r || r[feld] !== elternId);
  }

  const DIENST_FELDER = new Set(['id', 'updatedAt', 'deleted', 'checkedAt', 'doneAt', 'key', 'source', 'blsRefId', 'extra', 'dirty', 'useCount', 'changedAt']);

  /** Teiländerung oder neuer Datensatz. Wirkt sofort in der Ansicht; bei Fehler zurück und Meldung. */
  async function speichere(tabelle, id, felder) {
    const vorher = finde(tabelle, id);
    const sicherung = vorher ? { ...vorher } : null;
    ersetzeLokal(tabelle, { ...(vorher || { id, deleted: false }), ...felder, id });
    S.schreibt++;
    // Felder, die der Dienst selbst setzt, gehen nicht mit (lokal wirken sie trotzdem sofort).
    const koerper = sendbar(tabelle, felder);
    try {
      const satz = await api('PUT', `ui/api/${tabelle}/${encodeURIComponent(id)}`, koerper);
      if (satz && typeof satz === 'object' && satz.id) ersetzeLokal(tabelle, satz);
      return satz || finde(tabelle, id);
    } catch (e) {
      if (sicherung) ersetzeLokal(tabelle, sicherung); else entferneLokal(tabelle, id);
      meldung(e.message, true);
      throw e;
    } finally {
      S.schreibt--;
    }
  }

  /** Felder, die der Dienst selbst setzt, bleiben hier (`extra` nimmt er nur bei Tagebuch-Einträgen an). */
  function sendbar(tabelle, felder) {
    const aus = {};
    for (const [k, v] of Object.entries(felder)) if (!DIENST_FELDER.has(k) || (k === 'extra' && tabelle === 'diary_entries')) aus[k] = v;
    return aus;
  }

  /**
   * Mehrere Änderungen auf einmal, alles oder nichts: [{ tabelle, id, felder }] oder { tabelle, id, weg: true }.
   * Wirkt sofort in der Ansicht; bei einem Fehler steht wieder der Stand von vorher da.
   */
  async function speichereAlle(aenderungen) {
    if (!aenderungen.length) return;
    const sicherung = {};
    for (const a of aenderungen) if (!sicherung[a.tabelle]) sicherung[a.tabelle] = (S.t[a.tabelle] || []).slice();
    for (const a of aenderungen) {
      if (a.weg) entferneLokal(a.tabelle, a.id);
      else ersetzeLokal(a.tabelle, { ...(finde(a.tabelle, a.id) || { id: a.id, deleted: false }), ...a.felder, id: a.id });
    }
    S.schreibt++;
    try {
      const ops = aenderungen.map((a) => (a.weg ? { table: a.tabelle, id: a.id, delete: true } : { table: a.tabelle, id: a.id, fields: sendbar(a.tabelle, a.felder) }));
      const antwort = await api('POST', 'ui/api/batch', { ops });
      ((antwort && antwort.records) || []).forEach((satz, i) => { if (satz && satz.id) ersetzeLokal(aenderungen[i].tabelle, satz); });
    } catch (e) {
      for (const [t, liste] of Object.entries(sicherung)) S.t[t] = liste;
      meldung(e.message, true);
      throw e;
    } finally {
      S.schreibt--;
    }
  }

  async function loesche(tabelle, id) {
    const vorher = finde(tabelle, id);
    entferneLokal(tabelle, id);
    S.schreibt++;
    try {
      await api('DELETE', `ui/api/${tabelle}/${encodeURIComponent(id)}`);
    } catch (e) {
      if (e.status === 404) return; // schon weg (z. B. auf dem Handy gelöscht)
      if (vorher) ersetzeLokal(tabelle, vorher);
      meldung(e.message, true);
      throw e;
    } finally {
      S.schreibt--;
    }
  }

  /** Führt eine Bedienhandlung aus und zeichnet danach neu. Fehler der Schnittstelle sind schon gemeldet. */
  async function tu(fn) {
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof ApiFehler)) {
        console.error(e);
        meldung('Unerwarteter Fehler: ' + e.message, true);
      }
    } finally {
      zeichne(true);
    }
  }

  async function laden(still) {
    if (S.laedt) return;
    if (S.schreibt > 0) { setTimeout(() => laden(still), 1500); return; }
    S.laedt = true;
    zeigeKopf();
    let gleich = false;
    try {
      const info = await api('GET', 'ui/api/info');
      const gewuenscht = HAUSHALT.concat(info && info.health ? GESUNDHEIT : []);
      const tabellen = Array.isArray(info && info.tables) ? gewuenscht.filter((t) => info.tables.includes(t)) : gewuenscht;
      const antwort = await api('GET', 'ui/api/state?tables=' + tabellen.join(',') + (S.stand ? '&stand=' + encodeURIComponent(S.stand) : ''));
      if (S.schreibt > 0) { S.laedt = false; setTimeout(() => laden(still), 1500); return; }
      gleich = !!(antwort && antwort.unchanged) && JSON.stringify(info) === JSON.stringify(S.info);
      S.info = info || {};
      if (!(antwort && antwort.unchanged)) {
        S.t = (antwort && antwort.tables) || {};
        S.stand = (antwort && antwort.stand) || null;
      }
      S.geladenAm = Date.now();
      S.ladeFehler = null;
    } catch (e) {
      S.ladeFehler = e.message || 'Laden fehlgeschlagen.';
      if (!still || !S.info) meldung(S.ladeFehler, true);
    } finally {
      S.laedt = false;
    }
    zeigeKopf();
    // Nichts Neues und noch derselbe Tag („heute“, „morgen“): die Ansicht bleibt, wie sie ist.
    if (still && gleich && S.gezeichnetAm === heuteIso()) return;
    zeichne(!still);
  }

  async function ladeSymbole() {
    try {
      const antwort = await fetch('static/symbole.json', { credentials: 'same-origin' });
      if (antwort.ok) S.symbole = await antwort.json();
    } catch (e) { /* dann erscheinen die Emojis */ }
  }

  async function ladeRegeln() {
    try {
      const antwort = await fetch('static/artikel_zuordnung.json', { credentials: 'same-origin' });
      if (antwort.ok) S.regeln = await antwort.json();
    } catch (e) { /* dann bleiben unbekannte Artikel unter „Sonstiges“ */ }
  }

  async function ladeKatalog() {
    try {
      const antwort = await fetch('static/catalog_de.json', { credentials: 'same-origin' });
      if (antwort.ok) {
        const k = await antwort.json();
        S.katalog = { categories: Array.isArray(k.categories) ? k.categories : [], items: Array.isArray(k.items) ? k.items : [] };
      }
    } catch (e) { /* ohne Katalog geht es auch, dann nur eigene Vorschläge */ }
  }

  // ---------------------------------------------------------------------------------------------
  // Zeichnen, Kopf, Leiste, Menü, Fenster, Meldungen
  // ---------------------------------------------------------------------------------------------

  const BEREICHE = [
    { id: 'einkauf', titel: 'Einkauf', symbol: 'einkauf' },
    { id: 'todo', titel: 'Aufgaben', symbol: 'todo' },
    { id: 'plan', titel: 'Plan', symbol: 'plan' },
    { id: 'tagebuch', titel: 'Tagebuch', symbol: 'tagebuch', nurGesundheit: true },
    { id: 'rezepte', titel: 'Rezepte', symbol: 'rezepte' },
    { id: 'preise', titel: 'Preise', symbol: 'preise' },
    { id: 'koerper', titel: 'Körper', symbol: 'koerper', nurGesundheit: true },
  ];
  /** Ansichten, die nur über das Menü oder einen Knopf erreichbar sind. */
  const OHNE_LEISTE = ['mehr', 'ki'];
  const ANSICHTEN = {};

  function sichtbareBereiche() {
    const g = !!(S.info && S.info.health);
    return BEREICHE.filter((b) => !b.nurGesundheit || g);
  }

  /** Adresse der Ansicht: „#bereich“ oder „#bereich/unterseite“. */
  function adresse() {
    const unter = {
      rezepte: S.rezepte.id, preise: S.preise.artikel, tagebuch: S.tagebuch.verlauf ? 'verlauf' : null,
      koerper: S.koerper.typ || (S.koerper.labor ? 'labor/' + S.koerper.labor : null),
    }[S.bereich];
    return '#' + S.bereich + (unter ? '/' + encodeURIComponent(unter) : '');
  }
  function setzeUnterseite(bereich, unter) {
    S.rezepte.id = bereich === 'rezepte' ? unter : null;
    S.preise.artikel = bereich === 'preise' ? unter : null;
    S.tagebuch.verlauf = bereich === 'tagebuch' && unter === 'verlauf';
    const labor = bereich === 'koerper' && unter && unter.startsWith('labor/');
    S.koerper.labor = labor ? unter.slice(6) : null;
    S.koerper.typ = bereich === 'koerper' && !labor ? unter : null;
  }
  let jetzigeAdresse = null;
  /** Unterseiten bekommen einen eigenen Schritt im Verlauf, damit „Zurück“ zur Übersicht führt (wie in der App). */
  function merkeAdresse() {
    const neu = adresse();
    if (neu === jetzigeAdresse) return;
    const unterseite = neu.includes('/') || OHNE_LEISTE.includes(S.bereich);
    try {
      if (unterseite && jetzigeAdresse != null) {
        history.replaceState({ ...(history.state || {}), y: window.scrollY }, '');
        history.pushState({ unter: true }, '', neu);
      } else {
        history.replaceState({ unter: !!(unterseite && history.state && history.state.unter) }, '', neu);
      }
    } catch (e) { /* egal */ }
    jetzigeAdresse = neu;
  }
  function leseAdresse() {
    const roh = (location.hash || '').replace('#', '');
    const i = roh.indexOf('/');
    let b = i < 0 ? roh : roh.slice(0, i);
    if (b === 'gesundheit') b = 'koerper'; // Name des Bereichs bis Add-on 0.9.0
    if (!OHNE_LEISTE.includes(b) && !BEREICHE.some((x) => x.id === b)) return;
    let unter = null;
    try { unter = i < 0 ? null : decodeURIComponent(roh.slice(i + 1)) || null; } catch (e) { /* unlesbar: Übersicht */ }
    S.bereich = b;
    setzeUnterseite(b, unter);
    jetzigeAdresse = adresse();
  }

  function geheZu(bereich) {
    // Der Tipp auf den gewählten Bereich führt aus einer Unterseite zurück zur Übersicht.
    oeffne(() => { S.bereich = bereich; setzeUnterseite(bereich, null); });
  }
  /** Ansicht wechseln: Zustand ändern, neu zeichnen, nach oben. */
  function oeffne(aendern) {
    aendern();
    merkeAdresse();
    zeichne(true);
    window.scrollTo(0, 0);
  }
  /** Zurück aus einer Unterseite: über den Verlauf, wenn sie von hier geöffnet wurde, sonst direkt zur Übersicht. */
  function zurueck() {
    if (history.state && history.state.unter) history.back();
    else geheZu(OHNE_LEISTE.includes(S.bereich) ? 'einkauf' : S.bereich);
  }

  let mehrEintraege = [];
  /** Kopf der Ansicht wie in der App: Zurück-Pfeil, Titel, Knöpfe; `mehr` = Einträge im Drei-Punkte-Menü. */
  function setzeKopf({ titel, zurueck, knoepfe, mehr }) {
    document.getElementById('kopf-links').replaceChildren(...(zurueck ? [symbolknopf('zurueck', 'Zurück', zurueck)] : []));
    document.getElementById('kopf-titel').replaceChildren(titel);
    document.getElementById('kopf-knoepfe').replaceChildren(...(knoepfe || []));
    mehrEintraege = mehr || [];
  }

  function blockiert() {
    if (document.querySelector('dialog.fenster[open]') || document.querySelector('.menue')) return true;
    const a = document.activeElement;
    return !!(a && a.closest && a.closest('#inhalt') && a.matches('input, textarea, select'));
  }

  function zeichne(erzwingen = false) {
    if (!erzwingen && blockiert()) { S.ausstehend = true; return; }
    S.ausstehend = false;
    S.gezeichnetAm = heuteIso();
    const main = document.getElementById('inhalt');
    const a = document.activeElement;
    const fokus = a && a.dataset && a.dataset.fokus
      ? { id: a.dataset.fokus, start: a.selectionStart, ende: a.selectionEnd } : null;
    const scroll = window.scrollY;
    if (S.info && !S.info.health && BEREICHE.some((b) => b.id === S.bereich && b.nurGesundheit)) S.bereich = 'einkauf';
    if (S.info && !S.info.ki && S.bereich === 'ki') S.bereich = 'einkauf';
    richteModus();
    zeichneLeiste();
    setzeKopf({ titel: 'Facendia' });
    let ansicht;
    if (!S.info) {
      ansicht = S.ladeFehler
        ? h('div', { class: 'leer' }, h('p', null, S.ladeFehler), knopf('Erneut versuchen', 'primaer', () => laden(false), 'neu'))
        : h('p', { class: 'leer' }, 'Lädt …');
    } else {
      try {
        ansicht = ANSICHTEN[S.bereich]();
      } catch (e) {
        console.error(e);
        ansicht = h('p', { class: 'leer' }, 'Diese Ansicht konnte nicht angezeigt werden: ' + e.message);
      }
    }
    if (S.info) merkeAdresse(); // z. B. nach dem Anlegen oder Löschen eines Rezepts
    ansicht.classList.add('ansicht');
    main.replaceChildren(ansicht);
    window.scrollTo(0, scroll);
    if (fokus) {
      const el = main.querySelector(`[data-fokus="${fokus.id}"]`);
      if (el) {
        el.focus({ preventScroll: true });
        try { if (fokus.start != null) el.setSelectionRange(fokus.start, fokus.ende); } catch (e) { /* kein Textfeld */ }
      }
    }
  }

  function zeichneLeiste() {
    const leiste = document.getElementById('leiste');
    leiste.classList.toggle('voll', sichtbareBereiche().length >= 5);
    leiste.replaceChildren(...sichtbareBereiche().map((b) => h('button', {
      type: 'button', class: 'leiste-knopf', 'aria-current': S.bereich === b.id ? 'page' : null, title: b.titel,
      onclick: () => geheZu(b.id),
    }, h('span', { class: 'pille' }, icon(b.symbol)), h('span', { class: 'beschriftung' }, b.titel))));
  }

  function zeigeKopf() {
    const st = document.getElementById('stand');
    st.classList.toggle('fehler', !!S.ladeFehler && !!S.geladenAm);
    if (S.laedt && !S.geladenAm) st.textContent = 'Lädt …';
    else if (S.ladeFehler && S.geladenAm) st.textContent = 'Abgleich gestört · Stand ' + DF_ZEIT.format(new Date(S.geladenAm));
    else if (S.geladenAm) st.textContent = 'Stand ' + DF_ZEIT.format(new Date(S.geladenAm));
    else st.textContent = '';
    st.title = S.geladenAm ? 'Zuletzt geladen: ' + msDatumZeit(S.geladenAm) + (S.ladeFehler ? ' – ' + S.ladeFehler : '') : '';
  }

  /**
   * Hell oder dunkel: wie Home Assistant gerade eingestellt ist (gleiche Adresse, Seite liegt im Rahmen von HA),
   * sonst wie das Gerät. Gelesen wird nur dieser eine Schalter.
   */
  function richteModus() {
    let dunkel = null;
    try {
      const ha = window.parent !== window ? window.parent.document.querySelector('home-assistant') : null;
      const wert = ha && ha.hass && ha.hass.themes ? ha.hass.themes.darkMode : null;
      if (typeof wert === 'boolean') dunkel = wert;
    } catch (e) { /* fremder Rahmen: Gerät entscheidet */ }
    if (dunkel == null) delete document.documentElement.dataset.modus;
    else document.documentElement.dataset.modus = dunkel ? 'dunkel' : 'hell';
  }

  let offenesMenue = null;
  function schliesseMenue() {
    if (!offenesMenue) return;
    const { el, aufraeumen, anker } = offenesMenue;
    offenesMenue = null;
    aufraeumen();
    el.remove();
    if (anker && anker.isConnected) anker.focus({ preventScroll: true });
    if (S.ausstehend) zeichne();
  }
  /** Einfaches Aufklappmenü am Anker. Einträge: { text, aktion, gewaehlt } oder '-'. */
  function menue(anker, eintraege) {
    schliesseMenue();
    const el = h('div', { class: 'menue', role: 'menu' });
    for (const e of eintraege) {
      if (e === '-') { el.append(h('hr')); continue; }
      el.append(h('button', {
        type: 'button', role: e.gewaehlt != null ? 'menuitemradio' : 'menuitem',
        'aria-checked': e.gewaehlt != null ? String(!!e.gewaehlt) : null,
        onclick: () => { schliesseMenue(); e.aktion(); },
      }, e.gewaehlt ? icon('haken') : null, e.text));
    }
    document.body.append(el);
    const r = anker.getBoundingClientRect();
    const b = el.offsetWidth, hh = el.offsetHeight;
    let left = Math.min(r.left, window.innerWidth - b - 8);
    left = Math.max(8, left);
    let top = r.bottom + 4;
    if (top + hh > window.innerHeight - 8) top = Math.max(8, r.top - hh - 4);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    const aussen = (ev) => { if (!el.contains(ev.target) && ev.target !== anker && !anker.contains(ev.target)) schliesseMenue(); };
    const taste = (ev) => {
      const knoepfe = Array.from(el.querySelectorAll('button'));
      const i = knoepfe.indexOf(document.activeElement);
      if (ev.key === 'Escape') { ev.preventDefault(); schliesseMenue(); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); knoepfe[(i + 1) % knoepfe.length].focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); knoepfe[(i - 1 + knoepfe.length) % knoepfe.length].focus(); }
      else if (ev.key === 'Tab') schliesseMenue();
    };
    const weg = () => schliesseMenue();
    setTimeout(() => document.addEventListener('pointerdown', aussen, true), 0);
    document.addEventListener('keydown', taste, true);
    window.addEventListener('resize', weg);
    offenesMenue = {
      el, anker,
      aufraeumen: () => {
        document.removeEventListener('pointerdown', aussen, true);
        document.removeEventListener('keydown', taste, true);
        window.removeEventListener('resize', weg);
      },
    };
    const erster = el.querySelector('button');
    if (erster) erster.focus({ preventScroll: true });
  }

  let fensterZaehler = 0;
  /**
   * Modales Fenster. knoepfe: [{ text, art, aktion, primaer }] – aktion darf async sein; liefert sie false,
   * bleibt das Fenster offen (z. B. Eingabe unvollständig). links: optionaler Knopf links (Löschen).
   */
  function fenster({ titel, inhalt, knoepfe, links }) {
    const id = 'fenster-' + (++fensterZaehler);
    const d = h('dialog', { class: 'fenster', 'aria-labelledby': id });
    const fuss = h('div', { class: 'fenster-fuss' });
    const schliessen = () => { if (d.open) d.close(); };
    let beschaeftigt = false;
    async function ausfuehren(k) {
      if (beschaeftigt) return;
      if (!k.aktion) { schliessen(); return; }
      beschaeftigt = true;
      fuss.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        const ergebnis = await k.aktion();
        if (ergebnis !== false) schliessen();
      } catch (e) {
        if (!(e instanceof ApiFehler)) { console.error(e); meldung('Unerwarteter Fehler: ' + e.message, true); }
      } finally {
        beschaeftigt = false;
        fuss.querySelectorAll('button').forEach((b) => { b.disabled = false; });
        if (!d.open) zeichne(true);
      }
    }
    if (links) {
      fuss.append(h('button', { type: 'button', class: 'knopf ' + (links.art || 'gefahr') + ' links', onclick: () => ausfuehren(links) }, links.text));
    }
    const primaer = (knoepfe || []).find((k) => k.primaer);
    for (const k of knoepfe || []) {
      fuss.append(h('button', { type: k.primaer ? 'submit' : 'button', class: 'knopf ' + (k.art || (k.primaer ? 'primaer' : 'text')), onclick: k.primaer ? null : () => ausfuehren(k) }, k.text));
    }
    const form = h('form', {
      novalidate: true,
      onsubmit: (ev) => { ev.preventDefault(); if (primaer) ausfuehren(primaer); },
    }, h('h2', { class: 'fenster-kopf', id }, titel), h('div', { class: 'fenster-inhalt' }, inhalt), fuss);
    d.append(form);
    d.addEventListener('close', () => {
      d.remove();
      if (S.ausstehend) zeichne();
    });
    document.body.append(d);
    d.showModal();
    const erstes = d.querySelector('.fenster-inhalt input:not([type="checkbox"]), .fenster-inhalt textarea, .fenster-inhalt select');
    if (erstes && !('ontouchstart' in window && erstes.tagName === 'SELECT')) erstes.focus();
    return { schliessen, el: d };
  }

  function bestaetige(titel, text, jaText = 'Löschen') {
    return new Promise((fertig) => {
      let antwort = false;
      const f = fenster({
        titel,
        inhalt: h('p', null, text),
        knoepfe: [
          { text: 'Abbrechen' },
          { text: jaText, primaer: true, art: 'primaer', aktion: () => { antwort = true; } },
        ],
      });
      f.el.addEventListener('close', () => fertig(antwort));
    });
  }

  function meldung(text, fehler = false) {
    const ort = document.getElementById('meldungen');
    while (ort.children.length >= 3) ort.firstChild.remove();
    const m = h('div', { class: 'meldung' + (fehler ? ' fehler' : ''), role: fehler ? 'alert' : 'status' },
      h('span', null, text),
      symbolknopf('schliessen', 'Meldung schließen', () => m.remove(), true));
    ort.append(m);
    setTimeout(() => m.remove(), fehler ? 10000 : 5000);
  }

  /** Feld mit Beschriftung. */
  function feld(beschriftung, eingabe) {
    return h('label', { class: 'feld' }, h('span', null, beschriftung), eingabe);
  }
  function auswahl(optionen, wert, eig) {
    return h('select', eig, optionen.map(([w, t]) => h('option', { value: w, selected: w === wert }, t)));
  }

  /** Langes Drücken (Touch, Maus) und Rechtsklick lösen `beiLang` aus; liefert eine Prüfung für den folgenden Klick. */
  function langDruck(el, beiLang) {
    let timer = null, lang = false, start = null;
    const abbruch = () => { if (timer) { clearTimeout(timer); timer = null; } };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      lang = false;
      start = [e.clientX, e.clientY];
      abbruch();
      timer = setTimeout(() => { timer = null; lang = true; beiLang(); }, 500);
    });
    el.addEventListener('pointerup', abbruch);
    el.addEventListener('pointercancel', abbruch);
    el.addEventListener('pointerleave', abbruch);
    el.addEventListener('pointermove', (e) => {
      if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 10) abbruch();
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (lang) return;
      abbruch();
      lang = true;
      beiLang();
    });
    return () => { const war = lang; lang = false; return war; };
  }

  /** Weißes Eingabefeld wie in der App. symbol: Zeichen links ('suche' oder 'plus'). */
  function eingabefeld(symbol, eig) {
    const input = h('input', { type: 'text', autocomplete: 'off', ...eig });
    return { zeile: h('div', { class: 'eingabe' }, icon(symbol), input), input };
  }
  /** Feld am unteren Rand; die Liste läuft dahinter durch. */
  const unten = (zeile, klasse) => h('div', { class: 'eingabe-unten' + (klasse ? ' ' + klasse : '') }, zeile);

  /** Text für die Suche: klein, Umlaute umschrieben, ohne Akzente. */
  function norm(text) {
    return String(text || '').toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/\s+/g, ' ').trim();
  }

  // ---------------------------------------------------------------------------------------------
  // Einkauf
  // ---------------------------------------------------------------------------------------------

  function kategorien() {
    const k = S.katalog.categories;
    return k.length ? k : [{ name: 'Sonstiges', symbol: '🛒' }];
  }
  function kategorieSymbol(name) {
    const k = kategorien().find((c) => c.name === name);
    return k ? k.symbol : '🛒';
  }
  function kategorieRang(name) {
    const k = kategorien();
    const i = k.findIndex((c) => c.name === name);
    if (name === 'Sonstiges') return 10000;
    return i >= 0 ? i : 5000;
  }

  // Zuordnung frei geschriebener Artikel („Rote Paprikaschoten“ → Paprika) – gleiche Schritte wie
  // android/core/…/liste/ArtikelZuordnung.kt, gleiche Regeln (artikel_zuordnung.json).
  let zuordnung = null;
  function baueZuordnung() {
    const R = S.regeln;
    const fuell = new Set(R.fuellwoerter), trenn = new Set(R.trennwoerter), kurz = new Set(R.kurze);
    const endungen = R.endungen.slice().sort((a, b) => b.length - a.length);
    const schluessel = (t) => norm(t).replace(/[^a-z0-9]+/g, ' ').trim();
    const kuerzer = (k) => (k.length <= 4 ? [] : ['n', 'en', 'e', 's'].filter((e) => k.endsWith(e)).map((e) => k.slice(0, -e.length)));
    const namen = new Map();
    const setze = (k, a) => { if (!namen.has(k)) namen.set(k, a); };
    for (const a of S.katalog.items) setze(schluessel(a.name), a);
    const nachName = new Map(S.katalog.items.map((a) => [a.name, a]));
    for (const a of S.katalog.items) for (const f of kuerzer(schluessel(a.name))) setze(f, a);
    const verwandt = (k) => (Object.prototype.hasOwnProperty.call(R.verwandt, k) ? nachName.get(R.verwandt[k]) : undefined);
    const direkt = (k) => {
      if (!k) return null;
      for (const f of [k, ...kuerzer(k)]) { const a = namen.get(f) || verwandt(f); if (a) return a; }
      return null;
    };
    const zusammengesetzt = (w) => {
      for (let i = 2; i <= w.length - 3; i++) {
        const ende = w.slice(i);
        if ((ende.length < 4 && !kurz.has(ende)) || endungen.includes(ende)) continue;
        const a = direkt(ende);
        if (a) return a;
      }
      for (const e of endungen) if (w.length > e.length + 3 && w.endsWith(e)) { const a = direkt(w.slice(0, -e.length)); if (a) return a; }
      return null;
    };
    const suche = (name) => {
      const ohne = String(name).replace(/\([^)]*\)/g, ' ');
      const ganz = direkt(schluessel(name)) || direkt(schluessel(ohne));
      if (ganz) return ganz;
      const woerter = schluessel(ohne.split(',')[0]).split(' ').filter(Boolean);
      const schnitt = woerter.findIndex((w, i) => i > 0 && trenn.has(w));
      const kern = schnitt < 0 ? woerter : woerter.slice(0, schnitt);
      const sache = kern.filter((w) => !fuell.has(w) && !/\d/.test(w));
      const text = sache.join(' ');
      if (sache.length && woerter.some((w) => w === 'dose' || w === 'dosen')) { const a = namen.get(text + ' dose'); if (a) return a; }
      const a = direkt(kern.join(' ')) || direkt(text);
      if (a) return a;
      for (const w of sache.slice().reverse()) { const x = direkt(w); if (x) return x; }
      for (const w of sache.slice().reverse()) { const x = zusammengesetzt(w); if (x) return x; }
      return null;
    };
    const merker = new Map();
    return (name) => { if (!merker.has(name)) merker.set(name, suche(name)); return merker.get(name); };
  }
  function ordneZu(name) {
    if (!S.regeln || !S.katalog.items.length) return null;
    if (!zuordnung) zuordnung = baueZuordnung();
    return zuordnung(String(name || ''));
  }
  /** Symbol und Kategorie zum Anzeigen: das Gespeicherte, bei „Sonstiges“ mit Einkaufswagen das Zugeordnete. */
  function einordnung(e) {
    const kategorie = e.category || 'Sonstiges';
    const symbol = e.symbol || '';
    if (kategorie !== 'Sonstiges' || (symbol && symbol !== '🛒')) return { symbol: symbol || kategorieSymbol(kategorie), category: kategorie };
    const a = ordneZu(e.name);
    return a ? { symbol: a.symbol, category: a.category } : { symbol: symbol || '🛒', category: kategorie };
  }

  /** Bekannte Artikel: aus allen Listeneinträgen (auch abgehakten, neueste zuerst), dann der mitgelieferte Katalog. */
  function bekannteArtikel() {
    const karte = new Map();
    const eintraege = (S.t.list_items || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const e of eintraege) {
      if (!e.name) continue;
      const k = norm(e.name);
      const vorhanden = karte.get(k);
      if (vorhanden) { vorhanden.haeufig++; continue; }
      karte.set(k, { name: e.name, ...einordnung(e), haeufig: 1, eigen: true });
    }
    for (const a of S.katalog.items) {
      const k = norm(a.name);
      const vorhanden = karte.get(k);
      if (vorhanden) {
        if (!vorhanden.symbol) vorhanden.symbol = a.symbol;
        if (vorhanden.category === 'Sonstiges' && a.category) vorhanden.category = a.category;
        continue;
      }
      karte.set(k, { name: a.name, symbol: a.symbol, category: a.category, haeufig: 0, eigen: false });
    }
    return karte;
  }

  function sucheArtikel(karte, text, max = 18) {
    const q = norm(text);
    if (!q) return [];
    const treffer = [];
    for (const [k, a] of karte) {
      let rang;
      if (k === q) rang = 0;
      else if (k.startsWith(q)) rang = 1;
      else if (k.split(/[\s-]/).some((w) => w.startsWith(q))) rang = 2;
      else if (k.includes(q)) rang = 3;
      else continue;
      treffer.push({ a, rang });
    }
    treffer.sort((x, y) => x.rang - y.rang || (y.a.eigen - x.a.eigen) || (y.a.haeufig - x.a.haeufig) || x.a.name.localeCompare(y.a.name, 'de'));
    return treffer.slice(0, max).map((t) => t.a);
  }

  /** Bekannten Artikel zum Namen; probiert einfache Ein- und Mehrzahlformen wie die App ("Zwiebel" ↔ "Zwiebeln"). */
  function findeArtikel(karte, name) {
    const formen = [name, name + 'n', name + 'en', name + 'e'];
    if (name.length > 4) formen.push(name.replace(/n$/, ''), name.replace(/en$/, ''), name.replace(/e$/, ''));
    for (const f of formen) {
      const a = karte.get(norm(f));
      if (a) return a;
    }
    return null;
  }

  const EINHEIT_EINGABE = '(?:g|kg|ml|l|x|stk\\.?|stück|pck\\.?|packung(?:en)?|dosen?|flaschen?|bund|becher|gläser|glas|beutel|netz|tüten?)';
  const VORNE = new RegExp(`^(\\d+(?:[.,]\\d+)?|[½¼¾])\\s*(${EINHEIT_EINGABE})?\\s+(.+)$`, 'i');
  const VORNE_X = /^(\d+)x\s*(.+)$/i;
  const HINTEN_EINGABE = new RegExp(`^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*(${EINHEIT_EINGABE})?$`, 'i');
  /** "2 kg Kartoffeln" → Name und Menge (wie die Suchzeile der App). */
  function zerlegeEingabe(text) {
    const t = String(text || '').trim().replace(/\s+/g, ' ');
    let m = VORNE_X.exec(t);
    if (m) return { name: m[2].trim(), menge: m[1] + 'x' };
    m = VORNE.exec(t);
    if (m) return { name: m[3].trim(), menge: m[1] + (m[2] ? ' ' + m[2] : '') };
    m = HINTEN_EINGABE.exec(t);
    if (m) return { name: m[1].trim(), menge: m[2] + (m[3] ? ' ' + m[3] : '') };
    return { name: t, menge: '' };
  }

  function listen() {
    return aktiv('shopping_lists').sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.name).localeCompare(String(b.name), 'de'));
  }
  function aktuelleListe() {
    const l = listen();
    return l.find((x) => x.id === S.einkauf.listeId) || l[0] || null;
  }
  function waehleListe(id) {
    S.einkauf.listeId = id;
    merke('listeId', id);
  }

  /** Eintrag mit einem der Namen: ein offener geht vor, sonst der zuletzt gekaufte. */
  function findeEintrag(eintraege, namen) {
    const gesucht = new Set(namen.map(norm));
    const treffer = eintraege.filter((i) => gesucht.has(norm(i.name)));
    return treffer.find((i) => !i.checked) || treffer.sort((a, b) => (b.checkedAt || 0) - (a.checkedAt || 0))[0] || null;
  }

  async function artikelHinzufuegen(liste, name, menge, vorlage) {
    name = name.trim();
    if (!name) return;
    const karte = bekannteArtikel();
    const a = vorlage || karte.get(norm(name)) || null;
    const endName = a ? a.name : name;
    const eintraege = aktiv('list_items').filter((i) => i.listId === liste.id);
    const vorhanden = findeEintrag(eintraege, [endName]);
    if (vorhanden) {
      if (vorhanden.checked) {
        // Der alte Kochtag gehört zum letzten Einkauf (wie in der App).
        await speichere('list_items', vorhanden.id, { checked: false, checkedAt: null, quantity: menge || vorhanden.quantity || '', useDate: null });
      } else if (menge && menge !== vorhanden.quantity) {
        await speichere('list_items', vorhanden.id, { quantity: menge });
      } else {
        meldung(`„${endName}“ steht schon auf der Liste.`);
      }
      return;
    }
    const art = einordnung(a || { name: endName });
    const sortOrder = eintraege.reduce((m, i) => Math.max(m, i.sortOrder || 0), 0) + 1;
    await speichere('list_items', neueId(), {
      listId: liste.id, name: endName, quantity: menge || '', note: '', category: art.category,
      symbol: art.symbol, checked: false, checkedAt: null, sortOrder, recipeId: null,
    });
  }

  /** Kochtag eines Artikels: „heute“, „morgen“ oder „Mi., 18.11.“; null ohne gültiges Datum. */
  function kochtagText(iso) {
    const d = ausIso(iso);
    if (!d) return null;
    const heute = ausIso(heuteIso());
    const tage = Math.round((d - heute) / 86400000);
    if (tage === 0) return 'heute';
    if (tage === 1) return 'morgen';
    return DF_WOCHENTAG_KURZ.format(d).replace(/\.$/, '.');
  }

  /** Kochtag kurz auf der Kachel: „heute“, „morgen“ oder „26.12.“ (neben dem Symbol wie in der App). */
  function kochtagKurz(iso) {
    const text = kochtagText(iso);
    return !text || text === 'heute' || text === 'morgen' ? text : DF_TAG_MONAT.format(ausIso(iso));
  }

  function kachelInhalt(symbol, name, zusatz, kt) {
    return [
      h('span', { class: 'sym-zeile' + (kt ? ' mit-tag' : '') }, symbol instanceof Node ? symbol : symbolBild(symbol), kt ? h('span', { class: 'kt' }, kt) : null),
      h('span', { class: 'nm hand' }, name),
      zusatz ? h('span', { class: 'zs' }, zusatz) : null,
    ];
  }

  function kachel(e, art, beiTipp, beiLang) {
    const zusatz = [e.quantity, e.note].filter((x) => x && String(x).trim()).join(' · ');
    const kt = art === 'offen' ? kochtagText(e.useDate) : null;
    const label = [e.name, zusatz, kt ? 'zum Kochen ' + kt : '', art === 'offen' ? 'antippen zum Abhaken' : 'gekauft, antippen für wieder auf die Liste'].filter(Boolean).join(', ');
    const el = zettel({
      tag: 'button', type: 'button', papier: art === 'gekauft' ? 'grau' : null,
      class: 'kachel' + (art === 'gekauft' ? ' gekauft' : '') + (S.einkauf.bearbeiten ? ' drauf' : ''), 'aria-label': label,
      title: 'Antippen: ' + (art === 'offen' ? 'abhaken' : 'wieder auf die Liste') + ' · lange drücken oder Rechtsklick: bearbeiten',
    }, kachelInhalt(einordnung(e).symbol, e.name, zusatz, kt ? kochtagKurz(e.useDate) : null));
    const warLang = langDruck(el, beiLang);
    el.addEventListener('click', () => {
      if (warLang()) return;
      if (S.einkauf.bearbeiten) beiLang(); else beiTipp();
    });
    return el;
  }

  const GEKAUFT_KURZ = 24;

  function hake(e, an) {
    tu(() => speichere('list_items', e.id, an ? { checked: true, checkedAt: Date.now() } : { checked: false, checkedAt: null }));
  }

  function artikelBearbeiten(e) {
    const name = h('input', { type: 'text', value: e.name || '', required: true, autocomplete: 'off' });
    const menge = h('input', { type: 'text', value: e.quantity || '', placeholder: 'z. B. 2 Packungen', autocomplete: 'off' });
    const notiz = h('input', { type: 'text', value: e.note || '', autocomplete: 'off' });
    const kochtag = h('input', { type: 'date', value: ausIso(e.useDate) ? e.useDate : '' });
    const namen = kategorien().map((k) => k.name);
    if (e.category && !namen.includes(e.category)) namen.push(e.category);
    const kategorie = auswahl(namen.map((n) => [n, `${kategorieSymbol(n)} ${n}`]), e.category || 'Sonstiges');
    const symbol = h('input', { type: 'text', value: e.symbol || '', maxlength: '8', autocomplete: 'off', placeholder: '🛒', style: { fontSize: '22px' } });
    const listenAuswahl = listen().length > 1 ? auswahl(listen().map((l) => [l.id, l.name]), e.listId) : null;
    fenster({
      titel: e.name,
      inhalt: h('div', { class: 'felder' },
        feld('Name', name),
        h('div', { class: 'felder zwei' }, feld('Menge', menge), feld('Notiz', notiz)),
        h('div', { class: 'felder zwei' }, feld('Kategorie', kategorie), feld('Symbol (Emoji)', symbol)),
        feld('Zum Kochen am (freiwillig)', kochtag),
        listenAuswahl ? feld('Liste', listenAuswahl) : null),
      links: {
        text: 'Entfernen',
        aktion: () => loesche('list_items', e.id),
      },
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const n = name.value.trim();
            if (!n) { name.focus(); return false; }
            const neu = { name: n, quantity: menge.value.trim(), note: notiz.value.trim(), category: kategorie.value, symbol: symbol.value.trim() };
            if (listenAuswahl) neu.listId = listenAuswahl.value;
            const geaendert = {};
            for (const [k, v] of Object.entries(neu)) if ((e[k] || '') !== v) geaendert[k] = v;
            const tag = kochtag.value || null;
            if ((e.useDate || null) !== tag) geaendert.useDate = tag;
            if (Object.keys(geaendert).length) await speichere('list_items', e.id, geaendert);
          },
        },
      ],
    });
  }

  function listeBearbeiten(liste) {
    const name = h('input', { type: 'text', value: liste ? liste.name : '', required: true, autocomplete: 'off', placeholder: 'z. B. Wocheneinkauf' });
    const laden = h('input', { type: 'text', value: liste ? liste.store || '' : '', autocomplete: 'off', placeholder: 'freiwillig' });
    fenster({
      titel: liste ? 'Liste bearbeiten' : 'Neue Liste',
      inhalt: h('div', { class: 'felder' }, feld('Name', name), feld('Laden (freiwillig)', laden)),
      links: liste ? {
        text: 'Liste löschen',
        aktion: async () => {
          const eintraege = aktiv('list_items').filter((i) => i.listId === liste.id);
          const ok = await bestaetige('Liste löschen?',
            `„${liste.name}“ wird mit ${eintraege.length === 1 ? 'einem Eintrag' : eintraege.length + ' Einträgen'} gelöscht. Das gilt auch für die App nach dem nächsten Abgleich.`);
          if (!ok) return false;
          // Die Einträge markiert der Dienst mit (seit 0.6.0); hier nur aus der Ansicht nehmen.
          await loesche('shopping_lists', liste.id);
          entferneKinderLokal('list_items', 'listId', liste.id);
          if (S.einkauf.listeId === liste.id) waehleListe(null);
          meldung(`Liste „${liste.name}“ gelöscht.`);
        },
      } : null,
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const n = name.value.trim();
            if (!n) { name.focus(); return false; }
            if (liste) {
              await speichere('shopping_lists', liste.id, { name: n, store: laden.value.trim() });
            } else {
              const id = neueId();
              const sortOrder = listen().reduce((m, l) => Math.max(m, l.sortOrder || 0), 0) + 1;
              await speichere('shopping_lists', id, { name: n, store: laden.value.trim(), sortOrder });
              waehleListe(id);
            }
          },
        },
      ],
    });
  }

  async function gekaufteEntfernen(liste) {
    const gekauft = aktiv('list_items').filter((i) => i.listId === liste.id && i.checked);
    if (!gekauft.length) { meldung('Es gibt keine gekauften Einträge.'); return; }
    const ok = await bestaetige('Gekaufte entfernen?', `${gekauft.length} gekaufte ${gekauft.length === 1 ? 'Eintrag wird' : 'Einträge werden'} aus „${liste.name}“ entfernt. Als Vorschlag bleiben sie bekannt, solange sie auf einer anderen Liste stehen.`, 'Entfernen');
    if (!ok) return;
    await tu(() => speichereAlle(gekauft.map((e) => ({ tabelle: 'list_items', id: e.id, weg: true }))));
  }

  ANSICHTEN.einkauf = function () {
    const alle = listen();
    if (!alle.length) {
      setzeKopf({ titel: 'Einkaufsliste' });
      return h('div', { class: 'leer' },
        h('p', null, 'Noch keine Einkaufsliste. Lege eine an – sie erscheint nach dem nächsten Abgleich auch in der App.'),
        h('div', null, knopf('Einkaufsliste anlegen', 'primaer', () => listeBearbeiten(null), 'plus')));
    }
    const liste = aktuelleListe();
    const eintraege = aktiv('list_items').filter((i) => i.listId === liste.id);
    const offen = eintraege.filter((i) => !i.checked);
    const gekauft = eintraege.filter((i) => i.checked).sort((a, b) => (b.checkedAt || 0) - (a.checkedAt || 0));
    const karte = bekannteArtikel();

    const { zeile, input } = eingabefeld('plus', {
      value: S.einkauf.text, 'data-fokus': 'einkauf', placeholder: 'Ich brauche folgendes', 'aria-label': 'Ich brauche folgendes: Artikel eingeben', enterkeyhint: 'done',
    });
    const sortiere = (an) => { S.einkauf.nachKategorie = an; merke('nachKategorie', an ? '1' : ''); zeichne(true); };
    setzeKopf({
      titel: h('button', {
        type: 'button', class: 'listenwahl', 'aria-haspopup': 'menu', 'aria-label': `Liste wählen, aktuell ${liste.name}`,
        onclick: (ev) => menue(ev.currentTarget, [
          ...alle.map((l) => ({ text: l.store ? `${l.name} · ${l.store}` : l.name, gewaehlt: l.id === liste.id, aktion: () => oeffne(() => { waehleListe(l.id); S.einkauf.text = ''; }) })),
          '-',
          { text: 'Neue Liste …', aktion: () => listeBearbeiten(null) },
        ]),
      }, h('span', { style: { minWidth: '0' } }, h('span', { class: 'name' }, liste.name), liste.store ? h('span', { class: 'laden' }, liste.store) : null), icon('runter')),
      knoepfe: [
        symbolknopf(S.einkauf.bearbeiten ? 'haken' : 'bearbeiten', S.einkauf.bearbeiten ? 'Bearbeiten beenden' : 'Einträge bearbeiten (Antippen öffnet den Eintrag)',
          () => { S.einkauf.bearbeiten = !S.einkauf.bearbeiten; zeichne(true); }, false, { 'aria-pressed': String(S.einkauf.bearbeiten) }),
        symbolknopf('plus', 'Artikel hinzufügen', () => { const f = document.querySelector('[data-fokus="einkauf"]'); if (f) f.focus(); }),
      ],
      mehr: [
        { text: 'Liste bearbeiten …', aktion: () => listeBearbeiten(liste) },
        '-',
        { text: 'Sortierung: Weg durch den Laden', gewaehlt: !S.einkauf.nachKategorie, aktion: () => sortiere(false) },
        { text: 'Sortierung: mit Kategorien', gewaehlt: S.einkauf.nachKategorie, aktion: () => sortiere(true) },
        '-',
        { text: 'Gekaufte entfernen', aktion: () => gekaufteEntfernen(liste) },
      ],
    });

    // Vorschläge beim Tippen, über der Liste wie in der App
    const vorschlagOrt = h('div', { 'aria-live': 'polite' });
    const fertig = (name, menge, vorlage) => {
      S.einkauf.text = '';
      input.value = '';
      zeigeVorschlaege();
      tu(async () => { await artikelHinzufuegen(liste, name, menge, vorlage); }).then(() => {
        const neu = document.querySelector('[data-fokus="einkauf"]');
        if (neu) neu.focus({ preventScroll: true });
      });
    };
    function zeigeVorschlaege() {
      const z = zerlegeEingabe(S.einkauf.text);
      if (!z.name) { vorschlagOrt.replaceChildren(); return; }
      const treffer = sucheArtikel(karte, z.name);
      const kacheln = [];
      if (!treffer.some((a) => norm(a.name) === norm(z.name))) {
        kacheln.push(zettel({ tag: 'button', type: 'button', class: 'kachel', 'aria-label': `„${z.name}“ neu hinzufügen`, onclick: () => fertig(z.name, z.menge, null) },
          kachelInhalt(h('span', { class: 'plus' }, icon('plus')), z.name, z.menge || 'neu')));
      }
      for (const a of treffer) {
        const drauf = offen.some((i) => norm(i.name) === norm(a.name));
        kacheln.push(zettel({
          tag: 'button', type: 'button', papier: 'grau', class: 'kachel',
          'aria-label': `${a.name} hinzufügen${drauf ? ' (steht schon auf der Liste)' : ''}`, onclick: () => fertig(a.name, z.menge, a),
        }, kachelInhalt(a.symbol || kategorieSymbol(a.category), a.name, z.menge || (drauf ? 'steht drauf' : ''))));
      }
      vorschlagOrt.replaceChildren(gruppenTitel('Vorschläge'), bogen('vorschlag', 'kachelraster', kacheln), h('hr', { class: 'trenner' }));
    }
    input.addEventListener('input', () => {
      const vorher = S.einkauf.text;
      S.einkauf.text = input.value;
      zeigeVorschlaege();
      if (!vorher && input.value) window.scrollTo(0, 0);
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        const z = zerlegeEingabe(input.value);
        if (z.name) fertig(z.name, z.menge, karte.get(norm(z.name)) || null);
      } else if (ev.key === 'Escape' && input.value) {
        ev.preventDefault(); S.einkauf.text = ''; input.value = ''; zeigeVorschlaege();
      }
    });
    zeile.append(symbolknopf('haken', 'Hinzufügen', () => {
      const z = zerlegeEingabe(input.value);
      if (z.name) fertig(z.name, z.menge, karte.get(norm(z.name)) || null); else input.focus();
    }));
    zeigeVorschlaege();

    // Offene Einträge in der Reihenfolge der Kategorien; Überschriften nur auf Wunsch (Vorgabe der App: ein Zettel).
    const inKategorie = (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.name).localeCompare(String(b.name), 'de');
    const kat = (e) => einordnung(e).category;
    const sortiert = offen.slice().sort((a, b) => kategorieRang(kat(a)) - kategorieRang(kat(b)) || kat(a).localeCompare(kat(b), 'de') || inKategorie(a, b));
    const alsKachel = (e) => kachel(e, 'offen', () => hake(e, true), () => artikelBearbeiten(e));
    const teile = [];
    if (!offen.length) {
      teile.push(h('p', { class: 'leer' }, gekauft.length ? 'Alles erledigt. Unten eintragen, was du brauchst.' : 'Die Liste ist leer. Unten eintragen, was du brauchst.'));
    } else if (S.einkauf.nachKategorie) {
      for (const k of new Set(sortiert.map(kat))) teile.push(gruppenTitel(k), bogen('k-' + k, 'kachelraster', sortiert.filter((e) => kat(e) === k).map(alsKachel)));
    } else {
      teile.push(bogen('offen', 'kachelraster', sortiert.map(alsKachel)));
    }
    if (gekauft.length) {
      const zeigen = S.einkauf.alleGekauft ? gekauft : gekauft.slice(0, GEKAUFT_KURZ);
      teile.push(gruppenTitel('Zuletzt gekauft'), bogen('gekauft', 'kachelraster', zeigen.map((e) => kachel(e, 'gekauft', () => hake(e, false), () => artikelBearbeiten(e)))));
      if (gekauft.length > GEKAUFT_KURZ) {
        teile.push(h('div', { style: { marginTop: '6px' } }, knopf(S.einkauf.alleGekauft ? 'Weniger zeigen' : `Alle ${gekauft.length} zeigen`, 'text', () => { S.einkauf.alleGekauft = !S.einkauf.alleGekauft; zeichne(true); })));
      }
    }
    return h('div', null,
      S.einkauf.bearbeiten ? h('p', { class: 'erklaerung' }, 'Bearbeiten ist an: Antippen öffnet den Eintrag.') : null,
      vorschlagOrt, teile, h('div', { class: 'vor-eingabe' }), unten(zeile));
  };

  // ---------------------------------------------------------------------------------------------
  // Aufgaben
  // ---------------------------------------------------------------------------------------------

  const WIEDERHOLUNG = [['', 'Keine'], ['DAILY', 'Täglich'], ['WEEKLY', 'Wöchentlich'], ['MONTHLY', 'Monatlich']];
  const wiederholungText = (r) => ({ DAILY: 'täglich', WEEKLY: 'wöchentlich', MONTHLY: 'monatlich' }[r] || '');

  /** Wie de.facendia.core.Aufgaben.schritt: Tage, Wochen, Monate in örtlicher Zeit; 31. → Monatsende. */
  function schritt(ms, wiederholung, n) {
    const d = new Date(ms);
    if (wiederholung === 'DAILY') d.setDate(d.getDate() + n);
    else if (wiederholung === 'WEEKLY') d.setDate(d.getDate() + 7 * n);
    else {
      const tag = d.getDate();
      d.setDate(1);
      d.setMonth(d.getMonth() + n);
      const letzter = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(tag, letzter));
    }
    return d.getTime();
  }
  /** Wie de.facendia.core.Aufgaben.naechsterTermin: erster Termin der Folge-Aufgabe, der nicht vor heute liegt. */
  function naechsterTermin(dueAt, remindAt, wiederholung, jetzt) {
    if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(wiederholung)) return null;
    const heute = tagesbeginn(jetzt);
    const basis = dueAt != null ? dueAt : remindAt != null ? remindAt : heute;
    let n = 1;
    while (tagesbeginn(schritt(basis, wiederholung, n)) < heute && n < 100000) n++;
    if (dueAt == null && remindAt == null) return { dueAt: schritt(basis, wiederholung, n), remindAt: null };
    return {
      dueAt: dueAt != null ? schritt(dueAt, wiederholung, n) : null,
      remindAt: remindAt != null ? schritt(remindAt, wiederholung, n) : null,
    };
  }

  async function aufgabeAbhaken(t) {
    const jetzt = Date.now();
    const aenderungen = [{ tabelle: 'todos', id: t.id, felder: { done: true, doneAt: jetzt } }];
    const termin = naechsterTermin(t.dueAt == null ? null : t.dueAt, t.remindAt == null ? null : t.remindAt, t.repeat || '', jetzt);
    if (termin) {
      // Kennung wie in der App (Aufgaben.folgeId), damit App und Web dieselbe Folge-Aufgabe erzeugen.
      const folgeId = uuidAusName(`facendia-todo|${t.id}|${termin.dueAt == null ? 'null' : termin.dueAt}|${termin.remindAt == null ? 'null' : termin.remindAt}`);
      if (!finde('todos', folgeId)) {
        aenderungen.push({ tabelle: 'todos', id: folgeId, felder: {
          title: t.title, note: t.note || '', dueAt: termin.dueAt, remindAt: termin.remindAt, repeat: t.repeat, done: false, doneAt: null, listItemId: null,
        } });
      }
    }
    await speichereAlle(aenderungen);
    if (aenderungen.length > 1) meldung(`Nächster Termin: ${msDatum(termin.dueAt != null ? termin.dueAt : termin.remindAt)}`);
  }

  function faelligText(ms) {
    const heute = tagesbeginn(Date.now());
    const tag = tagesbeginn(ms);
    const diff = Math.round((tag - heute) / 86400000);
    if (diff === 0) return 'heute';
    if (diff === 1) return 'morgen';
    if (diff === -1) return 'gestern';
    return msDatum(ms);
  }

  function aufgabeBearbeiten(t) {
    const titel = h('input', { type: 'text', value: t ? t.title : '', required: true, autocomplete: 'off' });
    const notiz = h('textarea', { rows: '3', value: t ? t.note || '' : '' });
    const faellig = h('input', { type: 'date', value: t && t.dueAt != null ? isoTag(new Date(t.dueAt)) : '' });
    const wdh = auswahl(WIEDERHOLUNG, t ? t.repeat || '' : '');
    fenster({
      titel: t ? 'Aufgabe bearbeiten' : 'Neue Aufgabe',
      inhalt: h('div', { class: 'felder' },
        feld('Titel', titel),
        feld('Notiz', notiz),
        h('div', { class: 'felder zwei' }, feld('Fällig am', faellig), feld('Wiederholung', wdh)),
        t && t.remindAt != null ? h('p', { class: 'klein', style: { margin: 0 } }, `Erinnerung: ${msDatumZeit(t.remindAt)} (Erinnerungen stellst du in der App ein).`) : null,
        t && t.listItemId ? h('p', { class: 'klein', style: { margin: 0 } }, 'Mit einem Eintrag auf der Einkaufsliste verbunden.') : null),
      links: t ? {
        text: 'Löschen',
        aktion: async () => {
          if (!(await bestaetige('Aufgabe löschen?', `„${t.title}“ wird gelöscht.`))) return false;
          await loesche('todos', t.id);
        },
      } : null,
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const ti = titel.value.trim();
            if (!ti) { titel.focus(); return false; }
            let dueAt = null;
            if (faellig.value) {
              const d = ausIso(faellig.value);
              dueAt = t && t.dueAt != null && isoTag(new Date(t.dueAt)) === faellig.value ? t.dueAt : d.getTime();
            }
            const felder = { title: ti, note: notiz.value.trim(), dueAt, repeat: wdh.value };
            if (t) {
              const geaendert = {};
              for (const [k, v] of Object.entries(felder)) if ((t[k] == null ? (k === 'dueAt' ? null : '') : t[k]) !== v) geaendert[k] = v;
              if (Object.keys(geaendert).length) await speichere('todos', t.id, geaendert);
            } else {
              await speichere('todos', neueId(), { ...felder, remindAt: null, done: false, doneAt: null, listItemId: null });
            }
          },
        },
      ],
    });
  }

  const DF_TAG_KURZ = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });
  /** „heute“, „morgen“, „gestern“ oder „Sa., 14. Nov.“ (anderes Jahr: mit Datum). */
  function tagKurz(ms) {
    const text = faelligText(ms);
    if (text === 'heute' || text === 'morgen' || text === 'gestern') return text;
    return new Date(ms).getFullYear() === new Date().getFullYear() ? DF_TAG_KURZ.format(new Date(ms)) : text;
  }

  function aufgabeZeile(t) {
    const meta = [];
    if (t.dueAt != null) meta.push('Fällig ' + tagKurz(t.dueAt));
    if (t.remindAt != null && !t.done) meta.push(`🔔 ${tagKurz(t.remindAt)}, ${DF_ZEIT.format(new Date(t.remindAt))} Uhr`);
    if (t.repeat) meta.push('↻ ' + wiederholungText(t.repeat));
    if (t.done && t.doneAt) meta.push('erledigt ' + tagKurz(t.doneAt));
    const notiz = t.note ? String(t.note).split('\n').find((x) => x.trim()) : '';
    const eintrag = t.listItemId ? finde('list_items', t.listItemId) : null;
    const liste = eintrag && !eintrag.deleted ? finde('shopping_lists', eintrag.listId) : null;
    return zettel({ tag: 'li', papier: t.done ? 'grau' : null, class: 'streifen aufgabe' + (t.done ? ' erledigt' : '') },
      h('button', {
        type: 'button', class: 'haken', role: 'checkbox', 'aria-checked': String(!!t.done),
        'aria-label': `${t.title}: ${t.done ? 'wieder öffnen' : 'abhaken'}`,
        onclick: () => tu(() => (t.done ? speichere('todos', t.id, { done: false, doneAt: null }) : aufgabeAbhaken(t))),
      }, h('span', { class: 'kasten' }, t.done ? icon('haken') : null)),
      h('button', { type: 'button', class: 'zum-bearbeiten', onclick: () => aufgabeBearbeiten(t), 'aria-label': `${t.title} bearbeiten` },
        h('span', { class: 'haupt hand' }, t.title),
        meta.length ? h('span', { class: 'neben' }, meta.join(' · ')) : null,
        notiz ? h('span', { class: 'neben' }, notiz) : null,
        liste ? h('span', { class: 'neben verbunden' }, eintrag.checked ? `🛒 Eingekauft (Liste „${liste.name}“)` : `🛒 Steht auf „${liste.name}“`) : null));
  }

  ANSICHTEN.todo = function () {
    const alle = aktiv('todos');
    const offen = alle.filter((t) => !t.done).sort((a, b) => {
      const da = a.dueAt == null ? Infinity : a.dueAt;
      const db = b.dueAt == null ? Infinity : b.dueAt;
      return (da === db ? 0 : da - db) || String(a.title).localeCompare(String(b.title), 'de');
    });
    const erledigt = alle.filter((t) => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    setzeKopf({ titel: 'Aufgaben', knoepfe: [symbolknopf('plus', 'Neue Aufgabe mit Termin', () => aufgabeBearbeiten(null))] });

    const { zeile, input } = eingabefeld('plus', { value: S.todo.text, 'data-fokus': 'todo', placeholder: 'Ich muss noch …', 'aria-label': 'Ich muss noch: neue Aufgabe', enterkeyhint: 'done' });
    const anlegen = () => {
      const ti = input.value.trim();
      if (!ti) { input.focus(); return; }
      S.todo.text = '';
      input.value = '';
      tu(() => speichere('todos', neueId(), { title: ti, note: '', dueAt: null, remindAt: null, repeat: '', done: false, doneAt: null, listItemId: null }));
    };
    input.addEventListener('input', () => { S.todo.text = input.value; });
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); anlegen(); } });
    zeile.append(symbolknopf('haken', 'Aufgabe anlegen', anlegen));

    const heute = tagesbeginn(Date.now());
    const gruppeVon = (t) => (t.dueAt == null ? 'Ohne Termin' : tagesbeginn(t.dueAt) < heute ? 'Überfällig' : tagesbeginn(t.dueAt) === heute ? 'Heute' : 'Später');
    const teile = [];
    if (!offen.length) teile.push(h('p', { class: 'leer' }, 'Keine offenen Aufgaben. Unten eintragen und bestätigen – Termin und Wiederholung gibt es nach einem Tipp auf die Aufgabe.'));
    for (const g of ['Überfällig', 'Heute', 'Später', 'Ohne Termin']) {
      const teil = offen.filter((t) => gruppeVon(t) === g);
      if (teil.length) teile.push(gruppenTitel(g), bogen('t-' + g, null, teil.map(aufgabeZeile), 'ul'));
    }
    if (erledigt.length) {
      teile.push(h('button', {
        type: 'button', class: 'abschnitt-knopf', 'aria-expanded': String(S.todo.erledigteOffen),
        onclick: () => { S.todo.erledigteOffen = !S.todo.erledigteOffen; zeichne(true); },
      }, icon(S.todo.erledigteOffen ? 'einklappen' : 'ausklappen'), `Erledigt (${erledigt.length})`));
      if (S.todo.erledigteOffen) {
        const zeigen = S.todo.alle ? erledigt : erledigt.slice(0, 20);
        teile.push(bogen('erledigt', null, zeigen.map(aufgabeZeile), 'ul'));
        if (erledigt.length > zeigen.length) teile.push(h('div', null, knopf(`Alle ${erledigt.length} zeigen`, 'text', () => { S.todo.alle = true; zeichne(true); })));
      }
    }
    return h('div', { class: 'schmal' }, teile, h('div', { class: 'vor-eingabe' }), unten(zeile));
  };

  // ---------------------------------------------------------------------------------------------
  // Rezepte (Zutatenzeilen wie de.facendia.core.ZutatParser)
  // ---------------------------------------------------------------------------------------------

  const Zutat = (function () {
    const BRUCH = { '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
    const B = '[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]';
    const ZAHL = new RegExp(`^(?:(\\d+)\\s*(${B})|(\\d+)\\s+(\\d+)\\s*/\\s*(\\d+)|(\\d+)\\s*/\\s*(\\d+)|(${B})|(\\d+(?:[.,]\\d+)?))`);
    const BEREICH = /^\s*(?:[-–—]\s*|bis\s+)/;
    const WORTZAHL = /^(ein|eine|einen|einem|einer|halbe|halber|halbes|halben|zwei|drei|vier|fünf|sechs)\s+/i;
    const HALB = /^(?:halbe|halber|halbes|halben)\s+/i;
    const VORSATZ = /^(?:ca\.\s*|(?:ca|circa|etwa|ungefähr|rund|mind\.?|mindestens|je)\s+)/i;
    const UNBESTIMMT = /^(?:etwas|ein wenig|ein bisschen|wenig|einige|ein paar|evtl\.?|eventuell|optional:?)\s+/i;
    const AUFZAEHLUNG = /^[-–•*·]\s+/;
    const KLAMMER = /\([^)]*\)/g;
    const HINTEN = /^(\D+?)[\s:]+(\d+(?:[.,]\d+)?)\s*(\p{L}+\.?)$/u;
    const EINHEITEN = {};
    const e = (k, ...andere) => { EINHEITEN[k.toLowerCase().replace(/\.+$/, '')] = k; for (const a of andere) EINHEITEN[a] = k; };
    e('g', 'gr', 'gramm'); e('kg', 'kilo', 'kilogramm'); e('mg', 'milligramm'); e('ml', 'milliliter'); e('cl'); e('dl');
    e('l', 'liter', 'ltr'); e('EL', 'esslöffel', 'eßlöffel', 'essl'); e('TL', 'teelöffel', 'teel');
    e('Stück', 'stücke', 'stk', 'stck', 'st'); e('Prise', 'prisen'); e('Bund', 'bunde'); e('Dose', 'dosen');
    e('Packung', 'packungen', 'pck', 'pckg', 'pkg', 'pack'); e('Päckchen', 'pkt'); e('Becher'); e('Tasse', 'tassen');
    e('Zehe', 'zehen'); e('Scheibe', 'scheiben'); e('Glas', 'gläser'); e('Flasche', 'flaschen'); e('Würfel');
    e('Blatt', 'blätter'); e('Zweig', 'zweige'); e('Stange', 'stangen'); e('Stiel', 'stiele'); e('Kopf', 'köpfe');
    e('Knolle', 'knollen'); e('Handvoll'); e('Msp.', 'messerspitze', 'messerspitzen'); e('Tropfen'); e('Spritzer');
    e('Schuss'); e('Tüte', 'tüten'); e('Beutel'); e('Tafel', 'tafeln'); e('Rolle', 'rollen'); e('Kugel', 'kugeln'); e('cm');
    const MEHRZAHL = { Prise: 'Prisen', Dose: 'Dosen', Packung: 'Packungen', Tasse: 'Tassen', Zehe: 'Zehen', Scheibe: 'Scheiben', Glas: 'Gläser', Flasche: 'Flaschen', Zweig: 'Zweige', Stange: 'Stangen', Stiel: 'Stiele', Kopf: 'Köpfe', Knolle: 'Knollen', Tüte: 'Tüten', Tafel: 'Tafeln', Rolle: 'Rollen', Kugel: 'Kugeln' };
    const BEIWOERTER = new Set(['gehäufte', 'gehäufter', 'gehäuften', 'geh', 'gestrichene', 'gestrichener', 'gestrichenen', 'gestr',
      'große', 'großer', 'großes', 'großen', 'gr', 'kleine', 'kleiner', 'kleines', 'kleinen', 'kl',
      'mittelgroße', 'mittelgroßer', 'mittelgroßes', 'mittlere', 'mittlerer', 'mittleres',
      'volle', 'voller', 'gute', 'guter', 'knappe', 'knapper', 'dicke', 'dicken', 'dünne', 'dünnen']);
    const schluessel = (w) => w.toLowerCase().replace('(n)', '').replace('(en)', '').replace('(e)', '').replace('/n', '').replace(/[.:]+$/, '');
    const einheit = (w) => EINHEITEN[schluessel(w.trim())] || null;
    function einzelZahl(text) {
      const m = ZAHL.exec(text);
      if (!m) return null;
      let wert;
      if (m[1]) wert = Number(m[1]) + BRUCH[m[2]];
      else if (m[3]) { const n = Number(m[5]); if (!n) return null; wert = Number(m[3]) + Number(m[4]) / n; }
      else if (m[6]) { const n = Number(m[7]); if (!n) return null; wert = Number(m[6]) / n; }
      else if (m[8]) wert = BRUCH[m[8]];
      else wert = Number(m[9].replace(',', '.'));
      return [wert, m[0].length];
    }
    function leseMenge(text) {
      const erste = einzelZahl(text);
      if (!erste) {
        const w = WORTZAHL.exec(text);
        if (!w) return null;
        let wert = { zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, halbe: 0.5, halber: 0.5, halbes: 0.5, halben: 0.5 }[w[1].toLowerCase()] || 1;
        let laenge = w[0].length;
        if (wert === 1) { const hb = HALB.exec(text.slice(laenge)); if (hb) { wert = 0.5; laenge += hb[0].length; } }
        return [wert, laenge];
      }
      let [wert, laenge] = erste;
      const b = BEREICH.exec(text.slice(laenge));
      if (b) {
        const zweite = einzelZahl(text.slice(laenge + b[0].length));
        if (zweite) { wert = Math.max(wert, zweite[0]); laenge += b[0].length + zweite[1]; }
      }
      return [wert, laenge];
    }
    const normalisiere = (z) => z.replace(/[   ]/g, ' ').replace(/⁄/g, '/').trim().replace(AUFZAEHLUNG, '').replace(/\s+/g, ' ');
    const istGross = (c) => c !== c.toLowerCase() && c === c.toUpperCase();
    function saeubereName(roh) {
      let n = roh.replace(KLAMMER, ' ');
      const komma = n.indexOf(',');
      if (komma > 0) {
        const danach = n.slice(komma + 1).trimStart();
        if (!danach || !istGross(danach[0])) n = n.slice(0, komma);
      }
      n = n.replace(/\s+/g, ' ').trim().replace(/^[:;.,-]+|[:;.,-]+$/g, '').trim();
      return n || roh.trim();
    }
    function teile3(text) {
      const a = text.indexOf(' ');
      if (a < 0) return [text];
      const b = text.indexOf(' ', a + 1);
      if (b < 0) return [text.slice(0, a), text.slice(a + 1)];
      return [text.slice(0, a), text.slice(a + 1, b), text.slice(b + 1)];
    }
    function leseEinheit(rest) {
      const w = teile3(rest);
      if (w.length >= 3 && BEIWOERTER.has(schluessel(w[0]))) { const u = einheit(w[1]); if (u) return [u, w[2]]; }
      if (w.length >= 2) { const u = einheit(w[0]); if (u) return [u, rest.slice(w[0].length).trimStart()]; }
      return null;
    }
    function parse(zeile) {
      let t = normalisiere(zeile);
      if (!t) return { amount: null, unit: '', name: '' };
      t = t.replace(VORSATZ, '');
      let amount = null;
      let rest = t;
      const u0 = UNBESTIMMT.exec(t);
      if (u0) rest = t.slice(u0[0].length);
      else {
        const m = leseMenge(t);
        if (m) { amount = m[0]; rest = t.slice(m[1]).trimStart(); }
      }
      if (!rest) return { amount: null, unit: '', name: t };
      let unit = '';
      const eh = leseEinheit(rest);
      if (eh) { unit = eh[0]; rest = eh[1]; }
      if (amount == null && !unit) {
        const m = HINTEN.exec(rest);
        if (m) { const u = einheit(m[3]); if (u) return { amount: Number(m[2].replace(',', '.')), unit: u, name: saeubereName(m[1]) }; }
      }
      return { amount, unit, name: saeubereName(rest) };
    }
    /** "300 g", "1,5 kg", "2 Dosen", "3" – wie de.facendia.core.Mengen.text. */
    function mengeText(amount, unit) {
      let a = amount, u = unit || '';
      if (u === 'g' && a >= 1000) { a /= 1000; u = 'kg'; } else if (u === 'ml' && a >= 1000) { a /= 1000; u = 'l'; }
      const z = zahl(a, (u === 'g' || u === 'ml') && a >= 10 ? 0 : 2);
      const e2 = a > 1 ? (MEHRZAHL[u] || u) : u;
      return e2 ? `${z} ${e2}` : z;
    }
    // Mengen zusammenrechnen wie de.facendia.core.Einkaufssammlung.
    function basis(amount, unit) {
      switch (unit) {
        case 'kg': return ['g', amount * 1000];
        case 'mg': return ['g', amount / 1000];
        case 'l': return ['ml', amount * 1000];
        case 'dl': return ['ml', amount * 100];
        case 'cl': return ['ml', amount * 10];
        case 'Stück': return ['', amount];
        default: return [unit || '', amount];
      }
    }
    const plus = (mengen, amount, unit) => { const [u, w] = basis(amount, unit); mengen.set(u, (mengen.get(u) || 0) + w); };
    const mengenText = (mengen) => Array.from(mengen, ([u, w]) => mengeText(w, u)).join(' + ');
    function leseMengen(text) {
      const mengen = new Map();
      for (const teil of text.split('+')) {
        const t = teil.trim();
        const m = leseMenge(t);
        if (!m) return null;
        const rest = t.slice(m[1]).trim();
        const u = rest ? einheit(rest) : '';
        if (u == null) return null;
        plus(mengen, m[0], u);
      }
      return mengen;
    }
    /** "200 g" + "300 g" → "500 g"; nicht lesbare Mengen stehen mit „+“ nebeneinander. */
    function ergaenze(vorhanden, neu) {
      const a = String(vorhanden || '').trim(), b = String(neu || '').trim();
      if (!a || !b) return a || b;
      const ma = leseMengen(a), mb = leseMengen(b);
      if (!ma || !mb) return `${a} + ${b}`;
      for (const [u, w] of mb) ma.set(u, (ma.get(u) || 0) + w);
      return mengenText(ma);
    }
    return { parse, mengeText, plus, mengenText, ergaenze };
  })();

  function zutatenVon(rezeptId) {
    return aktiv('recipe_ingredients').filter((z) => z.recipeId === rezeptId).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  }

  function sichereUrl(text) {
    try {
      const u = new URL(String(text || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
    } catch (e) { return null; }
  }

  /** Speichert Rezept und Zutaten wie speichereRezept in der App: gleiche Zeilen bleiben, entfallene werden gelöscht. */
  async function speichereRezept(alt, felder, zeilen) {
    const id = alt ? alt.id : neueId();
    const aenderungen = [];
    if (alt) {
      const geaendert = {};
      for (const [k, v] of Object.entries(felder)) if ((alt[k] == null ? null : alt[k]) !== v) geaendert[k] = v;
      if (Object.keys(geaendert).length) aenderungen.push({ tabelle: 'recipes', id, felder: geaendert });
    } else {
      aenderungen.push({ tabelle: 'recipes', id, felder });
    }
    const uebrig = alt ? zutatenVon(id) : [];
    const sauber = zeilen.map((z) => z.trim()).filter(Boolean);
    sauber.forEach((zeile, i) => {
      const j = uebrig.findIndex((z) => z.text === zeile);
      if (j >= 0) {
        const z = uebrig.splice(j, 1)[0];
        if ((z.sortOrder || 0) !== i) aenderungen.push({ tabelle: 'recipe_ingredients', id: z.id, felder: { sortOrder: i } });
      } else {
        const t = Zutat.parse(zeile);
        aenderungen.push({ tabelle: 'recipe_ingredients', id: neueId(), felder: {
          recipeId: id, text: zeile, amount: t.amount, unit: t.unit, name: t.name, foodId: null, grams: null, sortOrder: i,
        } });
      }
    });
    for (const z of uebrig) aenderungen.push({ tabelle: 'recipe_ingredients', id: z.id, weg: true });
    await speichereAlle(aenderungen);
    return id;
  }

  function rezeptBearbeiten(r) {
    const titel = h('input', { type: 'text', value: r ? r.title : '', required: true, autocomplete: 'off' });
    const portionen = h('input', { type: 'text', inputmode: 'decimal', value: r ? zahl(r.servings, 2) : '2' });
    const minuten = h('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', value: r && r.totalMinutes != null ? String(r.totalMinutes) : '' });
    const quelle = h('input', { type: 'url', value: r ? r.sourceUrl || '' : '', placeholder: 'https://…', autocomplete: 'off' });
    const zutaten = h('textarea', { rows: '8', value: r ? zutatenVon(r.id).map((z) => z.text).join('\n') : '', placeholder: '200 g Haferflocken\n1 Apfel\n…' });
    const zubereitung = h('textarea', { rows: '8', value: r ? r.instructions || '' : '' });
    const notizen = h('textarea', { rows: '3', value: r ? r.notes || '' : '' });
    fenster({
      titel: r ? 'Rezept bearbeiten' : 'Neues Rezept',
      inhalt: h('div', { class: 'felder' },
        feld('Titel', titel),
        h('div', { class: 'felder zwei' }, feld('Portionen', portionen), feld('Zeit in Minuten', minuten)),
        feld('Quelle (Adresse)', quelle),
        feld('Zutaten – eine je Zeile', zutaten),
        feld('Zubereitung', zubereitung),
        feld('Notizen', notizen)),
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const ti = titel.value.trim();
            if (!ti) { titel.focus(); return false; }
            const p = leseZahl(portionen.value);
            if (p == null || p <= 0) { meldung('Bitte die Portionen als Zahl angeben.', true); portionen.focus(); return false; }
            const min = minuten.value.trim() ? Math.max(0, Math.round(Number(minuten.value))) : null;
            const id = await speichereRezept(r, {
              title: ti, servings: p, totalMinutes: Number.isFinite(min) ? min : null, sourceUrl: quelle.value.trim(),
              instructions: zubereitung.value.trim(), notes: notizen.value.trim(),
            }, zutaten.value.split('\n'));
            S.rezepte.id = id;
          },
        },
      ],
    });
  }

  async function rezeptLoeschen(r) {
    const geplant = aktiv('meal_plan').filter((m) => m.recipeId === r.id).length;
    const planText = geplant
      ? ` ${geplant === 1 ? 'Ein Eintrag' : geplant + ' Einträge'} im Essensplan ${geplant === 1 ? 'bleibt' : 'bleiben'} stehen und ${geplant === 1 ? 'zeigt' : 'zeigen'} dann „Rezept (nicht mehr vorhanden)“.`
      : '';
    if (!(await bestaetige('Rezept löschen?', `„${r.title}“ wird mit seinen Zutaten aus dem Rezeptbuch entfernt.${planText}`))) return;
    await tu(async () => {
      // Die Zutaten markiert der Dienst mit (seit 0.6.0); Plan-Einträge mit diesem Rezept bleiben stehen.
      await loesche('recipes', r.id);
      entferneKinderLokal('recipe_ingredients', 'recipeId', r.id);
      S.rezepte.id = null;
    });
  }

  /**
   * Zutaten mehrerer Mahlzeiten zu Posten zusammenfassen: [{ name, zutaten, faktor, recipeId, datum }] →
   * [{ name, menge, recipeId, datum }]. Eine Mahlzeit ohne Zutaten kommt selbst auf die Liste.
   */
  function sammlePosten(mahlzeiten) {
    const posten = new Map();
    for (const m of mahlzeiten) {
      const mitName = m.zutaten.filter((z) => (z.name || z.text || '').trim());
      const zeilen = mitName.length ? mitName.map((z) => [(z.name || z.text).trim(), z.amount, z.unit || '', m.faktor]) : [[m.name.trim(), 1, '', 1]];
      for (const [name, amount, unit, faktor] of zeilen) {
        if (!name) continue;
        const k = name.toLowerCase();
        if (!posten.has(k)) posten.set(k, { name: name[0].toUpperCase() + name.slice(1), mengen: new Map(), recipeId: m.recipeId || null, datum: null });
        const p = posten.get(k);
        if (m.datum && (!p.datum || m.datum < p.datum)) p.datum = m.datum; // bis zum ersten Kochtag muss es da sein
        if (amount > 0) Zutat.plus(p.mengen, amount * faktor, unit);
      }
    }
    return Array.from(posten.values(), (p) => ({ name: p.name, menge: Zutat.mengenText(p.mengen), recipeId: p.recipeId, datum: p.datum }))
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }

  /**
   * Schreibt Posten auf eine Liste. Steht der Artikel dort offen, wird die Menge ergänzt; ein gekaufter wird wieder
   * geöffnet (statt doppelt angelegt), mit neuer Menge und neuem Kochtag.
   */
  async function postenAufListe(listeId, posten) {
    const karte = bekannteArtikel();
    const eintraege = aktiv('list_items').filter((i) => i.listId === listeId).map((i) => ({ ...i }));
    let sortOrder = eintraege.reduce((m, i) => Math.max(m, i.sortOrder || 0), 0);
    const aenderungen = [];
    for (const p of posten) {
      const a = findeArtikel(karte, p.name);
      const name = a ? a.name : p.name;
      const da = findeEintrag(eintraege, [name, p.name]);
      let felder;
      if (da && !da.checked) {
        felder = { quantity: Zutat.ergaenze(da.quantity, p.menge), useDate: [da.useDate, p.datum].filter(Boolean).sort()[0] || null };
      } else if (da) {
        felder = { checked: false, checkedAt: null, quantity: p.menge, note: '', useDate: p.datum || null, recipeId: p.recipeId };
      } else {
        const art = einordnung(a || { name });
        felder = {
          listId: listeId, name, quantity: p.menge, note: '', category: art.category, symbol: art.symbol,
          checked: false, checkedAt: null, sortOrder: ++sortOrder, recipeId: p.recipeId, useDate: p.datum || null,
        };
      }
      const id = da ? da.id : neueId();
      if (da) Object.assign(da, felder); else eintraege.push({ id, ...felder });
      aenderungen.push({ tabelle: 'list_items', id, felder });
    }
    await speichereAlle(aenderungen);
  }

  /** Auswahl vor dem Schreiben: Zutaten als Kacheln, Antippen wählt ab (graues Papier), was noch zu Hause ist. */
  function einkaufDialog({ titel, hinweis, baue, portionen }) {
    const alle = listen();
    if (!alle.length) { meldung('Lege zuerst unter „Einkauf“ eine Einkaufsliste an.', true); return; }
    const liste = auswahl(alle.map((l) => [l.id, l.name]), (aktuelleListe() || alle[0]).id);
    const eingabe = portionen == null ? null : h('input', { type: 'text', inputmode: 'decimal', value: zahl(portionen, 2) });
    const kochtag = portionen == null ? null : h('input', { type: 'date' });
    const bekannte = bekannteArtikel();
    const abgewaehlt = new Set();
    let posten = [];
    const raster = bogen('zutaten-wahl', 'kachelraster', []);
    const zeige = () => {
      const p = eingabe ? leseZahl(eingabe.value) : null;
      posten = baue(p && p > 0 ? p : portionen);
      raster.replaceChildren(...posten.map((x) => {
        const weg = abgewaehlt.has(x.name);
        const el = zettel({
          tag: 'button', type: 'button', papier: weg ? 'grau' : null, class: 'kachel kompakt' + (weg ? ' ab' : ''), role: 'checkbox', 'aria-checked': String(!weg),
          'aria-label': `${x.name} ${x.menge}`.trim(),
          onclick: () => {
            const ab = !abgewaehlt.has(x.name);
            if (ab) abgewaehlt.add(x.name); else abgewaehlt.delete(x.name);
            el.classList.toggle('grau', ab);
            el.classList.toggle('ab', ab);
            el.setAttribute('aria-checked', String(!ab));
          },
        }, kachelInhalt(einordnung(findeArtikel(bekannte, x.name) || { name: x.name }).symbol, x.name, x.menge, x.datum ? kochtagKurz(x.datum) : null));
        return el;
      }));
    };
    if (eingabe) eingabe.addEventListener('input', zeige);
    zeige();
    fenster({
      titel,
      inhalt: h('div', { class: 'felder' },
        eingabe ? h('div', { class: 'felder zwei' }, feld('Liste', liste), feld('Für Portionen', eingabe)) : feld('Liste', liste),
        kochtag ? feld('Zum Kochen am (freiwillig)', kochtag) : null,
        h('p', { class: 'klein', style: { margin: 0 } }, hinweis), raster),
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Übernehmen', primaer: true,
          aktion: async () => {
            const rest = posten.filter((p) => !abgewaehlt.has(p.name)).map((p) => ({ ...p, datum: p.datum || (kochtag && kochtag.value) || null }));
            if (!rest.length) { meldung('Alles abgewählt – nichts übernommen.'); return; }
            await postenAufListe(liste.value, rest);
            const l = alle.find((x) => x.id === liste.value);
            meldung(`${rest.length} ${rest.length === 1 ? 'Artikel' : 'Artikel'} auf „${l ? l.name : 'die Liste'}“ übernommen.`);
          },
        },
      ],
    });
  }

  function aufListeDialog(r, portionen) {
    const zutaten = zutatenVon(r.id);
    if (!zutaten.length) { meldung('Das Rezept hat keine Zutaten.'); return; }
    einkaufDialog({
      titel: 'Zutaten auf die Einkaufsliste', hinweis: 'Antippen wählt ab, was du noch zu Hause hast.', portionen: portionen || r.servings || 2,
      baue: (p) => sammlePosten([{ name: r.title, zutaten, faktor: r.servings > 0 ? p / r.servings : 1, recipeId: r.id, datum: null }]),
    });
  }

  /** Geplante Mahlzeiten (Plan-Einträge) auf die Einkaufsliste, mit Kochtag aus dem Plan. */
  function planEinkaufDialog(eintraege, titel) {
    const mahlzeiten = eintraege.map((e) => {
      const r = e.recipeId ? finde('recipes', e.recipeId) : null;
      if (e.recipeId && !r) return null;
      return { name: r ? r.title : e.text || '', zutaten: r ? zutatenVon(r.id) : [], faktor: r && r.servings > 0 && e.servings > 0 ? e.servings / r.servings : 1, recipeId: e.recipeId, datum: e.date };
    }).filter((m) => m && (m.name.trim() || m.zutaten.length));
    if (!mahlzeiten.length) { meldung('Ab heute ist in dieser Woche nichts geplant.'); return; }
    einkaufDialog({
      titel, portionen: null, baue: () => sammlePosten(mahlzeiten),
      hinweis: `${mahlzeiten.length === 1 ? 'Eine Mahlzeit' : mahlzeiten.length + ' Mahlzeiten'}, gleiche Zutaten zusammengerechnet. Antippen wählt ab, was du noch zu Hause hast.`,
    });
  }

  /** „4 Portionen · 20 Min. · chefkoch.de“ */
  function rezeptUnterzeile(r) {
    const teile = [];
    if (r.servings != null) teile.push(`${zahl(r.servings, 2)} ${r.servings === 1 ? 'Portion' : 'Portionen'}`);
    if (r.totalMinutes != null) teile.push(`${r.totalMinutes} Min.`);
    const url = sichereUrl(r.sourceUrl);
    if (url) teile.push(url.hostname.replace(/^www\./, ''));
    return teile.join(' · ');
  }

  function rezeptDetail(r) {
    const zutaten = zutatenVon(r.id);
    const url = sichereUrl(r.sourceUrl);
    const geplant = aktiv('meal_plan').filter((m) => m.recipeId === r.id && m.date >= heuteIso()).sort((a, b) => a.date.localeCompare(b.date));
    setzeKopf({
      titel: r.title,
      zurueck,
      knoepfe: [symbolknopf('bearbeiten', 'Rezept bearbeiten', () => rezeptBearbeiten(r))],
      mehr: [{ text: 'Rezept löschen …', aktion: () => rezeptLoeschen(r) }],
    });
    return h('div', null,
      h('p', { class: 'erklaerung' }, rezeptUnterzeile(r), url ? [' · ', h('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, 'Quelle öffnen')] : r.sourceUrl ? ' · Quelle: ' + r.sourceUrl : null),
      h('div', { class: 'rezept-raster' },
        zettel({ tag: 'section', gruppe: 'zutaten-' + r.id },
          h('h2', null, 'Zutaten'),
          zutaten.length ? h('ul', { class: 'zutaten' }, zutaten.map((z) => h('li', null, z.text))) : h('p', { class: 'klein' }, 'Keine Zutaten eingetragen.'),
          h('div', { style: { margin: '14px 0 4px' } }, knopf('Zur Einkaufsliste hinzufügen', 'tonal', () => aufListeDialog(r), 'einkauf'))),
        h('div', null,
          zettel({ tag: 'section', gruppe: 'zubereitung-' + r.id }, h('h2', null, 'Zubereitung'),
            r.instructions ? h('div', { class: 'vorwrap' }, r.instructions) : h('p', { class: 'klein' }, 'Keine Zubereitung eingetragen.')),
          r.notes ? zettel({ tag: 'section', papier: 'grau', class: 'abstand', gruppe: 'notizen' }, h('h2', null, 'Notizen'), h('div', { class: 'vorwrap' }, r.notes)) : null,
          geplant.length ? zettel({ tag: 'section', papier: 'grau', class: 'abstand', gruppe: 'geplant' }, h('h2', null, 'Im Essensplan'),
            h('p', { style: { margin: 0 } }, geplant.map((m) => `${DF_WOCHENTAG_KURZ.format(ausIso(m.date))} ${SLOT_NAME[m.slot] || m.slot}`).join(' · '))) : null)),
      h('div', { class: 'unten' }));
  }

  ANSICHTEN.rezepte = function () {
    if (S.rezepte.id) {
      const r = finde('recipes', S.rezepte.id);
      if (r && !r.deleted) return rezeptDetail(r);
      S.rezepte.id = null;
    }
    setzeKopf({ titel: 'Rezepte', knoepfe: [symbolknopf('plus', 'Neues Rezept', () => rezeptBearbeiten(null))] });
    const alle = aktiv('recipes').sort((a, b) => String(a.title).localeCompare(String(b.title), 'de'));
    if (!alle.length) return h('p', { class: 'leer' }, 'Noch keine Rezepte. Mit + oben rechts legst du eines an; importieren kannst du in der App.');
    const { zeile, input } = eingabefeld('suche', { type: 'search', enterkeyhint: 'search', value: S.rezepte.suche, 'data-fokus': 'rezepte', placeholder: 'Rezept oder Zutat suchen', 'aria-label': 'Rezept oder Zutat suchen' });
    const ort = h('div');
    const zutatenText = new Map();
    for (const z of aktiv('recipe_ingredients')) zutatenText.set(z.recipeId, (zutatenText.get(z.recipeId) || '') + ' ' + norm(z.text));
    function ergebnis() {
      const q = norm(S.rezepte.suche);
      const treffer = q ? alle.filter((r) => norm(r.title).includes(q) || (zutatenText.get(r.id) || '').includes(q)) : alle;
      if (!treffer.length) return h('p', { class: 'leer' }, 'Kein Rezept gefunden.');
      return bogen('rezepte', 'rezeptraster', treffer.map((r) => zettel({ tag: 'button', type: 'button', class: 'rezeptstueck', onclick: () => oeffne(() => { S.rezepte.id = r.id; }) },
        h('span', { class: 'hand passend' }, r.title), h('span', { class: 'neben' }, rezeptUnterzeile(r)))));
    }
    input.addEventListener('input', () => { S.rezepte.suche = input.value; ort.replaceChildren(ergebnis()); });
    ort.append(ergebnis());
    return h('div', null, ort, h('div', { class: 'vor-eingabe' }), unten(zeile));
  };

  // ---------------------------------------------------------------------------------------------
  // Essensplan
  // ---------------------------------------------------------------------------------------------

  const SLOTS = [['FRUEH', 'Früh'], ['MITTAG', 'Mittag'], ['ABEND', 'Abend'], ['SNACK', 'Snack']];
  const SLOT_NAME = Object.fromEntries(SLOTS);

  function montag(d) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const wt = (x.getDay() + 6) % 7;
    x.setDate(x.getDate() - wt);
    return x;
  }
  function kalenderwoche(d) {
    const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const tag = x.getUTCDay() || 7;
    x.setUTCDate(x.getUTCDate() + 4 - tag);
    const jahresbeginn = new Date(Date.UTC(x.getUTCFullYear(), 0, 1));
    return Math.ceil(((x - jahresbeginn) / 86400000 + 1) / 7);
  }
  const plusTage = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

  function planEintragBearbeiten(eintrag, datum, slot) {
    const rezepte = aktiv('recipes').sort((a, b) => String(a.title).localeCompare(String(b.title), 'de'));
    // Zeigt der Eintrag auf ein gelöschtes Rezept, bleibt die Kennung als eigene Auswahl stehen,
    // damit Speichern ohne Änderung den Eintrag nicht verändert (der Dienst löscht Plan-Einträge nicht mit).
    const verwaist = eintrag && eintrag.recipeId && !rezepte.some((r) => r.id === eintrag.recipeId)
      ? [[eintrag.recipeId, 'Rezept (nicht mehr vorhanden)']] : [];
    const rezept = auswahl([['', '– kein Rezept, Freitext –'], ...verwaist, ...rezepte.map((r) => [r.id, r.title])], eintrag && eintrag.recipeId ? eintrag.recipeId : '');
    const text = h('input', { type: 'text', value: eintrag ? eintrag.text || '' : '', placeholder: 'z. B. Reste, Essen gehen', autocomplete: 'off' });
    const portionen = h('input', { type: 'text', inputmode: 'decimal', value: zahl(eintrag ? eintrag.servings : 2, 2) });
    const tag = h('input', { type: 'date', value: eintrag ? eintrag.date : datum, required: true });
    const mahlzeit = auswahl(SLOTS, eintrag ? eintrag.slot : slot);
    const textFeld = feld('Freitext', text);
    const passe = () => { textFeld.style.display = rezept.value ? 'none' : ''; };
    rezept.addEventListener('change', () => {
      passe();
      const r = finde('recipes', rezept.value);
      if (r && !eintrag) portionen.value = zahl(r.servings || 2, 2);
    });
    passe();
    const d = ausIso(eintrag ? eintrag.date : datum);
    const geplant = eintrag && eintrag.recipeId ? finde('recipes', eintrag.recipeId) : null;
    const zumRezept = eintrag ? h('div', { class: 'zeile' },
      geplant ? knopf('Rezept öffnen', 'umriss', () => { f.schliessen(); oeffne(() => { S.bereich = 'rezepte'; setzeUnterseite('rezepte', geplant.id); }); }, 'rezepte') : null,
      knopf('Auf die Einkaufsliste', 'umriss', () => { f.schliessen(); planEinkaufDialog([eintrag], 'Auf die Einkaufsliste'); }, 'einkauf')) : null;
    const f = fenster({
      titel: `${SLOT_NAME[eintrag ? eintrag.slot : slot] || ''} · ${d ? DF_WOCHENTAG.format(d) + ', ' + DF_TAG_MONAT.format(d) : ''}`,
      inhalt: h('div', { class: 'felder' },
        feld('Rezept', rezept),
        textFeld,
        h('div', { class: 'felder zwei' }, feld('Portionen', portionen), feld('Mahlzeit', mahlzeit)),
        feld('Tag', tag),
        zumRezept),
      links: eintrag ? { text: 'Löschen', aktion: () => loesche('meal_plan', eintrag.id) } : null,
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const rid = rezept.value || null;
            const tx = rid ? '' : text.value.trim();
            if (!rid && !tx) { meldung('Bitte ein Rezept wählen oder einen Text eingeben.', true); text.focus(); return false; }
            if (!ausIso(tag.value)) { tag.focus(); return false; }
            const p = leseZahl(portionen.value);
            const felder = { date: tag.value, slot: mahlzeit.value, recipeId: rid, text: tx, servings: p && p > 0 ? p : 2 };
            if (eintrag) {
              const geaendert = {};
              for (const [k, v] of Object.entries(felder)) if ((eintrag[k] == null ? null : eintrag[k]) !== v) geaendert[k] = v;
              if (Object.keys(geaendert).length) await speichere('meal_plan', eintrag.id, geaendert);
            } else {
              await speichere('meal_plan', neueId(), felder);
            }
          },
        },
      ],
    });
  }

  const DF_PLAN_TAG = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
  const DF_KURZ_MONAT = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' });
  const DF_KURZ_JAHR = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });

  ANSICHTEN.plan = function () {
    const mo = S.plan.montag;
    const heute = heuteIso();
    const eintraege = aktiv('meal_plan');
    const wechsel = (n) => { S.plan.montag = plusTage(S.plan.montag, 7 * n); zeichne(true); };
    const abHeute = eintraege.filter((e) => e.date >= heute && e.date >= isoTag(mo) && e.date <= isoTag(plusTage(mo, 6))).sort((a, b) => a.date.localeCompare(b.date));
    setzeKopf({ titel: 'Essensplan', knoepfe: [symbolknopf('einkauf', 'Woche auf die Einkaufsliste', () => planEinkaufDialog(abHeute, 'Woche auf die Einkaufsliste'))] });
    const tage = [];
    for (let i = 0; i < 7; i++) {
      const d = plusTage(mo, i);
      const iso = isoTag(d);
      const tagEintraege = eintraege.filter((e) => e.date === iso);
      // Ein Zettel für die Woche; vergangene Tage liegen auf grauem Papier (wie in der App).
      tage.push(zettel({ tag: 'section', class: 'tag', papier: iso < heute ? 'grau' : null, 'aria-label': `${DF_PLAN_TAG.format(d)}${iso === heute ? ', heute' : ''}` },
        h('h2', { class: 'tag-titel' }, h('span', null, DF_PLAN_TAG.format(d)), iso === heute ? h('span', { class: 'klein' }, 'heute') : null),
        SLOTS.map(([slot, name]) => {
          const hier = tagEintraege.filter((e) => e.slot === slot);
          return h('div', { class: 'platz' },
            h('div', { class: 'platz-name' }, name),
            h('div', null,
              hier.map((e) => {
                const r = e.recipeId ? finde('recipes', e.recipeId) : null;
                const titel = r && !r.deleted ? r.title : e.text || (e.recipeId ? 'Rezept (nicht mehr vorhanden)' : '–');
                return h('button', {
                  type: 'button', class: 'plan-eintrag hand', onclick: () => planEintragBearbeiten(e),
                  'aria-label': `${name}: ${titel}, ${zahl(e.servings, 2)} Portionen – bearbeiten`,
                }, titel + (e.recipeId ? ` · ${zahl(e.servings, 2)} Port.` : ''));
              }),
              h('button', { type: 'button', class: 'plan-neu' + (hier.length ? ' weiteres' : ''), onclick: () => planEintragBearbeiten(null, iso, slot), 'aria-label': `${name} am ${DF_WOCHENTAG.format(d)} hinzufügen` }, hier.length ? '+ weiteres' : '+ hinzufügen')));
        })));
    }
    return h('div', null,
      h('div', { class: 'wochenkopf' },
        symbolknopf('links', 'Vorige Woche', () => wechsel(-1)),
        h('div', { class: 'wochentext', 'aria-live': 'polite', title: `Kalenderwoche ${kalenderwoche(mo)}` }, `${DF_KURZ_MONAT.format(mo)} – ${DF_KURZ_JAHR.format(plusTage(mo, 6))}`),
        knopf('Heute', 'text', () => { S.plan.montag = montag(new Date()); zeichne(true); }),
        symbolknopf('rechts', 'Nächste Woche', () => wechsel(1))),
      bogen('woche-' + isoTag(mo), 'woche', tage),
      h('div', { class: 'unten' }));
  };

  // ---------------------------------------------------------------------------------------------
  // Preise
  // ---------------------------------------------------------------------------------------------

  const EINHEITEN_PREIS = [['', '–'], ['g', 'g'], ['kg', 'kg'], ['ml', 'ml'], ['l', 'l'], ['Stück', 'Stück']];

  /** Grundpreis je kg, l oder Stück; null, wenn Menge oder Einheit fehlt. */
  function grundpreis(p) {
    const q = Number(p.quantity);
    if (!q || q <= 0 || !Number.isFinite(q)) return null;
    const c = p.priceCents;
    switch (p.unit) {
      case 'g': return `${euro(c / q * 1000)}/kg`;
      case 'kg': return `${euro(c / q)}/kg`;
      case 'ml': return `${euro(c / q * 1000)}/l`;
      case 'l': return `${euro(c / q)}/l`;
      case 'Stück': return q > 1 ? `${euro(c / q)}/Stück` : null;
      default: return null;
    }
  }

  function preisBearbeiten(p, vorgabe) {
    const preise = aktiv('price_entries');
    const namenListe = h('datalist', { id: 'preis-namen' }, Array.from(new Set(preise.map((x) => x.name).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'de')).map((n) => h('option', { value: n })));
    const laedenListe = h('datalist', { id: 'preis-laeden' }, Array.from(new Set(preise.map((x) => x.store).concat(listen().map((l) => l.store)).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'de')).map((n) => h('option', { value: n })));
    const name = h('input', { type: 'text', value: p ? p.name : vorgabe || '', required: true, list: 'preis-namen', autocomplete: 'off' });
    const laden = h('input', { type: 'text', value: p ? p.store || '' : '', list: 'preis-laeden', autocomplete: 'off' });
    const preis = h('input', { type: 'text', inputmode: 'decimal', value: p ? zahl(p.priceCents / 100, 2) : '', placeholder: 'z. B. 1,99', required: true });
    const menge = h('input', { type: 'text', inputmode: 'decimal', value: p && p.quantity != null ? zahl(p.quantity, 3) : '', placeholder: 'z. B. 500' });
    const einheit = auswahl(EINHEITEN_PREIS, p ? p.unit || '' : '');
    const datum = h('input', { type: 'date', value: p ? p.date : heuteIso(), required: true });
    fenster({
      titel: p ? 'Preis bearbeiten' : 'Preis erfassen',
      inhalt: h('div', { class: 'felder' },
        feld('Artikel', name), namenListe,
        feld('Laden', laden), laedenListe,
        h('div', { class: 'felder zwei' }, feld('Preis in €', preis), feld('Datum', datum)),
        h('div', { class: 'felder zwei' }, feld('Menge', menge), feld('Einheit', einheit)),
        p && p.barcode ? h('p', { class: 'klein', style: { margin: 0 } }, 'Barcode: ' + p.barcode) : null,
        p && p.storeItemNo ? h('p', { class: 'klein', style: { margin: 0 } }, 'Artikelnummer vom Kassenbon: ' + p.storeItemNo) : null),
      links: p ? {
        text: 'Löschen',
        aktion: async () => {
          if (!(await bestaetige('Preis löschen?', `Preis für „${p.name}“ vom ${datumText(p.date)} löschen?`))) return false;
          await loesche('price_entries', p.id);
        },
      } : null,
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const n = name.value.trim();
            if (!n) { name.focus(); return false; }
            const e = leseZahl(preis.value);
            if (e == null || e < 0) { meldung('Bitte den Preis als Zahl angeben, z. B. 1,99.', true); preis.focus(); return false; }
            if (!ausIso(datum.value)) { datum.focus(); return false; }
            const q = menge.value.trim() ? leseZahl(menge.value) : null;
            if (menge.value.trim() && (q == null || q <= 0)) { meldung('Bitte die Menge als Zahl angeben.', true); menge.focus(); return false; }
            const felder = { name: n, store: laden.value.trim(), priceCents: Math.round(e * 100), quantity: q, unit: einheit.value, date: datum.value };
            if (p) {
              const geaendert = {};
              for (const [k, v] of Object.entries(felder)) if ((p[k] == null ? (k === 'quantity' ? null : '') : p[k]) !== v) geaendert[k] = v;
              if (Object.keys(geaendert).length) await speichere('price_entries', p.id, geaendert);
            } else {
              await speichere('price_entries', neueId(), { ...felder, barcode: null, storeItemNo: '' });
            }
          },
        },
      ],
    });
  }

  const preisZeile = (p) => [euro(p.priceCents), p.quantity != null && p.unit ? `${zahl(p.quantity, 3)} ${p.unit}` : null, grundpreis(p)].filter(Boolean).join(' · ');
  const preisFab = (vorgabe) => h('button', { type: 'button', class: 'fab', 'aria-label': 'Preis erfassen', title: 'Preis erfassen', onclick: () => preisBearbeiten(null, vorgabe) }, icon('plus'));

  /** Ein Artikel der Preis-Historie: je Laden der letzte Preis, darunter alle Einträge. */
  function preisArtikel(schluessel, eintraege) {
    const name = eintraege[0].name.trim();
    setzeKopf({ titel: name, zurueck });
    const laeden = new Map();
    for (const p of eintraege) {
      const k = norm(p.store);
      if (!laeden.has(k)) laeden.set(k, p);
    }
    return h('div', { class: 'schmal' },
      laeden.size > 1 ? [gruppenTitel('Je Laden zuletzt'), bogen('preise-laeden', null, Array.from(laeden.values()).map((p) => zettel({ papier: 'grau' },
        h('span', { class: 'haupt fett' }, p.store || 'Ohne Laden'), h('span', { class: 'neben' }, `${preisZeile(p)} · ${datumText(p.date)}`))))] : null,
      gruppenTitel(eintraege.length === 1 ? '1 Eintrag' : `${eintraege.length} Einträge`),
      bogen('preise-eintraege', null, eintraege.map((p) => zettel({ tag: 'button', type: 'button', onclick: () => preisBearbeiten(p), 'aria-label': `${preisZeile(p)}, ${p.store || 'ohne Laden'}, ${datumText(p.date)} – bearbeiten` },
        h('span', { class: 'haupt fett' }, preisZeile(p)), h('span', { class: 'neben' }, [p.store, datumText(p.date)].filter(Boolean).join(' · '))))),
      h('div', { class: 'platz-fab' }), preisFab(name));
  }

  ANSICHTEN.preise = function () {
    const alle = aktiv('price_entries').filter((p) => p.name).sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.updatedAt || 0) - (a.updatedAt || 0));
    const artikel = new Map();
    for (const p of alle) {
      const k = norm(p.name);
      if (!artikel.has(k)) artikel.set(k, []);
      artikel.get(k).push(p);
    }
    if (S.preise.artikel) {
      const eintraege = artikel.get(S.preise.artikel);
      if (eintraege) return preisArtikel(S.preise.artikel, eintraege);
      S.preise.artikel = null;
    }
    setzeKopf({ titel: 'Preis-Historie' });
    const { zeile, input } = eingabefeld('suche', { type: 'search', enterkeyhint: 'search', value: S.preise.suche, 'data-fokus': 'preise', placeholder: 'Artikel suchen', 'aria-label': 'Artikel oder Laden suchen' });
    zeile.classList.add('eingabe-oben');
    const ort = h('div');
    const gruppen = Array.from(artikel.entries()).sort((a, b) => a[1][0].name.localeCompare(b[1][0].name, 'de'));
    function ergebnis() {
      const q = norm(S.preise.suche);
      const treffer = q ? gruppen.filter(([k, l]) => k.includes(q) || l.some((p) => norm(p.store).includes(q))) : gruppen;
      if (!alle.length) return h('p', { class: 'leer' }, 'Noch kein Preis eingetragen. Mit + kommt der erste dazu; Kassenbons liest die App ein.');
      if (!treffer.length) return h('p', { class: 'leer' }, 'Nichts gefunden.');
      const zeigen = treffer.slice(0, 300);
      return h('div', null,
        bogen('preise', null, zeigen.map(([k, l]) => {
          const p = l[0];
          const neben = [p.store, datumText(p.date), l.length === 1 ? '1 Eintrag' : `${l.length} Einträge`].filter(Boolean).join(' · ');
          return zettel({ tag: 'button', type: 'button', class: 'streifen', onclick: () => oeffne(() => { S.preise.artikel = k; }), 'aria-label': `${p.name}, zuletzt ${euro(p.priceCents)}, ${neben}` },
            h('span', { class: 'mitte' }, h('span', { class: 'haupt hand' }, p.name.trim()), h('span', { class: 'neben' }, neben)),
            h('span', { class: 'rechts' }, h('span', { class: 'neben' }, 'zuletzt'), h('span', { class: 'betrag' }, euro(p.priceCents))));
        })),
        treffer.length > zeigen.length ? h('p', { class: 'klein' }, `${zeigen.length} von ${treffer.length} Artikeln gezeigt – Suche eingrenzen.`) : null);
    }
    input.addEventListener('input', () => { S.preise.suche = input.value; ort.replaceChildren(ergebnis()); });
    ort.append(ergebnis());
    return h('div', { class: 'schmal' }, zeile, ort, h('div', { class: 'platz-fab' }), preisFab());
  };

  // ---------------------------------------------------------------------------------------------
  // Gesundheit (nur, wenn das Add-on Gesundheitsdaten führt). Keine Bewertung, keine eigenen Zielwerte.
  // ---------------------------------------------------------------------------------------------

  const FESTER_HINWEIS = 'Reine Information, keine medizinische Beratung. Zielwerte legst du mit deiner Ärztin oder deinem Arzt fest.';

  // Wie ui/koerper/KoerperTypen.kt. min/max grenzen nur Tippfehler ab (z. B. 825 statt 82,5) – keine Referenzbereiche.
  const KOERPER = [
    { id: 'GEWICHT', titel: 'Gewicht', einheit: 'kg', nk: 1, min: 1, max: 500 },
    { id: 'TAILLE', titel: 'Taillenumfang', einheit: 'cm', nk: 1, min: 20, max: 300 },
    { id: 'BLUTDRUCK', titel: 'Blutdruck', einheit: 'mmHg', nk: 0, min: 20, max: 350 },
    { id: 'RUHEPULS', titel: 'Ruhepuls', einheit: 'Schläge/min', nk: 0, min: 20, max: 250 },
    { id: 'KOERPERFETT', titel: 'Körperfett', einheit: '%', nk: 1, min: 1, max: 80 },
    { id: 'SCHRITTE', titel: 'Schritte je Tag', einheit: 'Schritte', nk: 0, min: 0, max: 200000, nurHealthConnect: true },
  ];
  const LABOR = [
    { id: 'LDL', titel: 'LDL-Cholesterin', einheiten: ['mg/dl', 'mmol/l'] },
    { id: 'HDL', titel: 'HDL-Cholesterin', einheiten: ['mg/dl', 'mmol/l'] },
    { id: 'GESAMTCHOLESTERIN', titel: 'Gesamtcholesterin', einheiten: ['mg/dl', 'mmol/l'] },
    { id: 'TRIGLYCERIDE', titel: 'Triglyceride', einheiten: ['mg/dl', 'mmol/l'] },
    { id: 'NON_HDL', titel: 'Non-HDL-Cholesterin', einheiten: ['mg/dl', 'mmol/l'] },
    { id: 'LPA', titel: 'Lipoprotein(a)', einheiten: ['mg/dl', 'nmol/l'] },
    { id: 'HBA1C', titel: 'HbA1c', einheiten: ['%', 'mmol/mol'] },
    { id: 'NUECHTERNGLUKOSE', titel: 'Nüchternglukose', einheiten: ['mg/dl', 'mmol/l'] },
  ];
  const laborTitel = (typ) => (LABOR.find((l) => l.id === typ) || { titel: typ }).titel;
  const laborZielSchluessel = (typ) => (LABOR.some((l) => l.id === typ) ? typ : 'LABOR:' + typ);

  /** Vom Nutzer eingetragener Zielwert (Tabelle targets, Schlüssel im Feld key bzw. id), sonst null. */
  function zielwert(schluessel) {
    return aktiv('targets').find((t) => (t.key != null ? t.key : t.id) === schluessel) || null;
  }

  /** Einfaches Liniendiagramm als SVG. reihen: [{ name, zwei, punkte: [{ x: ms, y }] }]. */
  function liniendiagramm(reihen, { ziel, einheit, nk, titel }) {
    const B = window.innerWidth < 600 ? 380 : 640, H = 220, L = 44, R = 14, O = 14, U = 30;
    const punkte = reihen.flatMap((r) => r.punkte);
    let xmin = Math.min(...punkte.map((p) => p.x)), xmax = Math.max(...punkte.map((p) => p.x));
    if (xmin === xmax) { xmin -= 86400000; xmax += 86400000; }
    const ys = punkte.map((p) => p.y).concat(ziel ? [ziel.value] : []);
    let ymin = Math.min(...ys), ymax = Math.max(...ys);
    if (ymin === ymax) { ymin -= 1; ymax += 1; }
    const spanne = ymax - ymin;
    ymin -= spanne * 0.08; ymax += spanne * 0.08;
    const px = (x) => L + (x - xmin) / (xmax - xmin) * (B - L - R);
    const py = (y) => O + (1 - (y - ymin) / (ymax - ymin)) * (H - O - U);
    const teile = [];
    for (let i = 0; i <= 3; i++) {
      const y = ymin + (ymax - ymin) * i / 3;
      teile.push(s('line', { class: 'achse', x1: L, x2: B - R, y1: py(y), y2: py(y) }));
      teile.push(s('text', { class: 'beschr', x: L - 6, y: py(y) + 4, 'text-anchor': 'end' }, zahl(y, nk)));
    }
    const xBeschr = [xmin, (xmin + xmax) / 2, xmax];
    xBeschr.forEach((x, i) => teile.push(s('text', { class: 'beschr', x: px(x), y: H - 8, 'text-anchor': i === 0 ? 'start' : i === 2 ? 'end' : 'middle' }, msDatum(x))));
    if (ziel) {
      teile.push(s('line', { class: 'ziel', x1: L, x2: B - R, y1: py(ziel.value), y2: py(ziel.value) }));
      teile.push(s('text', { class: 'zielbeschr', x: L + 4, y: py(ziel.value) - 5, 'text-anchor': 'start' }, `dein Zielwert ${zahl(ziel.value, nk)}`));
    }
    for (const r of reihen) {
      const sortiert = r.punkte.slice().sort((a, b) => a.x - b.x);
      if (sortiert.length > 1) teile.push(s('polyline', { class: 'linie' + (r.zwei ? ' zwei' : ''), points: sortiert.map((p) => `${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(' ') }));
      for (const p of sortiert) teile.push(s('circle', { class: 'punkt' + (r.zwei ? ' zwei' : ''), cx: px(p.x).toFixed(1), cy: py(p.y).toFixed(1), r: sortiert.length > 60 ? 2 : 3.5 }, s('title', null, `${msDatum(p.x)}: ${zahl(p.y, nk)} ${einheit}`)));
    }
    const letzte = reihen.map((r) => { const l = r.punkte.slice().sort((a, b) => b.x - a.x)[0]; return l ? `${r.name} zuletzt ${zahl(l.y, nk)} ${einheit} am ${msDatum(l.x)}` : ''; }).filter(Boolean).join('; ');
    return s('svg', { class: 'diagramm', viewBox: `0 0 ${B} ${H}`, role: 'img', 'aria-label': `Verlauf ${titel}: ${punkte.length} Werte. ${letzte}.` }, teile);
  }

  function koerperwertErfassen(vorTyp) {
    const art = auswahl(KOERPER.filter((k) => !k.nurHealthConnect).map((k) => [k.id, `${k.titel} (${k.einheit})`]), vorTyp && vorTyp !== 'SCHRITTE' ? vorTyp : 'GEWICHT');
    const wert = h('input', { type: 'text', inputmode: 'decimal', required: true, autocomplete: 'off' });
    const wert2 = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off' });
    const jetzt = new Date();
    const datum = h('input', { type: 'date', value: isoTag(jetzt), required: true });
    const zeit = h('input', { type: 'time', value: `${zwei(jetzt.getHours())}:${zwei(jetzt.getMinutes())}` });
    const wertFeld = feld('Wert', wert);
    const wert2Feld = feld('Unterer Wert (diastolisch)', wert2);
    const passe = () => {
      const bd = art.value === 'BLUTDRUCK';
      wertFeld.firstChild.textContent = bd ? 'Oberer Wert (systolisch)' : 'Wert';
      wert2Feld.style.display = bd ? '' : 'none';
    };
    art.addEventListener('change', passe);
    passe();
    fenster({
      titel: 'Körperwert eintragen',
      inhalt: h('div', { class: 'felder' }, feld('Art', art), h('div', { class: 'felder zwei' }, wertFeld, wert2Feld), h('div', { class: 'felder zwei' }, feld('Datum', datum), feld('Uhrzeit', zeit))),
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const typ = KOERPER.find((k) => k.id === art.value);
            const d = ausIso(datum.value);
            if (!d) { datum.focus(); return false; }
            const [hh, mm] = (zeit.value || '12:00').split(':').map(Number);
            d.setHours(hh || 0, mm || 0, 0, 0);
            const at = d.getTime();
            const pruefe = (feldEl) => {
              const v = leseZahl(feldEl.value);
              if (v == null || v < typ.min || v > typ.max) {
                meldung(`Bitte den Wert prüfen (Eingabe zwischen ${zahl(typ.min, typ.nk)} und ${zahl(typ.max, typ.nk)} ${typ.einheit}).`, true);
                feldEl.focus();
                return null;
              }
              return v;
            };
            const v1 = pruefe(wert);
            if (v1 == null) return false;
            if (typ.id === 'BLUTDRUCK') {
              const v2 = pruefe(wert2);
              if (v2 == null) return false;
              await speichereAlle([['BLUTDRUCK_SYS', v1], ['BLUTDRUCK_DIA', v2]].map(([type, value]) => (
                { tabelle: 'body_measurements', id: neueId(), felder: { type, value, unit: typ.einheit, at, source: 'EINGABE' } })));
            } else {
              await speichere('body_measurements', neueId(), { type: typ.id, value: v1, unit: typ.einheit, at, source: 'EINGABE' });
            }
          },
        },
      ],
    });
  }

  function laborwertErfassen(vorTyp) {
    const typen = LABOR.map((l) => [l.id, l.titel]).concat([['__frei', 'Anderer Wert …']]);
    const art = auswahl(typen, vorTyp && LABOR.some((l) => l.id === vorTyp) ? vorTyp : vorTyp ? '__frei' : 'LDL');
    const frei = h('input', { type: 'text', value: vorTyp && !LABOR.some((l) => l.id === vorTyp) ? vorTyp : '', autocomplete: 'off', placeholder: 'z. B. Ferritin' });
    const wert = h('input', { type: 'text', inputmode: 'decimal', required: true, autocomplete: 'off' });
    const einheitListe = h('datalist', { id: 'labor-einheiten' });
    const letzte = (typ) => aktiv('lab_values').filter((l) => l.type === typ).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    const einheit = h('input', { type: 'text', list: 'labor-einheiten', autocomplete: 'off' });
    const datum = h('input', { type: 'date', value: heuteIso(), required: true });
    const notiz = h('input', { type: 'text', autocomplete: 'off', placeholder: 'z. B. nüchtern, Labor' });
    const freiFeld = feld('Name des Werts', frei);
    const passe = () => {
      const istFrei = art.value === '__frei';
      freiFeld.style.display = istFrei ? '' : 'none';
      const l = LABOR.find((x) => x.id === art.value);
      einheitListe.replaceChildren(...(l ? l.einheiten : ['mg/dl', 'mmol/l', 'µg/l', 'U/l', '%']).map((e) => h('option', { value: e })));
      const vorher = letzte(istFrei ? frei.value.trim() : art.value);
      einheit.value = vorher ? vorher.unit : l ? l.einheiten[0] : '';
    };
    art.addEventListener('change', passe);
    passe();
    fenster({
      titel: 'Laborwert eintragen',
      inhalt: h('div', { class: 'felder' }, feld('Art', art), freiFeld,
        h('div', { class: 'felder zwei' }, feld('Wert', wert), feld('Einheit', einheit)), einheitListe,
        h('div', { class: 'felder zwei' }, feld('Datum', datum), feld('Notiz', notiz))),
      knoepfe: [
        { text: 'Abbrechen' },
        {
          text: 'Speichern', primaer: true,
          aktion: async () => {
            const typ = art.value === '__frei' ? frei.value.trim() : art.value;
            if (!typ) { frei.focus(); return false; }
            const v = leseZahl(wert.value);
            if (v == null || v < 0) { meldung('Bitte den Wert als Zahl angeben.', true); wert.focus(); return false; }
            if (!ausIso(datum.value)) { datum.focus(); return false; }
            await speichere('lab_values', neueId(), { type: typ, value: v, unit: einheit.value.trim(), date: datum.value, note: notiz.value.trim() });
          },
        },
      ],
    });
  }

  function loeschKnopf(label, frage, aktion) {
    return symbolknopf('loeschen', label, async () => {
      if (await bestaetige('Wert löschen?', frage)) tu(aktion);
    }, true);
  }

  /** Auswahl des Zeitraums über einem Verlauf. */
  function zeitraumWahl(optionen, wert, setzen) {
    return h('div', { class: 'chips', role: 'group', 'aria-label': 'Zeitraum' }, optionen.map(([w, text]) => h('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(w === wert), onclick: () => { setzen(w); zeichne(true); },
    }, text)));
  }
  const festerHinweis = () => zettel({ tag: 'p', papier: 'grau', class: 'abstand', gruppe: 'hinweis', role: 'note', style: { marginBottom: '0' } }, FESTER_HINWEIS);

  /** Messungen einer Art; Blutdruck besteht aus oberem und unterem Wert. */
  function messungenVon(typId) {
    return aktiv('body_measurements').filter((m) => (typId === 'BLUTDRUCK' ? m.type === 'BLUTDRUCK_SYS' || m.type === 'BLUTDRUCK_DIA' : m.type === typId)).sort((a, b) => b.at - a.at);
  }
  function letzterKoerperwert(typ) {
    const m = messungenVon(typ.id);
    if (!m.length) return null;
    if (typ.id !== 'BLUTDRUCK') return { text: zahl(m[0].value, typ.nk), at: m[0].at };
    // Nur zusammen anzeigen, was zusammen gemessen wurde.
    const teil = (t) => { const x = m.find((y) => y.type === t && y.at === m[0].at); return x ? zahl(x.value, 0) : '–'; };
    return { text: `${teil('BLUTDRUCK_SYS')}/${teil('BLUTDRUCK_DIA')}`, at: m[0].at };
  }

  function koerperRaster() {
    return bogen('koerperwerte', 'werteraster', KOERPER.map((typ) => {
      const w = letzterKoerperwert(typ);
      return zettel({ class: 'wertstueck' },
        h('button', { type: 'button', class: 'oeffnen', onclick: () => oeffne(() => { S.koerper.typ = typ.id; S.koerper.alle = false; }) },
          h('span', { class: 'fett' }, typ.titel),
          w ? h('span', null, h('span', { class: 'hand' }, w.text), ' ', h('span', { class: 'einheit' }, typ.einheit)) : null,
          h('span', { class: 'neben' }, w ? msDatum(w.at) : typ.nurHealthConnect ? 'Noch kein Wert – kommt aus Health Connect' : 'Noch kein Wert')),
        typ.nurHealthConnect ? null : symbolknopf('plus', `${typ.titel} eintragen`, () => koerperwertErfassen(typ.id)));
    }));
  }

  function koerperVerlauf(typ) {
    const alle = messungenVon(typ.id);
    const ab = S.koerper.tage ? Date.now() - S.koerper.tage * 86400000 : 0;
    const werte = alle.filter((m) => m.at >= ab);
    const punkte = (t) => werte.filter((m) => m.type === t).map((m) => ({ x: m.at, y: m.value }));
    const reihen = typ.id === 'BLUTDRUCK'
      ? [{ name: 'oberer Wert', punkte: punkte('BLUTDRUCK_SYS') }, { name: 'unterer Wert', zwei: true, punkte: punkte('BLUTDRUCK_DIA') }]
      : [{ name: typ.titel, punkte: punkte(typ.id) }];
    const ziel = typ.id === 'GEWICHT' ? zielwert('GEWICHT') : null;
    const mehrere = reihen.filter((r) => r.punkte.length).length > 1;
    setzeKopf({
      titel: typ.titel, zurueck,
      knoepfe: typ.nurHealthConnect ? [] : [symbolknopf('plus', `${typ.titel} eintragen`, () => koerperwertErfassen(typ.id))],
    });
    // Zusammen gemessener oberer und unterer Blutdruckwert ist ein Eintrag.
    const eintraege = [];
    for (const m of werte) {
      const letzter = eintraege[eintraege.length - 1];
      if (typ.id === 'BLUTDRUCK' && letzter && letzter[0].at === m.at && !letzter.some((x) => x.type === m.type)) letzter.push(m); else eintraege.push([m]);
    }
    const zeigen = eintraege.slice(0, S.koerper.alle ? 500 : 30);
    return h('div', { class: 'schmal' },
      zeitraumWahl([[30, '30 Tage'], [90, '90 Tage'], [365, '1 Jahr'], [0, 'Alles']], S.koerper.tage, (t) => { S.koerper.tage = t; }),
      zettel({ gruppe: 'koerperverlauf' },
        werte.length ? liniendiagramm(reihen, { ziel, einheit: typ.einheit, nk: typ.nk, titel: typ.titel }) : h('p', { style: { margin: '6px 0' } }, alle.length ? 'Im gewählten Zeitraum gibt es keine Werte.' : 'Noch keine Werte.'),
        werte.length && (mehrere || ziel) ? h('div', { class: 'legende' }, mehrere ? reihen.map((r) => h('span', null, h('i', { class: r.zwei ? 'zwei' : null }), r.name)) : null,
          ziel ? h('span', null, h('i', { class: 'ziel' }), `dein eingetragener Zielwert: ${zahl(ziel.value, typ.nk)} ${ziel.unit || typ.einheit}`) : null) : null),
      zeigen.length ? [gruppenTitel('Einträge'), bogen('messwerte', null, zeigen.map((teile) => {
        const m = teile[0];
        const wertVon = (t) => { const x = teile.find((y) => y.type === t); return x ? zahl(x.value, 0) : '–'; };
        const text = `${typ.id === 'BLUTDRUCK' ? `${wertVon('BLUTDRUCK_SYS')}/${wertVon('BLUTDRUCK_DIA')}` : zahl(m.value, typ.nk)} ${m.unit || typ.einheit}`;
        return zettel({ class: 'streifen' },
          h('span', { class: 'mitte' }, h('span', { class: 'haupt fett' }, text), h('span', { class: 'neben' }, `${msDatumZeit(m.at)} · ${m.source === 'HEALTH_CONNECT' ? 'Health Connect' : 'von Hand'}`)),
          loeschKnopf(`Wert vom ${msDatumZeit(m.at)} löschen`, `${typ.titel} ${text} vom ${msDatumZeit(m.at)} löschen?`, () => speichereAlle(teile.map((x) => ({ tabelle: 'body_measurements', id: x.id, weg: true })))));
      }))] : null,
      eintraege.length > zeigen.length && !S.koerper.alle ? h('div', null, knopf(`Alle ${eintraege.length} Einträge zeigen`, 'text', () => { S.koerper.alle = true; zeichne(true); })) : null,
      eintraege.length > 500 && S.koerper.alle ? h('p', { class: 'klein' }, `Die neuesten 500 von ${eintraege.length} Einträgen.`) : null,
      festerHinweis(), h('div', { class: 'unten' }));
  }

  function laborListe() {
    const werte = aktiv('lab_values');
    const typen = Array.from(new Set(werte.map((w) => w.type)));
    typen.sort((a, b) => {
      const ia = LABOR.findIndex((l) => l.id === a), ib = LABOR.findIndex((l) => l.id === b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b, 'de');
    });
    return [
      h('p', { class: 'erklaerung' }, 'Laborwerte trägst du aus deinem Befund ein. Facendia zeigt sie im Verlauf und bewertet sie nicht – was ein Wert bedeutet, besprichst du mit deiner Ärztin oder deinem Arzt.'),
      typen.length ? bogen('laborwerte', null, typen.map((typ) => {
        const liste = werte.filter((w) => w.type === typ).sort((a, b) => String(b.date).localeCompare(String(a.date)));
        return zettel({ tag: 'button', type: 'button', class: 'streifen', onclick: () => oeffne(() => { S.koerper.labor = typ; }) },
          h('span', { class: 'mitte' }, h('span', { class: 'haupt fett' }, laborTitel(typ)), h('span', { class: 'neben' }, `${datumText(liste[0].date)} · ${liste.length === 1 ? '1 Wert' : liste.length + ' Werte'}`)),
          h('span', { class: 'rechts hand' }, `${zahl(liste[0].value, 2)} ${liste[0].unit || ''}`.trim()));
      })) : h('p', { class: 'leer' }, 'Noch keine Laborwerte eingetragen.'),
    ];
  }

  function laborVerlauf(typ) {
    const titel = laborTitel(typ);
    const alle = aktiv('lab_values').filter((w) => w.type === typ).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const grenze = new Date();
    grenze.setFullYear(grenze.getFullYear() - S.koerper.laborJahre);
    const liste = S.koerper.laborJahre ? alle.filter((w) => w.date >= isoTag(grenze)) : alle;
    const einheit = alle.length ? alle[0].unit || '' : '';
    const gleicheEinheit = liste.filter((w) => (w.unit || '') === einheit);
    const ziel = zielwert(laborZielSchluessel(typ));
    const zielPasst = ziel && (!ziel.unit || ziel.unit === einheit);
    setzeKopf({ titel, zurueck, knoepfe: [symbolknopf('plus', `${titel} eintragen`, () => laborwertErfassen(typ))] });
    return h('div', { class: 'schmal' },
      zeitraumWahl([[1, '1 Jahr'], [3, '3 Jahre'], [0, 'Alles']], S.koerper.laborJahre, (j) => { S.koerper.laborJahre = j; }),
      zettel({ gruppe: 'laborverlauf' },
        gleicheEinheit.length ? liniendiagramm([{ name: titel, punkte: gleicheEinheit.map((w) => ({ x: ausIso(w.date).getTime(), y: w.value })) }], { ziel: zielPasst ? ziel : null, einheit, nk: 2, titel }) : h('p', { style: { margin: '6px 0' } }, 'Im gewählten Zeitraum gibt es keine Werte.'),
        gleicheEinheit.length < liste.length ? h('p', { class: 'klein', style: { margin: '6px 0 0' } }, 'Das Diagramm zeigt nur Werte in ' + (einheit || 'derselben Einheit') + '.') : null,
        ziel ? h('p', { class: 'klein', style: { margin: '6px 0 0' } }, `Dein eingetragener Zielwert: ${zahl(ziel.value, 2)} ${ziel.unit || ''}`.trim()) : null),
      liste.length ? [gruppenTitel('Einträge'), bogen('laborliste', null, liste.map((w) => {
        const text = `${zahl(w.value, 2)} ${w.unit || ''}`.trim();
        const zusatz = [w.refRange ? 'Normbereich laut Befund: ' + w.refRange : '', w.source, w.importedAt ? 'übernommen am ' + msDatum(w.importedAt) : '', w.note].filter(Boolean).join(' · ');
        return zettel({ class: 'streifen' },
          h('span', { class: 'mitte' }, h('span', { class: 'haupt fett' }, text), h('span', { class: 'neben' }, datumText(w.date)), zusatz ? h('span', { class: 'neben' }, zusatz) : null),
          loeschKnopf(`${titel} vom ${datumText(w.date)} löschen`, `${titel} ${text} vom ${datumText(w.date)} löschen?`, () => loesche('lab_values', w.id)));
      }))] : null,
      festerHinweis(), h('div', { class: 'unten' }));
  }

  const personZeile = () => (S.info && S.info.persons && S.info.person ? h('p', { class: 'erklaerung' }, `Gesundheitsdaten von „${S.info.person}“.`) : null);

  ANSICHTEN.koerper = function () {
    const typ = KOERPER.find((k) => k.id === S.koerper.typ);
    if (typ) return koerperVerlauf(typ);
    if (S.koerper.labor && aktiv('lab_values').some((w) => w.type === S.koerper.labor)) return laborVerlauf(S.koerper.labor);
    S.koerper.labor = null;
    const labor = S.koerper.reiter === 'labor';
    setzeKopf({ titel: 'Körper- und Laborwerte', knoepfe: [symbolknopf('plus', labor ? 'Laborwert eintragen' : 'Körperwert eintragen', () => (labor ? laborwertErfassen(null) : koerperwertErfassen()))] });
    return h('div', { class: 'schmal' },
      h('div', { class: 'reiter', role: 'tablist' }, [['koerper', 'Körperwerte'], ['labor', 'Laborwerte']].map(([id, text]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String((id === 'labor') === labor), onclick: () => { S.koerper.reiter = id; zeichne(true); },
      }, h('span', null, text)))),
      personZeile(), labor ? laborListe() : koerperRaster(), festerHinweis(), h('div', { class: 'unten' }));
  };

  const TAGEBUCH_SPALTEN = [
    { feld: 'kcal', titel: 'Energie', einheit: 'kcal', nk: 0, ziel: 'KCAL_TAG' },
    { feld: 'proteinG', titel: 'Eiweiß', einheit: 'g', nk: 1, ziel: 'PROTEIN_G_TAG' },
    { feld: 'fatG', titel: 'Fett', einheit: 'g', nk: 1 },
    { feld: 'sfaG', titel: 'Ges. Fettsäuren', einheit: 'g', nk: 1, ziel: 'SFA_G_TAG' },
    { feld: 'sfaProzent', titel: 'Ges. FS', einheit: '% Energie', nk: 1 },
    { feld: 'fiberG', titel: 'Ballaststoffe', einheit: 'g', nk: 1, ziel: 'FIBER_G_TAG' },
    { feld: 'cholesterolMg', titel: 'Cholesterin', einheit: 'mg', nk: 0, ziel: 'CHOLESTERIN_MG_TAG' },
  ];

  /** Tagessumme eines Felds: null = kein Eintrag hat den Wert; unvollständig = mindestens einem fehlt er. */
  function tagessumme(eintraege, feldName) {
    if (feldName === 'sfaProzent') {
      // Wie sfaEnergieProzent in der App: nur Einträge mit Energie und gesättigten Fettsäuren.
      const brauchbar = eintraege.filter((e) => e.kcal != null && e.sfaG != null);
      const kcal = brauchbar.reduce((s2, e) => s2 + e.kcal, 0);
      const sfa = brauchbar.reduce((s2, e) => s2 + e.sfaG, 0);
      return { wert: brauchbar.length && kcal > 0 ? sfa * 9 / kcal * 100 : null, unvollstaendig: brauchbar.length > 0 && brauchbar.length < eintraege.length };
    }
    const bekannt = eintraege.filter((e) => e[feldName] != null && Number.isFinite(Number(e[feldName])));
    if (!bekannt.length) return { wert: null, unvollstaendig: false };
    return { wert: bekannt.reduce((s2, e) => s2 + Number(e[feldName]), 0), unvollstaendig: bekannt.length < eintraege.length };
  }

  function tagebuchTeil() {
    const eintraege = aktiv('diary_entries');
    const tage = [];
    const heute = new Date();
    for (let i = 0; i < 14; i++) tage.push(isoTag(plusTage(heute, -i)));
    let irgendwoUnvollstaendig = false;
    const zeilen = tage.map((iso) => {
      const e = eintraege.filter((x) => x.date === iso);
      const d = ausIso(iso);
      if (!e.length) {
        return h('tr', { class: 'leertag' }, h('td', null, DF_WOCHENTAG_KURZ.format(d)), h('td', { class: 'z' }, '0'),
          h('td', { colspan: String(TAGEBUCH_SPALTEN.length) }, 'keine Einträge'));
      }
      return h('tr', null, h('td', null, DF_WOCHENTAG_KURZ.format(d)), h('td', { class: 'z' }, String(e.length)),
        TAGEBUCH_SPALTEN.map((sp) => {
          const { wert, unvollstaendig } = tagessumme(e, sp.feld);
          if (unvollstaendig) irgendwoUnvollstaendig = true;
          return h('td', { class: 'z', title: unvollstaendig ? 'Summe unvollständig' : null }, wert == null ? '–' : zahl(wert, sp.nk) + (unvollstaendig ? '*' : ''));
        }));
    });
    const ziele = TAGEBUCH_SPALTEN.map((sp) => (sp.ziel ? zielwert(sp.ziel) : null));
    if (ziele.some(Boolean)) {
      zeilen.push(h('tr', { class: 'ziel' }, h('td', { colspan: '2' }, 'Dein Zielwert'),
        ziele.map((z, i) => h('td', { class: 'z' }, z ? zahl(z.value, TAGEBUCH_SPALTEN[i].nk) : ''))));
    }
    return zettel({ tag: 'section', gruppe: 'verlauf' },
      h('h2', null, 'Tagessummen der letzten 14 Tage'),
      h('div', { class: 'tabelle-rahmen' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Tag'), h('th', { class: 'z' }, 'Einträge'),
          TAGEBUCH_SPALTEN.map((sp) => h('th', { class: 'z' }, sp.titel, h('br'), h('span', { style: { fontWeight: '400' } }, sp.einheit))))),
        h('tbody', null, zeilen))),
      h('p', { class: 'klein', style: { margin: '6px 0 0' } }, '– = kein Wert bekannt (nicht 0).',
        irgendwoUnvollstaendig ? ' * = Summe unvollständig: Bei mindestens einem Eintrag fehlt der Wert in der Quelle.' : '',
        ' Ges. FS in % der Energie zählt nur Einträge, bei denen Energie und gesättigte Fettsäuren bekannt sind.'));
  }

  // Reihenfolge und Namen wie ZEILEN in ui/tagebuch/TagebuchTeile.kt.
  const TAGES_WERTE = [
    { feld: 'kcal', titel: 'Energie', einheit: 'kcal', nk: 0, ziel: 'KCAL_TAG' },
    { feld: 'proteinG', titel: 'Eiweiß', einheit: 'g', nk: 1, ziel: 'PROTEIN_G_TAG' },
    { feld: 'fatG', titel: 'Fett', einheit: 'g', nk: 1 },
    { feld: 'sfaG', titel: 'Gesättigte Fettsäuren', einheit: 'g', nk: 1, ziel: 'SFA_G_TAG' },
    { feld: 'sfaProzent', titel: 'Gesättigte Fettsäuren, Anteil an der Energie', einheit: '%', nk: 1, ziel: 'SFA_PROZENT_ENERGIE' },
    { feld: 'carbsG', titel: 'Kohlenhydrate', einheit: 'g', nk: 1 },
    { feld: 'sugarG', titel: 'davon Zucker', einheit: 'g', nk: 1 },
    { feld: 'fiberG', titel: 'Ballaststoffe', einheit: 'g', nk: 1, ziel: 'FIBER_G_TAG' },
    { feld: 'fiberSolubleG', titel: 'davon lösliche Ballaststoffe', einheit: 'g', nk: 1 },
    { feld: 'cholesterolMg', titel: 'Cholesterin', einheit: 'mg', nk: 0, ziel: 'CHOLESTERIN_MG_TAG' },
    { feld: 'saltG', titel: 'Salz', einheit: 'g', nk: 2, ziel: 'SALZ_G_TAG' },
  ];

  function tagesSumme(eintraege) {
    return zettel({ tag: 'section', gruppe: 'summe' },
      h('h2', null, `Tagessumme · ${eintraege.length === 1 ? '1 Eintrag' : eintraege.length + ' Einträge'}`),
      h('div', { class: 'summen' }, TAGES_WERTE.map((w) => {
        const { wert, unvollstaendig } = tagessumme(eintraege, w.feld);
        const ziel = w.ziel ? zielwert(w.ziel) : null;
        // Ein Balken erscheint nur bei einem selbst eingetragenen Zielwert, ohne Farbe für „gut“ oder „schlecht“.
        return h('div', { class: 'summe' + (w.titel.startsWith('davon') ? ' eingerueckt' : '') },
          h('div', { class: 'titel' }, w.titel),
          h('div', null, h('span', { class: 'wert hand' }, wert == null ? '–' : zahl(wert, w.nk)), wert == null ? null : [' ', h('span', { class: 'einheit' }, w.einheit)]),
          ziel && ziel.value > 0 ? h('div', null, h('div', { class: 'balken' }, h('i', { style: { width: Math.min(100, (wert || 0) / ziel.value * 100).toFixed(1) + '%' } })), h('span', { class: 'neben' }, `dein Zielwert ${zahl(ziel.value, w.nk)} ${ziel.unit || w.einheit}`)) : null,
          unvollstaendig ? h('span', { class: 'neben' }, 'unvollständig') : null);
      })),
      eintraege.some((e) => TAGES_WERTE.some((w) => w.feld !== 'sfaProzent' && w.feld !== 'fiberSolubleG' && e[w.feld] == null))
        ? h('p', { class: 'klein', style: { margin: '10px 0 0' } }, '„unvollständig“: Mindestens ein Eintrag nennt diesen Wert nicht.') : null);
  }

  // --- Tagebuch ausfüllen (seit 0.11.0). Rechnung wie in der App: Naehrwerte.fuerGramm, RezeptRechnung,
  // ergaenzeFehlende, Zusatz und PlanAbgleich. Fehlende Werte bleiben leer, es wird nichts geschätzt oder bewertet.

  const BLS_QUELLE = 'Nährwerte: Max Rubner-Institut (2025): Bundeslebensmittelschlüssel (BLS), Version 4.0 — Deutsche Nährstoffdatenbank. Lizenz CC BY 4.0. Eigene und gescannte Lebensmittel kommen aus der App (gescannte: Open Food Facts, ODbL).';
  const WERTE = ['kcal', 'proteinG', 'fatG', 'sfaG', 'carbsG', 'sugarG', 'fiberG', 'fiberSolubleG', 'cholesterolMg', 'saltG'];
  // Weitere Nährwerte: Schlüssel im Textfeld `extra` → Spalte der BLS-Datei, in fester Reihenfolge (core/Zusatzwerte.kt).
  const ZUSATZ = {
    mufa: 'mufa_g', pufa: 'pufa_g', o3: 'omega3_g', o6: 'omega6_g', vd: 'vitamin_d_ug', b12: 'vitamin_b12_ug', vc: 'vitamin_c_mg', fol: 'folate_ug',
    ca: 'calcium_mg', mg: 'magnesium_mg', fe: 'iron_mg', k: 'potassium_mg', zn: 'zinc_mg', id: 'iodine_ug',
  };
  const BLS_SPALTEN = {
    kcal: 'kcal', proteinG: 'protein_g', fatG: 'fat_g', sfaG: 'sfa_g', carbsG: 'carbs_g', sugarG: 'sugar_g', fiberG: 'fiber_g',
    fiberSolubleG: 'fiber_soluble_g', cholesterolMg: 'cholesterol_mg', saltG: 'salt_g',
  };

  let bls = null, blsLaden = null;
  /** Lädt die Lebensmitteldaten einmal je Sitzung, erst wenn sie gebraucht werden. true = gerade neu geladen. */
  function ladeBls() {
    if (bls) return Promise.resolve(false);
    if (!blsLaden) {
      blsLaden = fetch('static/bls_foods.tsv', { credentials: 'same-origin' }).then(async (antwort) => {
        if (!antwort.ok) throw new Error('HTTP ' + antwort.status);
        const zeilen = (await antwort.text()).replace(/^\uFEFF/, '').split(/\r?\n/);
        const spalte = new Map(zeilen[0].split('\t').map((n, i) => [n.trim(), i]));
        const karte = new Map();
        for (const z of zeilen.slice(1)) {
          const teile = z.split('\t');
          const wort = (n) => (teile[spalte.get(n)] || '').trim();
          const wert = (n) => { const t = wort(n); const v = t ? Number(t) : NaN; return Number.isFinite(v) && v >= 0 ? v : null; };
          if (!wort('code') || !wort('name')) continue;
          const f = { id: 'BLS:' + wort('code'), source: 'BLS', name: wort('name'), brand: '', zusatz: {} };
          for (const [feldName, n] of Object.entries(BLS_SPALTEN)) f[feldName] = wert(n);
          for (const [k, n] of Object.entries(ZUSATZ)) { const v = wert(n); if (v != null) f.zusatz[k] = v; }
          karte.set(f.id, f);
        }
        bls = karte;
        return true;
      }).catch(() => { blsLaden = null; meldung('Die Lebensmitteldaten konnten nicht geladen werden.', true); return false; });
    }
    return blsLaden;
  }

  const lebensmittel = (id) => (id ? (bls && bls.get(id)) || finde('foods', id) : null);
  const einheitVon = (e) => { const f = e.foodId ? finde('foods', e.foodId) : null; return f && f.perMl ? 'ml' : 'g'; };
  const anzeigeName = (f) => (f.brand && f.brand.trim() ? `${f.name} (${f.brand})` : f.name);
  const mal = (werte, faktor) => Object.fromEntries(WERTE.map((w) => [w, werte[w] == null ? null : werte[w] * faktor]));

  function leseZusatz(text) {
    const aus = {};
    for (const teil of String(text || '').split(';')) {
      const m = /^\s*([a-z0-9]{1,12})\s*=\s*([0-9.eE+-]+)\s*$/.exec(teil);
      const v = m ? Number(m[2]) : NaN;
      if (m && Number.isFinite(v) && v >= 0 && !(m[1] in aus)) aus[m[1]] = v;
    }
    return aus;
  }
  function schreibeZusatz(werte) {
    const rang = Object.keys(ZUSATZ);
    const platz = (k) => (rang.includes(k) ? rang.indexOf(k) : 99);
    const teile = Object.keys(werte).sort((a, b) => platz(a) - platz(b) || (a < b ? -1 : 1)).map((k) => `${k}=${String(Math.round(werte[k] * 1e4 + 1e-7) / 1e4)}`);
    return teile.length ? teile.join(';') : null;
  }
  const malZusatz = (werte, faktor) => Object.fromEntries(Object.entries(werte).map(([k, v]) => [k, v * faktor]));
  /** Weitere Nährwerte je 100 g. */
  function zusatzVon(f) {
    if (f.zusatz) return f.zusatz;
    const aus = leseZusatz(f.extra);
    if (f.mufaG != null) aus.mufa = f.mufaG;
    if (f.pufaG != null) aus.pufa = f.pufaG;
    return aus;
  }

  /** Werte je 100 g; bei gescannten Produkten fehlende Felder aus dem in der App zugeordneten BLS-Lebensmittel. */
  function je100(f) {
    const quelle = f.blsRefId && bls ? bls.get(f.blsRefId) : null;
    const werte = Object.fromEntries(WERTE.map((w) => [w, f[w] == null ? null : f[w]]));
    let ergaenzt = false;
    if (quelle) for (const w of WERTE) if (werte[w] == null && quelle[w] != null) { werte[w] = quelle[w]; ergaenzt = true; }
    return { werte, ergaenzt: ergaenzt ? quelle.name : null };
  }

  /** Nährwerte je Portion aus den Zutaten, denen in der App ein Lebensmittel und Gramm zugeordnet sind. */
  function rezeptWerte(r) {
    const zutaten = zutatenVon(r.id);
    const fertig = zutaten.map((z) => [z.grams, lebensmittel(z.foodId)]).filter(([g, f]) => g > 0 && f);
    const portionen = r.servings > 0 ? r.servings : 1;
    const jePortion = {};
    for (const w of WERTE) {
      const bekannt = fertig.filter(([, f]) => f[w] != null);
      jePortion[w] = bekannt.length ? bekannt.reduce((summe, [g, f]) => summe + f[w] * g / 100, 0) / portionen : null;
    }
    return { jePortion, zutaten: zutaten.length, zugeordnet: fertig.length, grammJePortion: fertig.reduce((summe, [g]) => summe + g, 0) / portionen };
  }
  function rezeptEintrag(r, portionen, datum, slot) {
    const n = rezeptWerte(r);
    return {
      date: datum, meal: slot, recipeId: r.id, foodId: null, grams: n.grammJePortion * portionen, ...mal(n.jePortion, portionen),
      name: n.zugeordnet ? r.title : `${r.title} (${zahl(portionen, 2)} ${portionen === 1 ? 'Portion' : 'Portionen'})`,
    };
  }
  const trageEin = (felder) => speichere('diary_entries', neueId(), felder);

  // Geplantes, das noch nicht bestätigt ist (PlanAbgleich): Es gibt kein eigenes Feld; ein passender Eintrag bestätigt.
  function ausgeblendet() {
    const grenze = isoTag(plusTage(new Date(), -90));
    return new Map(gemerkt('planAusgeblendet', '').split(',').map((t) => t.split(':')).filter(([tag, id]) => id && tag >= grenze).map(([tag, id]) => [id, tag]));
  }
  function blendeAus(id, tag) {
    const alle = ausgeblendet();
    if (tag) alle.set(id, tag); else alle.delete(id);
    merke('planAusgeblendet', Array.from(alle, ([k, t]) => `${t}:${k}`).join(','));
    zeichne(true);
  }
  function offenePlaene(iso, eintraege) {
    const weg = ausgeblendet();
    const kandidaten = aktiv('meal_plan').filter((p) => p.date === iso && !weg.has(p.id) && (p.recipeId ? finde('recipes', p.recipeId) : (p.text || '').trim()));
    const frei = eintraege.slice();
    const bestaetigt = new Set();
    const passt = (p, g) => (p.recipeId ? g.recipeId === p.recipeId : !g.recipeId && g.name.trim().toLowerCase() === p.text.trim().toLowerCase());
    for (const gleicherPlatz of [true, false]) {
      for (const p of kandidaten) {
        if (bestaetigt.has(p.id)) continue;
        const i = frei.findIndex((g) => (!gleicherPlatz || g.meal === p.slot) && passt(p, g));
        if (i >= 0) { frei.splice(i, 1); bestaetigt.add(p.id); }
      }
    }
    return kandidaten.filter((p) => !bestaetigt.has(p.id));
  }
  function geplantZeile(p, iso) {
    const r = p.recipeId ? finde('recipes', p.recipeId) : null;
    const anzahl = S.tagebuch.portionen[p.id] || 1;
    const stelle = (n) => { S.tagebuch.portionen[p.id] = Math.min(20, Math.max(0.5, n)); zeichne(true); };
    const kcal = r ? rezeptWerte(r).jePortion.kcal : null;
    const name = r ? r.title : p.text.trim();
    return zettel({ papier: 'grau', class: 'streifen geplant' },
      h('span', { class: 'mitte' }, h('span', { class: 'haupt hand' }, name),
        h('span', { class: 'neben' }, 'geplant · ' + (!r ? 'ohne Rezept, wird ohne Nährwerte eingetragen' : kcal == null ? 'Nährwerte nicht berechenbar' : `${zahl(kcal * anzahl, 0)} kcal`))),
      r ? h('span', { class: 'zaehler' },
        symbolknopf('minus', 'Weniger Portionen', () => stelle(anzahl - 0.5), true, { disabled: anzahl <= 0.5 }),
        h('b', { 'aria-label': `${zahl(anzahl, 1)} Portionen` }, zahl(anzahl, 1)),
        symbolknopf('plus', 'Mehr Portionen', () => stelle(anzahl + 0.5), true)) : null,
      knopf('Gegessen', 'primaer', () => tu(async () => {
        await ladeBls();
        await trageEin(r ? rezeptEintrag(r, anzahl, iso, p.slot) : { date: iso, meal: p.slot, name, grams: 0 });
      })),
      symbolknopf('schliessen', `${name}: nicht gegessen, hier ausblenden`, () => blendeAus(p.id, iso), true));
  }

  /** Vorschau der Werte im Dialog. */
  function werteListe(werte) {
    return h('dl', { class: 'werteliste' }, TAGES_WERTE.filter((w) => w.feld !== 'sfaProzent').map((w) => [
      h('dt', { class: w.titel.startsWith('davon') ? 'ein' : null }, w.titel), h('dd', null, werte[w.feld] == null ? '–' : `${zahl(werte[w.feld], w.nk)} ${w.einheit}`)]));
  }

  /** Suche nach Lebensmitteln und Rezepten; ohne Eingabe das zuletzt Gegessene. */
  function lebensmittelWaehlen(iso, slot) {
    const { zeile, input } = eingabefeld('suche', { type: 'search', enterkeyhint: 'search', placeholder: 'Lebensmittel oder Rezept', 'aria-label': 'Lebensmittel oder Rezept suchen' });
    const ort = h('ul', { class: 'trefferliste' });
    const quelle = { BLS: 'BLS', OFF: 'Open Food Facts', EIGEN: 'eigenes Lebensmittel' };
    const weiter = (fn) => () => { f.schliessen(); fn(); };
    const zeileF = (x, gramm) => h('li', null, h('button', { type: 'button', onclick: weiter(() => mengeWaehlen(x, iso, slot, gramm)) },
      h('span', { class: 'haupt' }, anzeigeName(x)), h('span', { class: 'neben' }, `${quelle[x.source] || x.source} · ${x.kcal == null ? '–' : zahl(x.kcal, 0)} kcal je 100 ${x.perMl ? 'ml' : 'g'}`)));
    const zeileR = (r) => h('li', null, h('button', { type: 'button', onclick: weiter(() => portionenWaehlen(r, iso, slot)) },
      h('span', { class: 'haupt' }, r.title), h('span', { class: 'neben' }, 'Rezept · ' + rezeptUnterzeile(r))));
    const ueber = (t) => h('li', { class: 'ueber' }, t);
    function zeige() {
      const text = input.value.trim();
      const woerter = norm(text).split(/[\s,;]+/).filter(Boolean).slice(0, 4);
      if (!woerter.length) {
        const gesehen = new Set();
        const zuletzt = [];
        for (const e of aktiv('diary_entries').sort((a, b) => b.date.localeCompare(a.date) || (b.updatedAt || 0) - (a.updatedAt || 0))) {
          const x = e.foodId ? lebensmittel(e.foodId) : e.recipeId ? finde('recipes', e.recipeId) : null;
          if (!x || gesehen.has(x.id)) continue;
          gesehen.add(x.id);
          zuletzt.push(e.foodId ? zeileF(x, e.grams) : zeileR(x));
          if (zuletzt.length >= 15) break;
        }
        ort.replaceChildren(...(zuletzt.length ? [ueber('Zuletzt gegessen'), ...zuletzt] : [h('li', { class: 'leer' }, 'Name eintippen, z. B. „Haferflocken“.')]));
        return;
      }
      const passt = (t) => woerter.every((w) => t.includes(w));
      const rang = (t) => (t.startsWith(woerter[0]) ? 0 : t.includes(' ' + woerter[0]) ? 1 : 2);
      const rezepte = aktiv('recipes').filter((r) => passt(norm(r.title))).slice(0, 8);
      const eigene = new Set(aktiv('diary_entries').map((e) => e.foodId).filter(Boolean));
      const treffer = [];
      for (const x of [...aktiv('foods'), ...(bls ? bls.values() : [])]) {
        if (x.suchtext == null) Object.defineProperty(x, 'suchtext', { value: norm(`${x.name} ${x.brand || ''}`) });
        if (passt(x.suchtext)) treffer.push([eigene.has(x.id) ? 0 : 1, rang(x.suchtext), x.name.length, x]);
      }
      treffer.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3].name.localeCompare(b[3].name, 'de'));
      ort.replaceChildren(...[
        rezepte.length ? [ueber('Rezepte'), rezepte.map(zeileR)] : [],
        treffer.length ? [ueber('Lebensmittel'), treffer.slice(0, 60).map((t) => zeileF(t[3]))] : [],
        treffer.length > 60 ? h('li', { class: 'ueber' }, `60 von ${treffer.length} gezeigt – genauer eintippen.`) : [],
        bls ? h('li', null, h('button', { type: 'button', onclick: weiter(() => tu(() => trageEin({ date: iso, meal: slot, name: text, grams: 0 }))) },
          h('span', { class: 'haupt' }, `„${text}“ ohne Nährwerte eintragen`))) : ueber('Lebensmitteldaten werden geladen …'),
      ].flat(Infinity));
    }
    input.addEventListener('input', zeige);
    const f = fenster({
      titel: `${SLOT_NAME[slot]} – was gab es?`,
      inhalt: h('div', null, zeile, ort, h('p', { class: 'klein' }, BLS_QUELLE)),
      knoepfe: [{ text: 'Abbrechen' }],
    });
    zeige();
    ladeBls().then(() => { if (f.el.open) zeige(); });
  }

  function mengeWaehlen(x, iso, slot, vorschlag) {
    const einheit = x.perMl ? 'ml' : 'g';
    const n = je100(x);
    const start = vorschlag > 0 ? vorschlag : x.portionG > 0 ? x.portionG : 100;
    const menge = h('input', { type: 'text', inputmode: 'decimal', value: zahl(start, 1), required: true, autocomplete: 'off' });
    const mahlzeit = auswahl(SLOTS, slot);
    const ort = h('div');
    const zeige = () => { const g = leseZahl(menge.value); ort.replaceChildren(werteListe(mal(n.werte, g > 0 ? g / 100 : 0))); };
    menge.addEventListener('input', zeige);
    zeige();
    fenster({
      titel: anzeigeName(x),
      inhalt: h('div', { class: 'felder' }, h('div', { class: 'felder zwei' }, feld(`Menge in ${einheit}`, menge), feld('Mahlzeit', mahlzeit)), ort,
        n.ergaenzt ? h('p', { class: 'klein', style: { margin: 0 } }, `Fehlende Werte geschätzt aus BLS: ${n.ergaenzt}.`) : null),
      knoepfe: [{ text: 'Abbrechen' }, {
        text: 'Eintragen', primaer: true,
        aktion: async () => {
          const g = leseZahl(menge.value);
          if (!(g > 0)) { meldung('Bitte die Menge als Zahl angeben.', true); menge.focus(); return false; }
          await trageEin({ date: iso, meal: mahlzeit.value, name: anzeigeName(x), grams: g, foodId: x.id, recipeId: null, ...mal(n.werte, g / 100), extra: schreibeZusatz(malZusatz(zusatzVon(x), g / 100)) });
        },
      }],
    });
    menge.select();
  }

  function portionenWaehlen(r, iso, slot) {
    const n = rezeptWerte(r);
    const portionen = h('input', { type: 'text', inputmode: 'decimal', value: '1', required: true, autocomplete: 'off' });
    const mahlzeit = auswahl(SLOTS, slot);
    const ort = h('div');
    const zeige = () => { const p = leseZahl(portionen.value); ort.replaceChildren(werteListe(mal(n.jePortion, p > 0 ? p : 0))); };
    portionen.addEventListener('input', zeige);
    zeige();
    fenster({
      titel: r.title,
      inhalt: h('div', { class: 'felder' }, h('div', { class: 'felder zwei' }, feld('Portionen', portionen), feld('Mahlzeit', mahlzeit)), ort,
        n.zugeordnet < n.zutaten ? h('p', { class: 'klein', style: { margin: 0 } }, `Unvollständig: ${n.zugeordnet} von ${n.zutaten} Zutaten sind einem Lebensmittel zugeordnet. Zuordnen geht in der App beim Rezept.`) : null),
      knoepfe: [{ text: 'Abbrechen' }, {
        text: 'Eintragen', primaer: true,
        aktion: async () => {
          const p = leseZahl(portionen.value);
          if (!(p > 0)) { meldung('Bitte die Portionen als Zahl angeben.', true); portionen.focus(); return false; }
          await trageEin(rezeptEintrag(r, p, iso, mahlzeit.value));
        },
      }],
    });
    portionen.select();
  }

  function eintragBearbeiten(e) {
    const einheit = einheitVon(e);
    const menge = e.grams > 0 ? h('input', { type: 'text', inputmode: 'decimal', value: zahl(e.grams, 1), autocomplete: 'off' }) : null;
    const mahlzeit = auswahl(SLOTS, e.meal);
    const tag = h('input', { type: 'date', value: e.date, required: true });
    const ort = h('div');
    // Unveränderte Anzeige (gerundet) ändert die gespeicherte Menge nicht.
    const gramm = () => (!menge || menge.value.trim() === zahl(e.grams, 1) ? e.grams : leseZahl(menge.value));
    const faktor = () => (e.grams > 0 && gramm() > 0 ? gramm() / e.grams : 1);
    const zeige = () => ort.replaceChildren(werteListe(mal(e, faktor())));
    if (menge) menge.addEventListener('input', zeige);
    zeige();
    fenster({
      titel: e.name,
      inhalt: h('div', { class: 'felder' }, h('div', { class: 'felder zwei' }, menge ? feld(`Menge in ${einheit}`, menge) : null, feld('Mahlzeit', mahlzeit)), feld('Tag', tag), ort),
      links: { text: 'Löschen', aktion: async () => { if (!(await bestaetige('Eintrag löschen?', `„${e.name}“ wird aus dem Tagebuch gelöscht.`))) return false; await loesche('diary_entries', e.id); } },
      knoepfe: [{ text: 'Abbrechen' }, {
        text: 'Speichern', primaer: true,
        aktion: async () => {
          const g = gramm();
          if (menge && !(g > 0)) { meldung('Bitte die Menge als Zahl angeben.', true); menge.focus(); return false; }
          if (!ausIso(tag.value)) { tag.focus(); return false; }
          const felder = {};
          if (g !== e.grams) Object.assign(felder, { grams: g }, mal(e, g / e.grams), { extra: e.extra ? schreibeZusatz(malZusatz(leseZusatz(e.extra), g / e.grams)) : null });
          if (mahlzeit.value !== e.meal) felder.meal = mahlzeit.value;
          if (tag.value !== e.date) felder.date = tag.value;
          if (Object.keys(felder).length) await speichere('diary_entries', e.id, felder);
        },
      }],
    });
  }

  ANSICHTEN.tagebuch = function () {
    if (S.tagebuch.verlauf) {
      setzeKopf({ titel: 'Verlauf', zurueck });
      return h('div', null, personZeile(), tagebuchTeil(), festerHinweis(), h('div', { class: 'unten' }));
    }
    const iso = S.tagebuch.datum;
    const d = ausIso(iso);
    const eintraege = aktiv('diary_entries').filter((e) => e.date === iso);
    const wechsel = (n) => { S.tagebuch.datum = isoTag(plusTage(d, n)); zeichne(true); };
    setzeKopf({ titel: 'Tagebuch', knoepfe: [symbolknopf('verlauf', 'Verlauf der letzten 14 Tage', () => oeffne(() => { S.tagebuch.verlauf = true; }))] });
    const heute = heuteIso();
    const gestern = isoTag(plusTage(new Date(), -1));
    const vorsatz = iso === heute ? 'Heute · ' : iso === gestern ? 'Gestern · ' : '';
    const mengeText = (e) => (e.grams > 0 ? `${zahl(e.grams, 0)} ${einheitVon(e)}` : null);
    const eintrag = (e) => zettel({ tag: 'button', type: 'button', class: 'streifen', onclick: () => eintragBearbeiten(e), 'aria-label': `${e.name} bearbeiten` },
      h('span', { class: 'mitte' }, h('span', { class: 'haupt hand' }, e.name),
        h('span', { class: 'neben' }, [mengeText(e), e.proteinG != null ? `Eiweiß ${zahl(e.proteinG, 1)} g` : null, e.sfaG != null ? `ges. Fettsäuren ${zahl(e.sfaG, 1)} g` : null].filter(Boolean).join(' · '))),
      h('span', { class: 'rechts betrag' }, e.kcal == null ? '–' : `${zahl(e.kcal, 0)} kcal`));
    const plaene = offenePlaene(iso, eintraege);
    if (plaene.some((p) => p.recipeId)) ladeBls().then((neu) => { if (neu) zeichne(); });
    const bekannt = new Set(SLOTS.map(([slot]) => slot));
    const mahlzeit = (slot, name, l, geplant) => {
      const kcal = tagessumme(l, 'kcal').wert;
      return [
        gruppenTitel(name, kcal == null ? null : h('span', { class: 'klein' }, `${zahl(kcal, 0)} kcal`), slot ? symbolknopf('plus', `Zu ${name} hinzufügen`, () => lebensmittelWaehlen(iso, slot)) : null),
        l.length || geplant.length ? bogen('m-' + name, null, l.map(eintrag).concat(geplant.map((p) => geplantZeile(p, iso)))) : null,
      ];
    };
    const weitere = eintraege.filter((e) => !bekannt.has(e.meal));
    return h('div', { class: 'schmal' },
      h('div', { class: 'tagwahl' },
        symbolknopf('links', 'Vorheriger Tag', () => wechsel(-1)),
        h('div', { class: 'tagtext', 'aria-live': 'polite' }, vorsatz + new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d)),
        iso === heute ? null : knopf('Heute', 'text', () => { S.tagebuch.datum = heute; zeichne(true); }),
        symbolknopf('rechts', 'Nächster Tag', () => wechsel(1))),
      personZeile(), tagesSumme(eintraege),
      SLOTS.map(([slot, name]) => mahlzeit(slot, name, eintraege.filter((e) => e.meal === slot), plaene.filter((p) => p.slot === slot))),
      weitere.length ? mahlzeit(null, 'Weitere', weitere, []) : null,
      eintraege.length || plaene.length ? null : h('p', { class: 'leer' }, 'Für diesen Tag ist noch nichts eingetragen. Mit + neben einer Mahlzeit kommt etwas dazu. Was im Essensplan steht, erscheint hier zum Bestätigen.'),
      festerHinweis(), h('div', { class: 'unten' }));
  };

  /** Löschweg: alle Gesundheitsdaten im Add-on physisch löschen (POST ui/api/health/purge). */
  async function gesundheitsdatenLoeschen() {
    const ok = await bestaetige('Alle Gesundheitsdaten im Add-on löschen?',
      'Tagebuch, Körperwerte, Laborwerte, Zielwerte und daraus gespeicherte KI-Antworten werden endgültig aus dem Add-on entfernt. ' +
      'Bereits erstellte Home-Assistant-Sicherungen (auch in der Nabu-Casa-Cloud) enthalten sie weiter. ' +
      'Ein Handy mit eingeschaltetem Schalter „Gesundheitsdaten mit Home Assistant abgleichen“ lädt seine Daten beim nächsten Abgleich wieder hoch – vorher dort ausschalten. ' +
      'Auf den Handys bleiben die Daten erhalten.', 'Endgültig löschen');
    if (!ok) return;
    await tu(async () => {
      S.schreibt++;
      try {
        const antwort = await api('POST', 'ui/api/health/purge', {});
        for (const t of GESUNDHEIT) S.t[t] = [];
        S.ki.daten = null;
        const n = antwort && Number.isFinite(antwort.deleted) ? antwort.deleted : 0;
        meldung(n === 1 ? 'Ein Datensatz gelöscht.' : `${n} Datensätze gelöscht.`);
      } catch (e) {
        meldung(e.message, true);
        throw e;
      } finally {
        S.schreibt--;
      }
    });
  }

  function loeschTeil() {
    return [
      h('hr'),
      h('p', { class: 'klein', style: { margin: '0 0 8px' } },
        'Löschen entfernt alle Gesundheitsdaten aus dem Add-on, nicht aus bereits erstellten Home-Assistant-Sicherungen. ' +
        'Ein Handy mit eingeschaltetem Abgleich-Schalter lädt seine Daten beim nächsten Abgleich wieder hoch.'),
      h('div', { style: { marginLeft: '-12px' } }, knopf('Alle Gesundheitsdaten im Add-on löschen', 'gefahr', gesundheitsdatenLoeschen, 'loeschen')),
    ];
  }

  // ---------------------------------------------------------------------------------------------
  // KI-Zugriff: Was die eigene KI in Home Assistant lesen darf. Facendia ruft keine KI auf und wertet nichts aus; die Frage
  // stellt der Nutzer in seiner KI, die Antwort kann er hier einfügen und mit Datum speichern.
  // ---------------------------------------------------------------------------------------------

  async function ladeKi() {
    const k = S.ki;
    if (k.laedt) return;
    k.laedt = true;
    try {
      k.daten = await api('GET', 'ui/api/ki');
      k.fehler = null;
      if (k.skill == null) k.skill = k.daten.skill;
    } catch (e) {
      k.fehler = e.message;
    } finally {
      k.laedt = false;
    }
    if (S.bereich === 'ki') zeichne();
  }
  async function kiAktion(methode, pfad, daten, danach) {
    try {
      danach(await api(methode, pfad, daten));
      zeichne(true);
    } catch (e) { meldung(e.message, true); }
  }
  async function kiVorschau() {
    try {
      const { text } = await api('GET', `ui/api/ki/preview?from=${isoTag(plusTage(new Date(), -29))}&to=${heuteIso()}`);
      fenster({ titel: 'Lesbar für deine KI', inhalt: h('div', null, h('p', { class: 'klein' }, 'Beispiel: die letzten 30 Tage aus allen freigegebenen Datenarten.'), h('div', { class: 'vorwrap klein' }, text)), knoepfe: [{ text: 'Schließen', primaer: true }] });
    } catch (e) { meldung(e.message, true); }
  }
  function kiAntwortSpeichern() {
    const quelle = h('input', { type: 'text', maxlength: 100, autocomplete: 'off' });
    const frage = h('textarea', { rows: 2, maxlength: 2000 });
    const text = h('textarea', { rows: 8 });
    fenster({
      titel: 'Antwort speichern',
      inhalt: h('div', null, h('p', { class: 'klein' }, 'Kopiere die Antwort aus deiner KI hierher. Facendia speichert sie mit Datum und Uhrzeit.'),
        feld('Antwort der KI', text), feld('Welche KI? (freiwillig)', quelle), feld('Deine Frage (freiwillig)', frage)),
      knoepfe: [{ text: 'Abbrechen' }, { text: 'Mit Datum speichern', primaer: true, aktion: async () => {
        if (!text.value.trim()) { meldung('Bitte zuerst die Antwort einfügen.', true); return false; }
        try {
          S.ki.daten.notes = (await api('POST', 'ui/api/ki/notes', { source: quelle.value, question: frage.value, text: text.value })).notes;
          return true;
        } catch (e) { meldung(e.message, true); return false; }
      } }],
    });
  }
  /** Antwort ohne Markdown-Zeichen: Überschriften und Fettes so hervorgehoben, wie die KI es gesetzt hat. */
  function kiText(text) {
    return h('div', { class: 'vorwrap' }, String(text).split('\n').map((roh) => {
      const kopf = /^\s*#{1,6}\s+/.test(roh);
      const z = roh.replace(/^\s*#{1,6}\s+/, '').replace(/^(\s*)[*-]\s+/, '$1• ');
      const teile = z.split(/\*\*(.+?)\*\*/g).map((t, i) => (i % 2 ? h('strong', null, t) : t));
      return h('div', { class: kopf ? 'fett' : null }, z.trim() ? teile : '\u00a0');
    }));
  }
  function kiNotiz(n) {
    return zettel({ gruppe: 'ki-' + n.id, class: 'abstand' },
      h('h2', null, msDatumZeit(n.at) + ' Uhr'),
      h('p', { class: 'klein', style: { margin: '0 0 8px' } }, `KI: ${n.source || 'nicht angegeben'}`, n.question ? [h('br'), `Frage: ${n.question}`] : null),
      kiText(n.text),
      h('p', { class: 'klein', style: { margin: '10px 0 0' } }, 'Antwort einer KI, von dir gespeichert. Facendia hat sie nicht erstellt und nicht geprüft. Sie kann falsch sein.'),
      h('div', { style: { margin: '8px 0 0 -12px' } }, knopf('Löschen', 'text', async () => {
        if (await bestaetige('Antwort löschen?', `Die Antwort vom ${msDatumZeit(n.at)} Uhr wird endgültig gelöscht.`)) {
          await kiAktion('DELETE', 'ui/api/ki/notes/' + n.id, undefined, () => { S.ki.daten.notes = S.ki.daten.notes.filter((x) => x.id !== n.id); });
        }
      })));
  }

  ANSICHTEN.ki = function () {
    const k = S.ki;
    setzeKopf({ titel: 'KI-Zugriff', zurueck });
    if (!k.daten) {
      if (!k.fehler) ladeKi();
      return h('div', { class: 'schmal' }, h('p', { class: 'leer' }, k.fehler || 'Lädt …'),
        k.fehler ? knopf('Erneut versuchen', 'primaer', () => { k.fehler = null; zeichne(true); }, 'neu') : null);
    }
    const d = k.daten;
    const frei = (x) => d.released.includes(x.id);
    async function schalte(x) {
      const an = !frei(x);
      if (an && x.health && !(await bestaetige(`„${x.title}“ freigeben?`,
        'Das sind Gesundheitsdaten. Fragst du deine KI danach, liest sie diese Werte. Läuft sie bei einem Anbieter im Internet, gehen sie dorthin, und es gelten dessen Bedingungen.', 'Freigeben'))) return;
      await gibFrei(an ? [...d.released, x.id] : d.released.filter((a) => a !== x.id), d.healthConnect);
    }
    const gibFrei = (arten, hc) => kiAktion('PUT', 'ui/api/ki/access', { kinds: arten, healthConnect: hc }, (a) => { d.released = a.released; d.healthConnect = a.healthConnect; });
    async function schalteHealthConnect(ev) {
      ev.preventDefault();
      if (!d.healthConnect && !(await bestaetige('Werte aus Health Connect freigeben?',
        'Deine KI kann dann auch Werte lesen, die deine Handy-App aus Health Connect übernommen hat, zum Beispiel von einer Waage oder Uhr. ' +
        'Läuft sie bei einem Anbieter im Internet, gehen die Werte dorthin. Google beschränkt die Weitergabe von Daten aus Health Connect stark. Du entscheidest das für deine eigenen Daten selbst.', 'Freigeben'))) return;
      await gibFrei(d.released, !d.healthConnect);
    }
    return h('div', { class: 'schmal' },
      zettel({ tag: 'p', papier: 'grau', gruppe: 'ki-hinweis', role: 'note', style: { margin: '0 0 12px' } },
        'Hier legst du fest, was deine KI in Home Assistant lesen darf. Fragen stellst du dort im Chat deines Assistenten. Facendia ruft selbst keine KI auf und wertet nichts aus.'),
      gruppenTitel('Darf gelesen werden'),
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Freigegebene Daten' }, d.kinds.map((x) => h('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(frei(x)), onclick: () => schalte(x),
      }, x.title))),
      h('p', { class: 'erklaerung' }, d.released.length
        ? 'Gilt nur für dich und nur zum Lesen.' + (frei({ id: 'koerper' }) ? '' : ' Werte aus Health Connect sind nicht dabei.')
        : 'Noch nichts freigegeben. Tippe an, was deine KI lesen darf. Es gilt nur für dich und nur zum Lesen.'),
      frei({ id: 'koerper' }) ? h('label', { class: 'ki-zusatz' },
        h('input', { type: 'checkbox', checked: d.healthConnect, onclick: schalteHealthConnect }),
        h('span', null, 'Auch Körperwerte aus Health Connect', h('br'), h('span', { class: 'klein' }, 'Sonst liest deine KI nur, was du von Hand eingetragen hast.'))) : null,
      d.released.length ? h('div', { class: 'ki-knoepfe' }, knopf('Ansehen, was lesbar ist', 'umriss', kiVorschau)) : null,
      h('details', { class: 'ki-skill' },
        h('summary', null, 'So verbindest du deine KI'),
        h('ol', { class: 'ki-schritte' },
          h('li', null, 'Facendia-Integration ab Version 0.5.0 einrichten.'),
          h('li', null, 'In Home Assistant unter Einstellungen → Geräte & Dienste einen KI-Assistenten einrichten, zum Beispiel Anthropic, OpenAI oder Ollama (läuft auf eigener Hardware).'),
          h('li', null, 'In den Einstellungen dieses Assistenten bei „Home Assistant steuern“ die Schnittstelle „Facendia“ auswählen.'),
          h('li', null, 'Den Assistenten im Chat fragen, zum Beispiel: „Was gab es in den letzten zwei Wochen zum Abendessen?“')),
        h('p', { class: 'erklaerung' }, 'Tipp: Lege dafür einen eigenen Assistenten an, der nur Facendia bekommt und keine Geräte steuert.')),
      h('details', { class: 'ki-skill', open: k.skillOffen, ontoggle: (ev) => { k.skillOffen = ev.target.open; } },
        h('summary', null, d.skillOwn ? 'Skill anpassen (eigene Fassung)' : 'Skill anpassen'),
        h('p', { class: 'erklaerung' }, 'Der Skill sagt deiner KI, wie sie vorgehen soll. Er gilt nur für dich. Schreib zum Beispiel hinein, wie viele Personen mitessen, was du nicht magst oder wie lang die Antwort sein soll.'),
        feld('Anleitung für deine KI', h('textarea', { rows: 14, maxlength: 8000, 'data-fokus': 'ki-skill', value: k.skill, oninput: (ev) => { k.skill = ev.target.value; } })),
        knopf('Skill speichern', 'umriss', () => kiAktion('PUT', 'ui/api/ki/skill', { text: k.skill }, () => { k.skill = null; k.daten = null; meldung('Skill gespeichert.'); })),
        d.skillOwn ? knopf('Vorgabe wiederherstellen', 'text', async () => {
          if (await bestaetige('Vorgabe wiederherstellen?', 'Deine eigene Fassung des Skills geht dabei verloren.', 'Wiederherstellen')) {
            await kiAktion('PUT', 'ui/api/ki/skill', { text: null }, () => { k.skill = null; k.daten = null; });
          }
        }) : null),
      gruppenTitel('Gespeicherte Antworten'),
      h('div', { class: 'ki-knoepfe' }, knopf('Antwort einfügen und speichern', 'umriss', kiAntwortSpeichern, 'plus')),
      d.notes.length ? d.notes.map(kiNotiz) : h('p', { class: 'erklaerung' }, 'Noch keine.'),
      h('div', { class: 'unten' }));
  };

  // ---------------------------------------------------------------------------------------------
  // Mehr: Info, Einstellungen-Hinweise, eigene Lebensmittel (nur lesen)
  // ---------------------------------------------------------------------------------------------

  ANSICHTEN.mehr = function () {
    const info = S.info || {};
    const gesundheit = !!info.health;
    const foods = aktiv('foods').sort((a, b) => String(a.name).localeCompare(String(b.name), 'de'));
    setzeKopf({ titel: 'Info und Einstellungen', zurueck });
    const { zeile, input } = eingabefeld('suche', { type: 'search', enterkeyhint: 'search', value: S.mehr.suche, 'data-fokus': 'mehr', placeholder: 'Name, Marke oder Barcode', 'aria-label': 'Lebensmittel suchen' });
    zeile.classList.add('eingabe-oben');
    const ort = h('div');
    const n100 = (v, nk) => (v == null ? '–' : zahl(v, nk));
    function ergebnis() {
      const q = norm(S.mehr.suche);
      const treffer = q ? foods.filter((f) => norm(f.name).includes(q) || norm(f.brand).includes(q) || String(f.barcode || '').includes(q)) : foods;
      if (!foods.length) return h('p', { class: 'leer' }, 'Noch keine eigenen oder gescannten Lebensmittel.');
      if (!treffer.length) return h('p', { class: 'leer' }, 'Nichts gefunden.');
      return zettel({ gruppe: 'lebensmittel' }, h('div', { class: 'tabelle-rahmen' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Marke'), h('th', null, 'Quelle'), h('th', { class: 'z' }, 'kcal'), h('th', { class: 'z' }, 'Fett g'), h('th', { class: 'z' }, 'Ges. FS g'), h('th', { class: 'z' }, 'Ballaststoffe g'), h('th', null, 'Barcode'))),
        h('tbody', null, treffer.slice(0, 200).map((f) => h('tr', null,
          h('td', { style: { whiteSpace: 'normal' } }, f.perMl ? `${f.name} (je 100 ml)` : f.name), h('td', null, f.brand || ''),
          h('td', null, f.source === 'OFF' ? 'Open Food Facts' : f.source === 'EIGEN' ? 'eigen' : f.source || ''),
          h('td', { class: 'z' }, n100(f.kcal, 0)), h('td', { class: 'z' }, n100(f.fatG, 1)), h('td', { class: 'z' }, n100(f.sfaG, 1)),
          h('td', { class: 'z' }, n100(f.fiberG, 1)), h('td', null, f.barcode || '')))))));
    }
    input.addEventListener('input', () => { S.mehr.suche = input.value; ort.replaceChildren(ergebnis()); });
    ort.append(ergebnis());
    const hatOff = foods.some((f) => f.source === 'OFF');
    return h('div', null,
      bogen('info', null, [zettel({ tag: 'section' },
        h('h2', null, 'Facendia-Add-on'),
        h('p', { style: { margin: '0 0 6px' } }, `Version ${info.version || 'unbekannt'}`, info.user ? ` · angemeldet als ${info.user}` : ''),
        h('p', { class: 'klein', style: { margin: '0 0 6px' } }, S.geladenAm ? `Zuletzt geladen: ${msDatumZeit(S.geladenAm)}. Die Seite lädt alle 20 Sekunden und beim Zurückkehren neu.` : ''),
        h('p', { class: 'klein', style: { margin: 0 } }, 'Die App auf dem Handy gleicht mit diesem Add-on ab. Was du hier änderst, erscheint beim nächsten Abgleich in der App – und umgekehrt.'),
        h('div', { style: { marginTop: '10px' } }, knopf('Jetzt neu laden', 'umriss', () => laden(false), 'neu'))),
      zettel({ tag: 'section', papier: 'grau' },
        h('h2', null, 'Gesundheitsdaten'),
        gesundheit
          ? h('div', null,
            h('p', { style: { margin: 0 } }, 'Eingeschaltet: Körperwerte, Laborwerte, Tagebuch und Zielwerte werden mit Home Assistant abgeglichen und erscheinen unter „Tagebuch“ und „Körper“.'),
            info.persons && info.person
              ? h('p', { class: 'klein', style: { margin: '6px 0 0' } }, `Getrennt nach Person: Du siehst die Gesundheitsdaten von „${info.person}“.`)
              : null,
            loeschTeil())
          : info.healthOption && info.persons && !info.person
            ? h('p', { style: { margin: 0 } }, 'Das Add-on trennt Gesundheitsdaten nach Person, dein Benutzer ist aber keiner Person zugeordnet. In der Add-on-Option ‚gesundheitsdaten_personen‘ deinen Anmeldenamen bei der passenden Person eintragen.')
          : info.healthOption
            ? h('p', { style: { margin: 0 } }, 'Gesundheitsdaten sind für deinen Benutzer nicht freigegeben (Add-on-Option ‚gesundheitsdaten_benutzer‘).')
            : h('div', null,
            h('p', { style: { margin: '0 0 6px' } }, 'Ausgeschaltet. Gesundheitsdaten bleiben dann nur auf dem Handy.'),
            h('p', { class: 'klein', style: { margin: 0 } }, 'Einschalten an zwei Stellen: in der App unter Einstellungen → Verbindung zum Home Assistant Add-on → „Gesundheitsdaten mit Home Assistant abgleichen“ und im Add-on unter Einstellungen → Konfiguration die Option „gesundheitsdaten“. Danach erscheinen hier „Tagebuch“ und „Körper“.')))]),
      gruppenTitel('KI-Zugriff'),
      h('p', { class: 'erklaerung' }, info.ki
        ? 'Eingeschaltet. Unter ⋮ → KI-Zugriff legst du fest, was deine KI in Home Assistant lesen darf.'
        : 'Ausgeschaltet. Mit der Add-on-Option „ki_zugriff“ kann eine KI, die du in Home Assistant eingerichtet hast, freigegebene Aufzeichnungen lesen. Danach das Add-on neu starten.'),
      gruppenTitel('Eigene und gescannte Lebensmittel'),
      h('p', { class: 'erklaerung' }, 'Werte je 100 g, bei Getränken je 100 ml. Nur zum Nachlesen; angelegt werden sie in der App.'),
      zeile, ort,
      hatOff ? h('p', { class: 'erklaerung abstand' }, 'Gescannte Produkte stammen aus Open Food Facts (openfoodfacts.org), Datenbank unter der Open Database License (ODbL), Inhalte unter Database Contents License.') : null,
      gruppenTitel('Nährwerte im Tagebuch'),
      h('p', { class: 'erklaerung' }, BLS_QUELLE),
      gruppenTitel('Lizenz und Quellcode'),
      h('p', { class: 'erklaerung' }, '© 2026 Markus Reza Tain - Smart Solutions. Freie Software unter der GNU Affero General Public License 3 (AGPL-3.0), ohne Gewährleistung, soweit gesetzlich zulässig. ', h('a', { href: 'https://github.com/smarthome-assistant/facendia-addon', target: '_blank', rel: 'noopener' }, 'Quellcode und Lizenz')),
      gruppenTitel('Schriften und Symbole'),
      h('p', { class: 'erklaerung' }, 'Schriften Nunito Sans (', h('a', { href: 'static/nunito-sans-OFL.txt', target: '_blank', rel: 'noopener' }, 'Lizenz'), ') und Caveat (', h('a', { href: 'static/caveat-OFL.txt', target: '_blank', rel: 'noopener' }, 'Lizenz'), '), SIL Open Font License. Symbole der Artikel: eigene Zeichnungen. Bedienzeichen: Material-Symbole von Google, Apache-Lizenz 2.0. ', h('a', { href: 'static/lizenzen.txt', target: '_blank', rel: 'noopener' }, 'Alle Lizenztexte')),
      h('div', { class: 'unten' }));
  };

  // ---------------------------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------------------------

  function start() {
    const mehrKnopf = document.getElementById('mehr-knopf');
    mehrKnopf.append(icon('mehr'));
    mehrKnopf.addEventListener('click', () => menue(mehrKnopf, [
      ...mehrEintraege, ...(mehrEintraege.length ? ['-'] : []),
      ...(S.info && S.info.ki ? [{ text: 'KI-Zugriff', aktion: () => { S.ki.daten = null; geheZu('ki'); } }] : []),
      { text: 'Neu laden', aktion: () => laden(false) },
      { text: 'Info und Einstellungen', aktion: () => geheZu('mehr') },
    ]));

    try { history.scrollRestoration = 'manual'; } catch (e) { /* egal */ }
    leseAdresse();
    jetzigeAdresse = null; // erste Ansicht ersetzt den Eintrag, statt einen neuen anzulegen
    window.addEventListener('popstate', () => {
      schliesseMenue();
      document.querySelectorAll('dialog.fenster[open]').forEach((d) => d.close());
      leseAdresse();
      zeichne(true);
      window.scrollTo(0, (history.state && history.state.y) || 0);
    });

    // Nach Verlassen eines Eingabefelds ausstehende Aktualisierung nachholen.
    document.addEventListener('focusout', () => {
      setTimeout(() => { if (S.ausstehend) zeichne(); }, 0);
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) laden(true); });
    setInterval(() => { if (!document.hidden) laden(true); }, NEU_LADEN_MS);

    zeichne(true);
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', richteModus);
    // Die Handschrift vor dem ersten Zeichnen laden, sonst misst passeSchriftAn die Ersatzschrift.
    const schrift = document.fonts ? document.fonts.load('700 20px Caveat').catch(() => null) : null;
    Promise.all([ladeKatalog(), ladeSymbole(), ladeRegeln(), schrift]).then(() => laden(false));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
