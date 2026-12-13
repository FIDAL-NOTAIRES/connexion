/* MORNING — ESSAIS DE BOUT EN BOUT (13/12/2026, JFD « ok go »)
   La page de santé (api/sante.js) dit si chaque outil RÉPOND ; elle ne dit pas s'il DONNE UN RÉSULTAT. Ici, un robot fait chaque matin
   ce que ferait un collaborateur avec les exemples de la tuile Découvrir de FIDAL Test, et contrôle qu'un vrai résultat sort :
     - REDPAR  : recherche « LOGIS METROPOLE » dans l'annuaire, puis relevé de ses parcelles (fichier FPMU) ;
     - TRAVAUX : autorisations et bâti de Châtillon-sur-Chalaronne, ZH 44 ;
     - PAINT   : 65 rue de Paris à Lille → parcelle → extrait de plan cadastral en PDF ;
     - HISTO   : filiation de Croix, AO 424 et AH 710 (compte d'essai CARNET) ;
     - VITIS   : recherche « LASCOMBES » (compte d'essai CARNET).
   HISTO et VITIS exigent une connexion CARNET : le robot se connecte avec le compte d'essai donné par les variables ESSAI_IDENTIFIANT et
   ESSAI_MDP (compte sans double authentification, ouvert à HISTO et VITIS seulement). Sans ces variables, ces deux essais sont marqués
   « non essayé », rien ne casse. CARNET n'ouvre qu'en jours ouvrés de 8 h à 19 h : la tâche du matin passe donc après 8 h.
   Deux essais ratés avant de déclarer un échec (même règle que la santé) : un essai raté est rejoué une fois, trois secondes après (si le temps le permet : Vercel coupe à 60 s).
   Le dernier tour est gardé dans la base de MORNING (table essai_tour, créée d'office, 90 tours conservés) ; la page le lit.
   Un nouveau tour ne part pas moins de dix minutes après le précédent : l'adresse est publique, elle ne doit pas servir à marteler les outils.
   GET /api/essais            → dernier tour enregistré (lecture seule)
   GET /api/essais?lancer=1   → lance un tour (tâche planifiée de Vercel, ou bouton « Relancer » de MORNING)
   Aucune donnée personnelle dans les résultats : nombres, statuts et messages d'erreur seulement. */
const { neon } = require("@neondatabase/serverless");
let _sql = null;
const base = () => { if (!process.env.DATABASE_URL) return null; return (_sql ||= neon(process.env.DATABASE_URL)); };

const DELAI_MS = 25000, INTERVALLE_MIN_MS = 10 * 60 * 1000, GARDER = 90;
const URL_ = {
  redpar: "https://redpar-backend.vercel.app", travaux: "https://travaux-two.vercel.app", paint: "https://paint-blue.vercel.app",
  histo: "https://histo-sand.vercel.app", vitis: "https://vitis-pi.vercel.app",
  carnet: String(process.env.CARNET_URL || "https://carnet-ivory.vercel.app").replace(/\/+$/, "").replace(/\/api\/carnet$/, "") + "/api/carnet"
};
const ENTETES = { "User-Agent": "FIDAL-MORNING-essais/1.0", Accept: "application/json, */*" };

class Echec extends Error {}
const exiger = (cond, msg) => { if (!cond) throw new Echec(msg); };

async function appel(url, opts = {}, delai = DELAI_MS) {
  let r;
  try { r = await fetch(url, { ...opts, headers: { ...ENTETES, ...(opts.headers || {}) }, signal: AbortSignal.timeout(delai) }); }
  catch (e) { throw new Echec(e?.name === "TimeoutError" || e?.name === "AbortError" ? `délai dépassé (${Math.round(delai / 1000)} s)` : "injoignable (" + (e?.cause?.code || e?.message || "réseau") + ")"); }
  return r;
}
async function json(url, opts, delai) {
  const r = await appel(url, opts, delai);
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { /* corps non JSON */ }
  if (!r.ok) {
    const m = j && (typeof j.erreur === "string" ? j.erreur : j.erreur?.message || j.error || j.message);
    throw new Echec(`HTTP ${r.status}` + (m ? " — " + String(m).slice(0, 160) : ""));
  }
  exiger(j, "réponse illisible (pas du JSON)");
  return j;
}

/* ---------- connexion du compte d'essai à CARNET (une fois par tour) ---------- */
let connexionDuTour = null;
async function connexionEssai() {
  const identifiant = process.env.ESSAI_IDENTIFIANT, mdp = process.env.ESSAI_MDP;
  if (!identifiant || !mdp) return { absent: true };
  return (connexionDuTour ||= (async () => {
    const r = await appel(URL_.carnet, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "p_connexion", identifiant, mdp }) }, 12000);
    const j = await r.json().catch(() => null);
    if (r.status === 423) throw new Echec("CARNET fermé à cette heure (plage d'accès) : essai à refaire entre 8 h et 19 h, jours ouvrés");
    if (!r.ok || !j?.jeton) throw new Echec("connexion du compte d'essai refusée par CARNET (HTTP " + r.status + (j?.erreur ? " — " + String(j.erreur).slice(0, 120) : "") + ")");
    if (j.code_demande) throw new Echec("le compte d'essai demande le code du téléphone : retirer la double authentification de ce compte");
    if (j.provisoire) throw new Echec("le mot de passe du compte d'essai est encore provisoire : le changer dans PLATEFORME");
    return j.jeton;
  })());
}

/* ---------- les essais ---------- */
const ESSAIS = [
  { outil: "REDPAR", libelle: "Recherche « LOGIS METROPOLE »", async faire() {
      const j = await json(`${URL_.redpar}/api/search?q=${encodeURIComponent("LOGIS METROPOLE")}`);
      const n = Array.isArray(j.results) ? j.results.length : 0;
      exiger(n > 0, "aucune société trouvée");
      exiger(j.results.some(x => /LOGIS/i.test(x.nom || "")), "la recherche ne rend pas LOGIS METROPOLE");
      return `${n} société${n > 1 ? "s" : ""} trouvée${n > 1 ? "s" : ""}`;
  } },
  { outil: "REDPAR", libelle: "Parcelles de LOGIS METROPOLE", async faire() {
      const j = await json(`${URL_.redpar}/api/parcelles?nom=${encodeURIComponent("LOGIS METROPOLE")}&limite=50`, {}, 25000);
      const n = Number(j.total) || (Array.isArray(j.results) ? j.results.length : 0);
      exiger(n > 0, "aucune parcelle rendue (fichier FPMU ?)");
      return `${n.toLocaleString("fr-FR")} parcelle${n > 1 ? "s" : ""}` + (j.millesime ? `, millésime ${j.millesime}` : "");
  } },
  { outil: "TRAVAUX", libelle: "Châtillon-sur-Chalaronne, ZH 44", async faire() {
      const c = await json(`https://geo.api.gouv.fr/communes?nom=${encodeURIComponent("Châtillon-sur-Chalaronne")}&fields=code&limit=5`, {}, 10000);
      const insee = Array.isArray(c) && c[0]?.code;
      exiger(insee, "commune introuvable (API Géo)");
      const code = `${insee}000ZH0044`;
      const j = await json(`${URL_.travaux}/api/autorisations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parcelles: [code] }) }, 25000);
      const p = j.parcelles?.[code];
      exiger(p, "parcelle absente de la réponse");
      exiger(p.statut === "ok", `statut « ${p.statut} »` + (p.raison ? " — " + String(p.raison).slice(0, 140) : ""));
      const nb = Array.isArray(p.autorisations) ? p.autorisations.length : null;
      const partiel = Array.isArray(p.sitadel_partiel) && p.sitadel_partiel.length ? ` (base Sitadel partielle : ${p.sitadel_partiel.join(", ")})` : "";
      return (nb != null ? `${nb} autorisation${nb > 1 ? "s" : ""} lue${nb > 1 ? "s" : ""}` : "parcelle traitée") + partiel;
  } },
  { outil: "PAINT", libelle: "65 rue de Paris, Lille → extrait de plan", async faire() {
      const a = await json(`https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent("65 Rue de Paris, Lille")}&limit=1`, {}, 10000);
      const pt = a.features?.[0]?.geometry?.coordinates;
      exiger(pt, "adresse introuvable (BAN)");
      const geom = encodeURIComponent(JSON.stringify({ type: "Point", coordinates: pt }));
      const c = await json(`https://apicarto.ign.fr/api/cadastre/parcelle?geom=${geom}`, {}, 15000);
      const pr = c.features?.[0]?.properties;
      exiger(pr?.section && pr?.numero, "aucune parcelle sous l'adresse (API Carto)");
      const qs = new URLSearchParams({ commune: pr.code_insee || (pr.code_dep + pr.code_com), prefixe: pr.com_abs || "000", section: pr.section, parcelle: pr.numero, echelle: "1000", taille: "A4", orientation: "portrait" });
      const r = await appel(`${URL_.paint}/api/extrait?${qs}`, {}, 28000);
      if (!r.ok) { const j = await r.json().catch(() => null); throw new Echec(`HTTP ${r.status}` + (j?.message ? " — " + String(j.message).slice(0, 160) : "")); }
      const buf = Buffer.from(await r.arrayBuffer());
      exiger(buf.slice(0, 4).toString() === "%PDF", "la réponse n'est pas un PDF");
      exiger(buf.length > 10000, `PDF anormalement petit (${buf.length} octets)`);
      return `extrait de ${pr.section} ${pr.numero}, PDF de ${Math.round(buf.length / 1024)} Ko`;
  } },
  { outil: "HISTO", libelle: "Croix, AO 424 et AH 710", compte: true, async faire(jeton) {
      const refs = [["AO", "424"], ["AH", "710"]].map(([section, numero]) => ({ insee: "59163", prefixe: "000", section, numero }));
      const j = await json(`${URL_.histo}/api/filiation`, { method: "POST", headers: { "Content-Type": "application/json", "X-Carnet-Jeton": jeton }, body: JSON.stringify({ appelant: "morning-essais", references: refs }) }, 28000);
      const R = Array.isArray(j.resultats) ? j.resultats : [];
      exiger(R.length === 2, `${R.length} résultat(s) au lieu de 2`);
      const mauvais = R.filter(x => x.statut !== "traite");
      exiger(!mauvais.length, mauvais.map(x => `${x.reference?.section || ""} ${x.reference?.numero || ""} : ${x.statut}${x.erreur?.message ? " — " + x.erreur.message : ""}`).join(" ; ").slice(0, 220));
      const maillons = R.reduce((n, x) => n + (Number(x.nombre_maillons) || (Array.isArray(x.arbre) ? x.arbre.length : 0)), 0);
      return "2 filiations traitées" + (maillons ? `, ${maillons} maillon${maillons > 1 ? "s" : ""}` : "");
  } },
  { outil: "VITIS", libelle: "Recherche « LASCOMBES »", compte: true, async faire(jeton) {
      const j = await json(`${URL_.vitis}/api/entreprises?q=LASCOMBES`, { headers: { "X-Carnet-Jeton": jeton } });
      const n = Array.isArray(j.entreprises) ? j.entreprises.length : 0;
      exiger(n > 0, "aucune société trouvée");
      return `${n} société${n > 1 ? "s" : ""} trouvée${n > 1 ? "s" : ""}`;
  } }
];

async function unEssai(e) {
  const t0 = Date.now();
  try {
    let jeton = null;
    if (e.compte) {
      const c = await connexionEssai();
      if (c?.absent) return { outil: e.outil, libelle: e.libelle, etat: "non-essaye", detail: "compte d'essai CARNET non configuré (ESSAI_IDENTIFIANT, ESSAI_MDP)", ms: 0 };
      jeton = c;
    }
    const detail = await e.faire(jeton);
    return { outil: e.outil, libelle: e.libelle, etat: "ok", detail, ms: Date.now() - t0 };
  } catch (err) {
    return { outil: e.outil, libelle: e.libelle, etat: "ko", detail: err instanceof Echec ? err.message : "erreur interne de l'essai : " + (err?.message || err), ms: Date.now() - t0 };
  }
}

/* Vercel coupe la fonction à 60 s : le second essai n'est tenté que s'il reste le temps de le mener (premier passage fini en moins de 28 s). */
async function tour() {
  connexionDuTour = null;
  const t0 = Date.now();
  const premiers = await Promise.all(ESSAIS.map(unEssai));
  const rates = premiers.map((r, i) => r.etat === "ko" ? i : -1).filter(i => i >= 0);
  if (rates.length && Date.now() - t0 > 28000) rates.forEach(i => { premiers[i].detail += " (pas de second essai : temps épuisé)"; });
  else if (rates.length) {
    await new Promise(r => setTimeout(r, 3000));
    connexionDuTour = null;
    const seconds = await Promise.all(rates.map(i => unEssai(ESSAIS[i])));
    rates.forEach((i, k) => { premiers[i] = { ...seconds[k], second_essai: true }; });
  }
  return premiers;
}

async function preparer(sql) {
  await sql`CREATE TABLE IF NOT EXISTS essai_tour (id serial PRIMARY KEY, lance_le timestamptz NOT NULL DEFAULT now(), origine text, resultats jsonb NOT NULL)`;
}
async function dernier(sql) {
  const r = await sql`SELECT id, lance_le, origine, resultats FROM essai_tour ORDER BY lance_le DESC LIMIT 1`;
  return r[0] || null;
}

async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const sql = base(), lancer = String(req.query?.lancer || "") === "1";
  const origine = /vercel-cron/i.test(String(req.headers?.["user-agent"] || "")) ? "tâche du matin" : "relance manuelle";
  try {
    if (sql) await preparer(sql);
    if (!lancer) {
      if (!sql) return res.status(200).json({ tour: null, base: "non configurée" });
      return res.status(200).json({ tour: await dernier(sql) });
    }
    if (sql) {
      const d = await dernier(sql);
      if (d && Date.now() - new Date(d.lance_le).getTime() < INTERVALLE_MIN_MS)
        return res.status(200).json({ tour: d, note: "dernier tour de moins de dix minutes : résultat repris, pas de nouvel essai" });
    }
    const resultats = await tour(), lance_le = new Date().toISOString();
    if (sql) {
      await sql`INSERT INTO essai_tour (lance_le, origine, resultats) VALUES (${lance_le}::timestamptz, ${origine}, ${JSON.stringify(resultats)}::jsonb)`;
      await sql`DELETE FROM essai_tour WHERE id NOT IN (SELECT id FROM essai_tour ORDER BY lance_le DESC LIMIT ${GARDER})`;
    }
    return res.status(200).json({ tour: { lance_le, origine, resultats } });
  } catch (e) {
    return res.status(500).json({ erreur: "essais indisponibles : " + (e?.message || e) });
  }
}
module.exports = handler;
module.exports._interne = { ESSAIS, tour, unEssai, URL_, Echec };
