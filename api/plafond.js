/* MORNING — PLAFOND DE DÉPENSE DES APPELS PAYANTS, PAR PALIERS (18/12/2026, JFD)
   Règle tranchée : premier palier à 10 $ dans le mois, puis un palier tous les 5 $ (15, 20, 25…). Monnaie : le DOLLAR,
   celle du relevé d'Anthropic (JFD « ok », option A). Au-delà du palier en cours, les outils s'arrêtent jusqu'à la
   VALIDATION de JFD (lui seul, depuis MORNING, première version) ; chaque validation ouvre 5 $ de plus.
   Dépense prise en compte = facturé du mois + estimation d'aujourd'hui (relevé de /api/couts), pour ne pas avoir un jour de retard.

   GET  /api/plafond                 → pour les outils (public, sans montants) : { autorise, en_attente, message }
   GET  /api/plafond (X-Carnet-Jeton administrateur) → détail : dépense, palier, validations du mois
   POST /api/plafond {action:"valider"} (X-Carnet-Jeton administrateur) → valide le palier atteint (+5 $)

   Si le relevé d'Anthropic ne répond pas, les outils NE SONT PAS bloqués (autorise:true, verifie:false) : une panne du
   relevé ne doit pas arrêter l'étude ; le plafond global posé dans la console d'Anthropic reste le garde-fou ultime. */
const { neon } = require("@neondatabase/serverless");
const couts = require("./couts.js");
const CARNET = "https://carnet-ivory.vercel.app/api/carnet";
const PREMIER = 10, PAS = 5;
let _sql = null;
const base = () => { if (!process.env.DATABASE_URL) return null; return (_sql ||= neon(process.env.DATABASE_URL)); };
let cache = null;   // { mois, le, depense }

async function admin(jeton) {
  if (!jeton) return false;
  try {
    const r = await fetch(CARNET, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "p_moi", jeton }), signal: AbortSignal.timeout(8000) });
    const d = await r.json().catch(() => ({}));
    return r.ok && !!d.admin_general;
  } catch { return false; }
}
const moisParis = () => new Date().toLocaleDateString("fr-CA", { timeZone: "Europe/Paris" }).slice(0, 7);

async function depenseDuMois(mois, frais) {
  if (!frais && cache && cache.mois === mois && Date.now() - cache.le < 5 * 60 * 1000) return cache.depense;
  const r = await couts._interne.releve(mois);
  cache = { mois, le: Date.now(), depense: Number(r.total_avec_jour ?? r.total ?? 0) };
  return cache.depense;
}
async function etat(sql, mois, frais) {
  await sql`CREATE TABLE IF NOT EXISTS plafond_palier (mois text NOT NULL, seuil numeric NOT NULL, valide_le timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (mois, seuil))`;
  const v = await sql`SELECT seuil, valide_le FROM plafond_palier WHERE mois = ${mois} ORDER BY seuil`;
  const plafond = v.length ? Math.max(...v.map((x) => Number(x.seuil))) + PAS : PREMIER;
  let depense = null, verifie = true;
  try { depense = await depenseDuMois(mois, frais); } catch (e) { verifie = false; }
  const en_attente = verifie && depense >= plafond;
  // heure à laquelle le palier en cours a été atteint : COMMENTE s'en sert pour finir le rendez-vous (arrêt 10 min après)
  let depuis = null;
  if (en_attente) {
    await sql`CREATE TABLE IF NOT EXISTS plafond_attente (mois text NOT NULL, plafond numeric NOT NULL, depuis timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (mois, plafond))`;
    await sql`INSERT INTO plafond_attente (mois, plafond) VALUES (${mois}, ${plafond}) ON CONFLICT DO NOTHING`;
    const a = await sql`SELECT depuis FROM plafond_attente WHERE mois = ${mois} AND plafond = ${plafond}`;
    depuis = a.length ? new Date(a[0].depuis).toISOString() : new Date().toISOString();
  }
  return { mois, devise: "USD", depense, plafond, en_attente, en_attente_depuis: depuis, autorise: !en_attente, verifie,
    alerte: verifie && !en_attente && depense >= plafond * 0.8,
    validations: v.map((x) => ({ seuil: Number(x.seuil), le: x.valide_le })) };
}

async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Carnet-Jeton");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  const sql = base(); if (!sql) return res.status(200).json({ autorise: true, en_attente: false, verifie: false, message: "plafond non configuré (base de données absente)" });
  const mois = moisParis();
  const estAdmin = await admin(String(req.headers["x-carnet-jeton"] || ""));
  try {
    if (req.method === "POST") {
      if (!estAdmin) return res.status(401).json({ erreur: "réservé à l'administrateur général (connexion CARNET)" });
      const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      if (b.action !== "valider") return res.status(400).json({ erreur: "action inconnue" });
      const e = await etat(sql, mois, true);
      if (!e.en_attente) return res.status(409).json({ erreur: "aucun palier en attente", ...e });
      await sql`INSERT INTO plafond_palier (mois, seuil) VALUES (${mois}, ${e.plafond}) ON CONFLICT DO NOTHING`;
      return res.status(200).json(await etat(sql, mois, false));
    }
    if (req.method !== "GET") return res.status(405).json({ erreur: "GET ou POST" });
    const e = await etat(sql, mois, req.query?.frais != null && estAdmin);
    if (estAdmin) return res.status(200).json(e);
    return res.status(200).json({ autorise: e.autorise, en_attente: e.en_attente, en_attente_depuis: e.en_attente_depuis, verifie: e.verifie,
      message: e.en_attente ? "Plafond mensuel des appels payants atteint : en attente de validation par Jean-François Dumetz." : "" });
  } catch (err) {
    return res.status(200).json({ autorise: true, en_attente: false, verifie: false, message: "plafond non vérifié : " + String(err.message || err).slice(0, 200) });
  }
}
module.exports = handler;
module.exports._interne = { etat, PREMIER, PAS };
