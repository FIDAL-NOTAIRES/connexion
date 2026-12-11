/* =====================================================================================================================
   FIDAL Notaires — docx-pdf.js — le même rapport, en PDF (11/12/2026)
   ---------------------------------------------------------------------------------------------------------------------
   Arbitrage de JFD du 11/12/2026 (vocal) : notes et rapports en PDF (note interne, note client, rapport français et anglais),
   Word réservé au « document de travail ». Les outils (MARTEAU, VITIS, puis FUSION, COPRO…) construisent déjà leurs rapports
   avec la bibliothèque Word « docx » 8.5 : plutôt que de réécrire chaque rapport, ce module présente LES MÊMES NOMS que docx
   (Document, Paragraph, TextRun, Table, TableRow, TableCell, ImageRun, Header, Footer, PageNumber, Bookmark,
   InternalHyperlink…) et traduit le document obtenu en PDF avec pdfmake. Le code de chaque rapport ne change pas :
       const doc = construireRapport(window.FidalDocxPdf, donnees, options);
       const blob = await window.FidalDocxPdf.Packer.toBlob(doc);      // un PDF, au lieu d'un .docx
   Chargé depuis https://connexion-omega.vercel.app/docx-pdf.js ; il charge lui-même pdfmake (cdnjs) au premier usage.
   Police : Roboto (embarquée par pdfmake). Les rares caractères absents de Roboto (■, □, →, ✎…) sont remplacés.
   ===================================================================================================================== */
(function (racine) {
  "use strict";
  const PDFMAKE = "https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.10/pdfmake.min.js";
  const POLICES = "https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.10/vfs_fonts.min.js";

  // ---------- les classes, aux noms de docx : elles ne font que garder leurs options ----------
  class Noeud { constructor(o) { this.o = (o == null ? {} : o); } }
  class Document extends Noeud {}
  class Paragraph extends Noeud { constructor(o) { super(typeof o === "string" ? { text: o } : o); } }
  class TextRun extends Noeud { constructor(o) { super(typeof o === "string" ? { text: o } : o); } }
  class Table extends Noeud {}
  class TableRow extends Noeud {}
  class TableCell extends Noeud {}
  class ImageRun extends Noeud {}
  class Bookmark extends Noeud {}
  class InternalHyperlink extends Noeud {}
  class ExternalHyperlink extends Noeud {}
  class Header extends Noeud {}
  class Footer extends Noeud {}
  class PageBreak extends Noeud {}
  const WidthType = { DXA: "dxa", PERCENTAGE: "pct", AUTO: "auto", NIL: "nil" };
  const AlignmentType = { LEFT: "left", START: "left", CENTER: "center", RIGHT: "right", END: "right", JUSTIFIED: "both", BOTH: "both" };
  const BorderStyle = { SINGLE: "single", NONE: "none", NIL: "nil", DOUBLE: "double", DOTTED: "dotted", DASHED: "dashed", THICK: "thick" };
  const ShadingType = { CLEAR: "clear", SOLID: "solid" };
  const HeadingLevel = { TITLE: "Title", HEADING_1: "Heading1", HEADING_2: "Heading2", HEADING_3: "Heading3", HEADING_4: "Heading4" };
  const PageNumber = { CURRENT: "\u0001PAGE\u0001", TOTAL_PAGES: "\u0001TOTAL\u0001" };
  const PageOrientation = { PORTRAIT: "portrait", LANDSCAPE: "landscape" };
  const VerticalAlign = { TOP: "top", CENTER: "center", BOTTOM: "bottom" };

  // ---------- conversions d'unités (docx : demi-points, vingtièmes de point, huitièmes de point, pixels) ----------
  const pt = (twips) => (Number(twips) || 0) / 20;
  const couleur = (c) => (!c || c === "auto" ? undefined : (String(c)[0] === "#" ? String(c) : "#" + c));
  const REMPLACE = { "■": "•", "□": "◦", "▪": "•", "●": "•", "◆": "•", "→": "›", "└": "›", "┅": "…", "✎": "*", "✓": "v", "✔": "v",
    "▲": "+", "▼": "−", "“": "« ", "”": " »" };
  const nettoyer = (s) => String(s == null ? "" : s).replace(/[■□▪●◆→└┅✎✓✔▲▼“”]/g, (c) => REMPLACE[c] || "");

  function octetsVersDataUrl(data) {
    if (typeof data === "string") return data.startsWith("data:") ? data : "data:image/png;base64," + data;
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data);
    const jpeg = u8[0] === 0xFF && u8[1] === 0xD8;
    let bin = ""; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bin, "binary").toString("base64");
    return "data:image/" + (jpeg ? "jpeg" : "png") + ";base64," + b64;
  }

  // ---------- texte ----------
  function runs(enfants, herite) {
    const out = [];
    (enfants || []).forEach((x) => {
      if (x == null) return;
      if (typeof x === "string") { out.push(Object.assign({ text: nettoyer(x) }, herite || {})); return; }
      if (x instanceof TextRun) {
        const o = x.o, t = {};
        let texte = o.text != null ? String(o.text) : "";
        if (Array.isArray(o.children)) texte += o.children.map((c) => (typeof c === "string" ? c : "")).join("");
        t.text = nettoyer(texte);
        if (o.bold) t.bold = true;
        if (o.italics) t.italics = true;
        if (o.size) t.fontSize = o.size / 2;
        if (couleur(o.color)) t.color = couleur(o.color);
        if (o.underline) t.decoration = "underline";
        if (o.break) t.text = "\n".repeat(o.break) + t.text;
        out.push(Object.assign({}, herite || {}, t));
      } else if (x instanceof Bookmark) {
        out.push(...runs(x.o.children, herite));
      } else if (x instanceof InternalHyperlink) {
        out.push(...runs(x.o.children, Object.assign({}, herite || {}, { linkToDestination: x.o.anchor })));
      } else if (x instanceof ExternalHyperlink) {
        out.push(...runs(x.o.children, Object.assign({}, herite || {}, { link: x.o.link })));
      }
    });
    return out;
  }
  const signets = (enfants) => (enfants || []).filter((x) => x instanceof Bookmark).map((x) => x.o.id);

  // ---------- paragraphe → nœuds pdfmake (un paragraphe peut donner une marque de saut de page) ----------
  function paragraphe(p, ctx, defaut) {
    const o = p.o || {}, enfants = Array.isArray(o.children) ? o.children : (o.text != null ? [new TextRun(o.text)] : []);
    const nodes = [];
    const avantSaut = enfants.length && enfants[0] instanceof PageBreak;
    const sautApres = enfants.some((x, i) => x instanceof PageBreak && i > 0);
    if (avantSaut) nodes.push({ __saut: true });
    const sp = o.spacing || {}, ind = o.indent || {};
    const titre = o.heading === "Heading1" ? 1 : o.heading === "Heading2" ? 2 : o.heading ? 3 : 0;
    const marge = [pt(ind.left || ind.start || 0), pt(sp.before != null ? sp.before : (titre === 1 ? 360 : titre ? 240 : 0)), pt(ind.right || 0), pt(sp.after != null ? sp.after : (titre ? 120 : 0))];
    const images = enfants.filter((x) => x instanceof ImageRun);
    const corpsTexte = enfants.filter((x) => !(x instanceof ImageRun) && !(x instanceof PageBreak));
    let n;
    if (images.length && !corpsTexte.some((x) => !(x instanceof TextRun) || String(x.o.text || "").trim())) {
      const im = images.map((x) => {
        const tr = x.o.transformation || {};
        return { image: octetsVersDataUrl(x.o.data), width: (tr.width || 200) * 0.75, height: (tr.height || 100) * 0.75 };
      });
      n = im.length === 1 ? Object.assign(im[0], { alignment: o.alignment === "both" ? "left" : o.alignment }) : { stack: im };
      if (im.length === 1 && o.alignment === "center") n.alignment = "center";
      if (im.length === 1 && o.alignment === "right") n.alignment = "right";
      n.margin = marge;
    } else if (enfants.length === 1 && avantSaut) {
      return nodes;
    } else {
      let r = runs(corpsTexte);
      if (o.bullet) r = [{ text: "•  " }].concat(r);
      if (!r.length || r.every((x) => !x.text)) r = [{ text: " ", fontSize: defaut.fontSize }];
      n = { text: r, margin: marge, lineHeight: sp.line ? Math.max(1, sp.line / 240) : 1.15 };
      if (o.bullet) n.margin[0] += 12 * ((o.bullet.level || 0) + 1);
      if (o.alignment) n.alignment = o.alignment === "both" ? "justify" : o.alignment;
      if (titre) { n.fontSize = titre === 1 ? 14 : 11.5; n.bold = true; n.color = defaut.titre; }
      if (images.length) n = { stack: images.map((x) => ({ image: octetsVersDataUrl(x.o.data), width: ((x.o.transformation || {}).width || 200) * 0.75 })).concat([n]) };
    }
    const ids = signets(enfants); if (ids.length) n.id = ids[0];
    if (o.keepNext || titre) n.headlineLevel = 1;
    // bordures de paragraphe (filet sous un titre, encadré) : rendues par un tableau d'une case
    const b = o.border, ombre = o.shading && couleur(o.shading.fill);
    if (b || ombre) {
      const trait = (x) => (x && x.style && x.style !== "none" && x.style !== "nil" ? x : null);
      const B = b ? [trait(b.left), trait(b.top), trait(b.right), trait(b.bottom)] : [null, null, null, null];
      const m = n.margin; n.margin = [0, 0, 0, 0];
      n = { table: { widths: ["*"], body: [[Object.assign(n, { fillColor: ombre, border: B.map(Boolean), borderColor: B.map((x) => couleur(x && x.color) || "#000000") })]] },
        layout: { hLineWidth: (i) => { const x = i === 0 ? B[1] : B[3]; return x ? Math.max(0.25, (x.size || 4) / 8) : 0; },
          vLineWidth: (i) => { const x = i === 0 ? B[0] : B[2]; return x ? Math.max(0.25, (x.size || 4) / 8) : 0; },
          paddingLeft: () => (B[0] ? 4 : 0), paddingRight: () => (B[2] ? 4 : 0),
          paddingTop: () => (B[1] ? 3 : 0), paddingBottom: () => ((B[3] && (B[3].space || 0)) || (B[3] ? 3 : 0)) },
        margin: m, headlineLevel: n.headlineLevel, id: n.id };
    }
    nodes.push(n);
    if (sautApres) nodes.push({ __saut: true });
    return nodes;
  }

  // ---------- tableau ----------
  function tableau(t, ctx, defaut) {
    const o = t.o || {}, lignes = o.rows || [];
    const dispo = ctx.largeur;
    // largeurs : colonnes déclarées (vingtièmes de point), sinon largeur des cases de la première ligne (en vingtièmes
    // de point, ou en pourcentage) ; ramenées à la largeur utile si elles la dépassent, ou si le tableau est en pourcentage
    let larg = (o.columnWidths || []).map(pt), pct = false;
    if (!larg.length && lignes[0]) larg = (lignes[0].o.children || []).map((c) => { const w = c.o.width || {};
      if (w.type === "pct") { pct = true; return (Number(w.size) || 10) * dispo / 100; } return pt(w.size || 2000); });
    if (!larg.length) larg = [dispo];
    const somme = larg.reduce((a, b) => a + b, 0) || 1;
    if (somme > dispo || pct || (o.width && o.width.type === "pct")) larg = larg.map((w) => (w * dispo) / somme);
    const tetes = []; for (const l of lignes) { if (l.o.tableHeader) tetes.push(l); else break; }
    const body = lignes.map((l) => (l.o.children || []).map((c) => cellule(c, ctx, defaut)));
    const nCol = larg.length;
    body.forEach((row) => { while (row.length < nCol) row.push({ text: "" }); });
    return {
      table: { widths: larg, headerRows: tetes.length, dontBreakRows: lignes.some((l) => l.o.cantSplit), body },
      layout: { hLineWidth: () => 0.5, vLineWidth: () => 0.5, hLineColor: () => "#C9CFD6", vLineColor: () => "#C9CFD6",
        paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 },
      margin: [0, 0, 0, 4],
    };
  }
  function cellule(c, ctx, defaut) {
    const o = c.o || {}, m = o.margins || {};
    const pile = [];
    (o.children || []).forEach((x) => {
      if (x instanceof Paragraph) paragraphe(x, ctx, defaut).forEach((n) => { if (!n.__saut) pile.push(n); });
      else if (x instanceof Table) pile.push(tableau(x, Object.assign({}, ctx, { largeur: (o.width || {}).type === "pct" ? ctx.largeur * (Number(o.width.size) || 100) / 100 : pt((o.width || {}).size || 4000) }), defaut));
    });
    const b = o.borders;
    const trait = (x) => !(x && (x.style === "none" || x.style === "nil"));
    const cell = { stack: pile.length ? pile : [{ text: " " }], margin: [pt(m.left != null ? m.left : 100), pt(m.top != null ? m.top : 40), pt(m.right != null ? m.right : 100), pt(m.bottom != null ? m.bottom : 40)] };
    if (b) { cell.border = [trait(b.left), trait(b.top), trait(b.right), trait(b.bottom)];
      cell.borderColor = [b.left, b.top, b.right, b.bottom].map((x) => couleur(x && x.color) || "#C9CFD6"); }
    const f = o.shading && couleur(o.shading.fill); if (f) cell.fillColor = f;
    if (o.verticalAlign === "center") cell.verticalAlignment = "middle";
    return cell;
  }

  // ---------- contenu d'une suite d'éléments ----------
  function contenu(liste, ctx, defaut) {
    const out = [];
    let saut = false;
    (liste || []).forEach((x) => {
      let nodes = [];
      if (x instanceof Paragraph) nodes = paragraphe(x, ctx, defaut);
      else if (x instanceof Table) nodes = [tableau(x, ctx, defaut)];
      nodes.forEach((n) => {
        if (n.__saut) { saut = true; return; }
        if (saut) { n.pageBreak = "before"; saut = false; }
        out.push(n);
      });
    });
    return out;
  }
  function entetePied(hf, ctx, defaut, page, total) {
    if (!hf) return null;
    const n = contenu(hf.o.children, ctx, defaut);
    const remplace = (x) => {
      if (Array.isArray(x)) return x.map(remplace);
      if (x && typeof x === "object") {
        const y = Object.assign({}, x);
        if (typeof y.text === "string") y.text = y.text.replace(/\u0001PAGE\u0001/g, String(page)).replace(/\u0001TOTAL\u0001/g, String(total));
        else if (Array.isArray(y.text)) y.text = remplace(y.text);
        if (y.stack) y.stack = remplace(y.stack);
        if (y.table) y.table = Object.assign({}, y.table, { body: remplace(y.table.body) });
        return y;
      }
      return x;
    };
    return remplace(n);
  }

  // ---------- document → définition pdfmake ----------
  function definition(doc) {
    const o = doc.o || {}, sections = o.sections || [];
    const run = (((o.styles || {}).default || {}).document || {}).run || {};
    const defaut = { fontSize: run.size ? run.size / 2 : 10, titre: "#0F2238" };
    const s0 = sections[0] || {}, pg0 = ((s0.properties || {}).page) || {};
    const marge = pg0.margin || { top: 1134, bottom: 1134, left: 1134, right: 1134 };
    const M = [pt(marge.left), pt(marge.top), pt(marge.right), pt(marge.bottom)];
    const paysage = (s) => { const p = ((s.properties || {}).page) || {}; const z = p.size || {};
      return z.orientation === "landscape" || (z.width && z.height && z.width > z.height); };
    const largeurA4 = (s) => (paysage(s) ? 841.89 : 595.28) - M[0] - M[2];
    const content = [], debuts = [];
    sections.forEach((s, i) => {
      const ctx = { largeur: largeurA4(s) };
      const c = contenu(s.children, ctx, defaut);
      if (i > 0 && c.length) { c[0].pageBreak = "before"; c[0].pageOrientation = paysage(s) ? "landscape" : "portrait"; }
      debuts.push({ s, premierNoeud: c[0] });
      content.push(...c);
    });
    const premiere = s0.properties && s0.properties.titlePage;
    const choisir = (cle, page) => {
      const hf = s0[cle] || {};
      return page === 1 && premiere ? (hf.first || null) : (hf.default || null);
    };
    return {
      info: { title: o.title || "", creator: o.creator || "FIDAL Notaires", producer: "FIDAL Notaires" },
      pageSize: "A4", pageOrientation: paysage(s0) ? "landscape" : "portrait", pageMargins: M,
      defaultStyle: { font: "Roboto", fontSize: defaut.fontSize, color: "#1A1A1A", lineHeight: 1.15 },
      header: (page, total, taille) => {
        const n = entetePied(choisir("headers", page), { largeur: taille.width - M[0] - M[2] }, defaut, page, total);
        return n ? { stack: n, margin: [M[0], Math.max(12, M[1] / 2 - 10), M[2], 0] } : null;
      },
      footer: (page, total, taille) => {
        const n = entetePied(choisir("footers", page), { largeur: taille.width - M[0] - M[2] }, defaut, page, total);
        return n ? { stack: n, margin: [M[0], Math.max(6, M[3] / 2 - 12), M[2], 0] } : null;
      },
      // un titre (ou un paragraphe « garder avec le suivant ») ne reste jamais seul en bas de page
      pageBreakBefore: (n, suivantsMemePage) => Boolean(n.headlineLevel && n.pageBreak !== "before" && suivantsMemePage.length === 0),
      content,
    };
  }

  // ---------- pdfmake, chargé à la demande ----------
  function charger(src) {
    return new Promise((ok, ko) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => ko(new Error("chargement impossible : " + src)); document.head.appendChild(s); });
  }
  let pret = null;
  async function pdfmake() {
    if (racine.pdfMake && racine.pdfMake.vfs) return racine.pdfMake;
    if (!pret) pret = (async () => { if (!racine.pdfMake) await charger(PDFMAKE); if (!racine.pdfMake.vfs) await charger(POLICES); return racine.pdfMake; })();
    return pret;
  }
  const Packer = {
    // même appel que docx : Packer.toBlob(doc) — rend un PDF
    async toBlob(doc) {
      const pm = await pdfmake();
      const def = definition(doc);
      return new Promise((ok, ko) => { try { pm.createPdf(def).getBlob(ok); } catch (e) { ko(e); } });
    },
    async toBuffer(doc) { const b = await Packer.toBlob(doc); return new Uint8Array(await b.arrayBuffer()); },
  };

  const api = { Document, Paragraph, TextRun, Table, TableRow, TableCell, ImageRun, Bookmark, InternalHyperlink, ExternalHyperlink,
    Header, Footer, PageBreak, WidthType, AlignmentType, BorderStyle, ShadingType, HeadingLevel, PageNumber, PageOrientation, VerticalAlign,
    Packer, definition, VERSION: "1.0", PDF: true };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  racine.FidalDocxPdf = api;
})(typeof window !== "undefined" ? window : globalThis);
