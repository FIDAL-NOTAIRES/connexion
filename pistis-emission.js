/* =====================================================================================================================
   FIDAL Notaires — pistis-emission.js — numéro, code QR et enregistrement sur PISTIS, côté page (11/12/2026)
   ---------------------------------------------------------------------------------------------------------------------
   Module commun d'émission décidé le 04/11/2026 (rangé dans le dépôt « connexion », servi par connexion-omega) :
     1. FidalPistis.numero()          → numéro aléatoire de 256 bits (64 caractères), tiré AVANT la fabrication du PDF ;
     2. FidalPistis.qr(numero)        → code QR de l'adresse de vérification, à poser dans le document :
                                        code FONCÉ (bleu nuit FIDAL) sur FOND CLAIR, logo FIDAL Notaires au CENTRE
                                        (arbitrage de JFD du 11/12/2026), correction d'erreur maximale (niveau H) ;
     3. FidalPistis.empreinte(blob)   → empreinte SHA-256 du PDF terminé (le fichier ne quitte pas le poste) ;
     4. FidalPistis.enregistrer(...)  → envoi au serveur de l'outil, qui signe et transmet à PISTIS ; en cas d'échec,
                                        nouvelles tentatives à 1, 5 et 30 minutes tant que la page reste ouverte, puis le
                                        document est noté « non enregistré sur PISTIS » sur ce poste, avec un bouton « Renvoyer ».
   Charge lui-même la bibliothèque de codes QR (qrcode-generator, cdnjs) au premier usage.
   ===================================================================================================================== */
(function (racine) {
  "use strict";
  const ADRESSE = "https://verification-fidal-notaires.vercel.app/";
  const LIB_QR = "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js";
  const NUIT = "#0F2238", OR = "#D4AF6A";
  const ATTENTE = "fidal.pistis.attente";
  const DELAIS = [60e3, 5 * 60e3, 30 * 60e3];

  const hex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, "0")).join("");
  function numero() { const u = new Uint8Array(32); crypto.getRandomValues(u); return hex(u); }
  const lien = (n) => ADRESSE + "?n=" + n;

  function charger(src) {
    return new Promise((ok, ko) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => ko(new Error("chargement impossible : " + src)); document.head.appendChild(s); });
  }
  async function bibliotheque() { if (!racine.qrcode) await charger(LIB_QR); return racine.qrcode; }

  // code QR : rend { png (octets), dataUrl, cote } — dessiné sur une toile, logo au centre sur une pastille blanche
  async function qr(n, o = {}) {
    const lib = await bibliotheque();
    const q = lib(0, "H"); q.addData(lien(n)); q.make();
    const nb = q.getModuleCount(), marge = 4, px = o.px || 12, cote = (nb + marge * 2) * px;
    const c = document.createElement("canvas"); c.width = c.height = cote;
    const g = c.getContext("2d");
    g.fillStyle = "#FFFFFF"; g.fillRect(0, 0, cote, cote);
    g.fillStyle = NUIT;
    for (let r = 0; r < nb; r++) for (let k = 0; k < nb; k++) if (q.isDark(r, k)) g.fillRect((k + marge) * px, (r + marge) * px, px, px);
    // pastille centrale : un cinquième de la largeur du code (moins de 30 % de surface masquée, tolérée au niveau H)
    const L = Math.round(nb * px * 0.24), H = Math.round(L * 0.62), x = (cote - L) / 2, y = (cote - H) / 2, rr = px;
    g.fillStyle = "#FFFFFF"; g.beginPath();
    g.moveTo(x + rr, y); g.arcTo(x + L, y, x + L, y + H, rr); g.arcTo(x + L, y + H, x, y + H, rr); g.arcTo(x, y + H, x, y, rr); g.arcTo(x, y, x + L, y, rr); g.fill();
    g.strokeStyle = NUIT; g.lineWidth = Math.max(1, px / 4); g.stroke();
    g.fillStyle = NUIT; g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.font = "600 " + Math.round(H * 0.42) + "px Georgia, 'Times New Roman', serif";
    g.fillText("FIDAL", cote / 2, y + H * 0.55);
    g.fillStyle = OR; g.fillRect(cote / 2 - L * 0.3, y + H * 0.64, L * 0.6, Math.max(1, px / 5));
    g.fillStyle = NUIT; g.font = "600 " + Math.round(H * 0.17) + "px 'Segoe UI', Arial, sans-serif";
    g.fillText("NOTAIRES", cote / 2, y + H * 0.86);
    const dataUrl = c.toDataURL("image/png");
    const bin = atob(dataUrl.split(",")[1]), png = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
    return { png, dataUrl, cote };
  }

  async function empreinte(blob) {
    const buf = blob instanceof Uint8Array ? blob : new Uint8Array(await blob.arrayBuffer());
    return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)));
  }

  // ---------- liste des documents non enregistrés (sur ce poste) ----------
  function lireAttente() { try { return JSON.parse(localStorage.getItem(ATTENTE) || "[]"); } catch (e) { return []; } }
  function ecrireAttente(l) { try { localStorage.setItem(ATTENTE, JSON.stringify(l.slice(-200))); } catch (e) {} }
  function enAttente(outil) { return lireAttente().filter((x) => !outil || x.outil === outil); }
  function retirer(numeroDoc) { ecrireAttente(lireAttente().filter((x) => x.corps.numero !== numeroDoc)); }

  // envoi au serveur de l'outil ; appel = fonction (url, options) → Response (ex. accesAppel, qui joint la connexion CARNET)
  async function envoyer(item, appel) {
    const r = await appel(item.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(item.corps) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.erreur || ("erreur " + r.status)); e.reessayer = r.status >= 500 || !!d.reessayer; throw e; }
    return d;
  }
  const minuteries = new Map();
  async function enregistrer({ outil, url, corps, appel, quand }) {
    const item = { outil, url, corps, libelle: corps.libelle || corps.type || "document", le: new Date().toISOString() };
    try { const d = await envoyer(item, appel); retirer(corps.numero); if (quand) quand({ ok: true }); return { ok: true, deja: !!d.deja }; }
    catch (e) {
      ecrireAttente(lireAttente().filter((x) => x.corps.numero !== corps.numero).concat([Object.assign(item, { erreur: e.message })]));
      if (e.reessayer !== false) {
        let i = 0;
        const essai = async () => {
          try { await envoyer(item, appel); retirer(corps.numero); minuteries.delete(corps.numero); if (quand) quand({ ok: true, apres: i + 1 }); }
          catch (x) { i++; if (i < DELAIS.length) minuteries.set(corps.numero, setTimeout(essai, DELAIS[i])); else { minuteries.delete(corps.numero); if (quand) quand({ ok: false, erreur: x.message }); } }
        };
        minuteries.set(corps.numero, setTimeout(essai, DELAIS[0]));
      }
      return { ok: false, erreur: e.message };
    }
  }
  async function renvoyer(numeroDoc, appel) {
    const item = lireAttente().find((x) => x.corps.numero === numeroDoc);
    if (!item) return { ok: true };
    try { await envoyer(item, appel); retirer(numeroDoc); return { ok: true }; }
    catch (e) { item.erreur = e.message; ecrireAttente(lireAttente().map((x) => (x.corps.numero === numeroDoc ? item : x))); return { ok: false, erreur: e.message }; }
  }

  racine.FidalPistis = { ADRESSE, numero, lien, qr, empreinte, enregistrer, renvoyer, enAttente, VERSION: "1.0" };
})(typeof window !== "undefined" ? window : globalThis);
