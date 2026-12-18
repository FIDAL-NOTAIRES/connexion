/* MORNING — APPELS PAYANTS À L'INTELLIGENCE ARTIFICIELLE, PAR OUTIL ET PAR MOIS (14/12/2026, JFD « ok 1 »)
   Voie retenue : le RELEVÉ OFFICIEL d'Anthropic, sans toucher au code des outils. Chaque outil a SA clé d'accès (variable
   ANTHROPIC_API_KEY de son projet Vercel, nommée dans la console d'Anthropic du nom de l'outil : MONETA, VITIS…).
   Cette fonction lit, avec la CLÉ D'ADMINISTRATION (variable ANTHROPIC_ADMIN_KEY du projet connexion, sensible) :
     - la liste des clés (pour retrouver le nom de l'outil derrière chaque clé) ;
     - le relevé d'usage du mois, par clé et par modèle (quantités traitées) ;
     - le relevé de coût du mois, par poste de facturation (modèle × nature : entrée, sortie, cache…), en dollars, EXACT.
   Le coût de chaque poste est réparti entre les clés au prorata de leur usage de ce poste : le total est celui facturé,
   la part de chaque outil est une répartition fidèle (même modèle, même nature, même prix).
   Réservé à l'administrateur général : la page envoie sa connexion CARNET (en-tête X-Carnet-Jeton), vérifiée auprès de CARNET.
   GET /api/couts?mois=AAAA-MM (défaut : mois en cours). Réponse gardée 10 minutes en mémoire. */
const CARNET = "https://carnet-ivory.vercel.app/api/carnet";
const API = "https://api.anthropic.com/v1/organizations";
const VERSION = "2023-06-01";
const memoire = new Map();

async function admin(jeton) {
  if (!jeton) return false;
  try {
    const r = await fetch(CARNET, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "p_moi", jeton }), signal: AbortSignal.timeout(8000) });
    const d = await r.json().catch(() => ({}));
    return r.ok && !!d.admin_general;
  } catch { return false; }
}
async function lire(chemin, params) {
  const cle = process.env.ANTHROPIC_ADMIN_KEY;
  const lignes = []; let page = null;
  for (let i = 0; i < 20; i++) {
    const u = new URL(API + chemin);
    for (const [k, v] of params) u.searchParams.append(k, v);
    if (page) u.searchParams.set("page", page);
    const r = await fetch(u, { headers: { "x-api-key": cle, "anthropic-version": VERSION }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Anthropic " + chemin + " : " + ((j.error && j.error.message) || "HTTP " + r.status));
    lignes.push(...(j.data || []));
    if (!j.has_more || !j.next_page) break;
    page = j.next_page;
  }
  return lignes;
}
// quantités d'une ligne d'usage, par nature (mêmes noms que le relevé de coût)
function natures(x) {
  const c = x.cache_creation || {};
  return {
    uncached_input_tokens: Number(x.uncached_input_tokens || 0),
    output_tokens: Number(x.output_tokens || 0),
    cache_read_input_tokens: Number(x.cache_read_input_tokens || 0),
    "cache_creation.ephemeral_5m_input_tokens": Number(c.ephemeral_5m_input_tokens || 0),
    "cache_creation.ephemeral_1h_input_tokens": Number(c.ephemeral_1h_input_tokens || 0),
  };
}
function bornes(mois) {
  // 14/12/2026 : le relevé ne doit pas porter sur l'avenir (mois en cours rendu VIDE avec une fin au lendemain) :
  // usage jusqu'à maintenant (à l'heure), coût jusqu'à aujourd'hui 0 h UTC (le relevé de coût travaille au jour)
  const [a, m] = mois.split("-").map(Number);
  const debut = new Date(Date.UTC(a, m - 1, 1)), finMois = new Date(Date.UTC(a, m, 1)), maintenant = new Date();
  const finUsage = new Date(Math.min(finMois.getTime(), maintenant.getTime())); finUsage.setUTCMinutes(0, 0, 0);
  const finCout = new Date(Math.min(finMois.getTime(), maintenant.getTime())); finCout.setUTCHours(0, 0, 0, 0);
  return { debut: debut.toISOString(), finUsage: (finUsage > debut ? finUsage : new Date(debut.getTime() + 3600e3)).toISOString(),
    finCout: finCout > debut ? finCout.toISOString() : null };
}

async function releve(mois) {
  const { debut, finUsage, finCout } = bornes(mois), fin = finUsage;
  const [cles, usage, couts] = await Promise.all([
    lire("/api_keys", [["limit", "100"]]),
    lire("/usage_report/messages", [["starting_at", debut], ["ending_at", finUsage], ["bucket_width", "1d"], ["limit", "31"], ["group_by[]", "api_key_id"], ["group_by[]", "model"]]),
    finCout ? lire("/cost_report", [["starting_at", debut], ["ending_at", finCout], ["limit", "31"], ["group_by[]", "description"]]) : Promise.resolve([]),
  ]);
  const nom = new Map(cles.map((k) => [k.id, k.name || k.id]));
  // usage : clé × modèle × nature
  // 18/12/2026 : l'usage des jours DÉJÀ FACTURÉS (avant finCout) sert à répartir le coût réel ; l'usage d'AUJOURD'HUI
  // (pas encore facturé par Anthropic) est mis à part et chiffré en ESTIMATION (« aujourd'hui, estimé »).
  const U = new Map();   // cle -> modele -> natures (jours facturés)
  const UJ = new Map();  // cle -> modele -> natures (aujourd'hui, non facturé)
  const parCle = new Map();   // cle -> {jours:Set, sortie, entree}
  const coupure = finCout ? new Date(finCout).getTime() : -Infinity;
  for (const b of usage) for (const x of b.results || []) {
    const k = x.api_key_id || "(console)", mo = x.model || "?";
    const cible = new Date(b.starting_at).getTime() >= coupure ? UJ : U;
    if (!cible.has(k)) cible.set(k, new Map());
    const n = natures(x), t = cible.get(k).get(mo) || {};
    for (const [a, v] of Object.entries(n)) t[a] = (t[a] || 0) + v;
    cible.get(k).set(mo, t);
    const p = parCle.get(k) || { jours: new Set(), entree: 0, sortie: 0 };
    const tot = Object.values(n).reduce((s, v) => s + v, 0);
    if (tot) p.jours.add(String(b.starting_at).slice(0, 10));
    p.entree += n.uncached_input_tokens + n.cache_read_input_tokens + n["cache_creation.ephemeral_5m_input_tokens"] + n["cache_creation.ephemeral_1h_input_tokens"];
    p.sortie += n.output_tokens;
    parCle.set(k, p);
  }
  // coût : poste (modèle × nature) — montants en cents (chaîne décimale)
  let total = 0, horsModele = 0;
  const postes = new Map();
  const parJour = new Map();
  for (const b of couts) for (const x of b.results || []) {
    const v = Number(x.amount || 0) / 100; if (!v) continue;
    total += v;
    const j = String(b.starting_at).slice(0, 10); parJour.set(j, (parJour.get(j) || 0) + v);
    if (x.model && x.token_type) { const c = x.model + "|" + x.token_type; postes.set(c, (postes.get(c) || 0) + v); }
    else horsModele += v;
  }
  // répartition
  const part = new Map();
  for (const [c, v] of postes) {
    const [mo, nat] = c.split("|");
    let somme = 0; const q = [];
    for (const [k, m] of U) { const n = (m.get(mo) || {})[nat] || 0; if (n) { q.push([k, n]); somme += n; } }
    if (!somme) { horsModele += v; continue; }
    for (const [k, n] of q) part.set(k, (part.get(k) || 0) + v * n / somme);
  }
  if (horsModele) {   // postes sans modèle (outils côté serveur, etc.) : au prorata du coût déjà réparti
    const base = [...part.values()].reduce((s, v) => s + v, 0);
    if (base) for (const [k, v] of part) part.set(k, v + horsModele * v / base);
  }
  // ESTIMATION DU JOUR (18/12/2026) : tarif unitaire RÉEL tiré de la facture du mois (coût du poste ÷ quantité facturée
  // du poste) ; pour une nature jamais facturée sur ce modèle, on prend le tarif le PLUS ÉLEVÉ connu pour cette nature
  // (estimation prudente, par excès) ; sans aucun tarif connu, la quantité est signalée « tarif inconnu ».
  const tarif = new Map(), plusCher = new Map();
  for (const [c, v] of postes) {
    const [mo, nat] = c.split("|"); let q = 0;
    for (const m of U.values()) q += (m.get(mo) || {})[nat] || 0;
    if (!q) continue;
    const t = v / q; tarif.set(c, t); plusCher.set(nat, Math.max(plusCher.get(nat) || 0, t));
  }
  const estime = new Map(); let estimeTotal = 0, inconnu = false;
  for (const [k, m] of UJ) {
    let e = 0;
    for (const [mo, n] of m) for (const [nat, q] of Object.entries(n)) {
      if (!q) continue;
      const t = tarif.has(mo + "|" + nat) ? tarif.get(mo + "|" + nat) : plusCher.get(nat);
      if (t == null) { inconnu = true; continue; }
      e += q * t;
    }
    estime.set(k, e); estimeTotal += e;
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  const outils = [...new Set([...part.keys(), ...parCle.keys()])].map((k) => {
    const p = parCle.get(k) || { jours: new Set(), entree: 0, sortie: 0 };
    const mods = new Set([...((U.get(k) || new Map()).keys()), ...((UJ.get(k) || new Map()).keys())]);
    return { outil: k === "(console)" ? "Console (essais à la main)" : nom.get(k) || k, cout: r2(part.get(k) || 0),
      estime_jour: r2(estime.get(k) || 0), actif_aujourdhui: UJ.has(k),
      jours_actifs: p.jours.size, entree: p.entree, sortie: p.sortie, modeles: [...mods] };
  }).sort((a, b) => (b.cout + b.estime_jour) - (a.cout + a.estime_jour));
  const partages = new Map(); for (const k of cles) { const n = (k.name || "").trim().toUpperCase(); partages.set(n, (partages.get(n) || 0) + 1); }
  return { mois, du: debut, au: fin, devise: "USD", total: r2(total), facture_jusqu_au: finCout,
    estime_jour: r2(estimeTotal), total_avec_jour: r2(total + estimeTotal), tarif_inconnu: inconnu, outils,
    par_jour: [...parJour].sort().map(([jour, v]) => ({ jour, cout: Math.round(v * 100) / 100 })),
    cles: cles.filter((k) => k.status !== "archived").map((k) => ({ nom: k.name, etat: k.status })),
    lu_le: new Date().toISOString() };
}

async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ erreur: "GET seulement" });
  if (!(await admin(String(req.headers["x-carnet-jeton"] || "")))) return res.status(401).json({ erreur: "réservé à l'administrateur général (connexion CARNET)" });
  if (!process.env.ANTHROPIC_ADMIN_KEY) return res.status(503).json({ erreur: "clé d'administration absente : variable ANTHROPIC_ADMIN_KEY du projet connexion" });
  const ici = new Date().toLocaleDateString("fr-CA", { timeZone: "Europe/Paris" }).slice(0, 7);
  const mois = /^\d{4}-\d{2}$/.test(String(req.query?.mois || "")) ? String(req.query.mois) : ici;
  const m = memoire.get(mois);
  if (m && Date.now() - m.le < 10 * 60 * 1000 && req.query?.frais == null) return res.status(200).json(m.d);
  try { const d = await releve(mois); memoire.set(mois, { le: Date.now(), d }); return res.status(200).json(d); }
  catch (e) { return res.status(502).json({ erreur: String(e.message || e).slice(0, 300) }); }
}
module.exports = handler;
module.exports._interne = { releve, natures, bornes };
