import { somme, round, type Cents } from './money.ts';
import { jourDuMois, joursDansMois, joursRestantsMois, periodeDe, type DateISO } from './periode.ts';
import type { Compte, Configuration, Transaction } from './types.ts';
import { situationEpargne, synthetiserMois } from './budget.ts';
import { calculerSoldeTheorique, type SoldeCompte } from './rapprochement.ts';

export interface LigneRecurrente {
  nom: string;
  montant: Cents;
  categorieId?: string;
}

interface RecurrentsAVenir {
  revenusAVenir: Cents;
  chargesAVenir: Cents;
  provisionsAVenir: Cents;
  epargneAVenir: Cents;
  /** Détail nominatif, pour l'affichage (« qu'est-ce qui compte, exactement ? »). */
  revenusAVenirDetail: LigneRecurrente[];
  chargesAVenirDetail: LigneRecurrente[];
  provisionsAVenirDetail: LigneRecurrente[];
  /** Flux dont le jour de valeur n'est pas confirmé (traités prudemment). */
  fluxNonDates: string[];
}

/**
 * Opérations récurrentes (revenus, charges, provisions, épargne) attendues
 * d'ici la fin du mois — utilisé à la fois par `projeterSolde` et par
 * `projeterSoldeTheorique`, pour que les deux ne divergent jamais sur ce
 * qui compte comme « à venir ».
 *
 * Hypothèses explicites :
 * - un flux récurrent dont le `jour` est déjà passé est considéré comme
 *   exécuté (le rapprochement bancaire mensuel corrige cet écart) ;
 * - un flux dont le jour n'est PAS confirmé (`jour: null`) est traité
 *   prudemment : un revenu est supposé déjà encaissé (donc aucune rentrée
 *   à venir n'est promise), une charge est supposée encore à décaisser.
 *   L'erreur penche toujours du côté défavorable.
 */
function calculerRecurrentsAVenir(
  config: Configuration,
  transactions: Transaction[],
  aujourdhui: DateISO,
): RecurrentsAVenir {
  const p = periodeDe(aujourdhui);
  const jour = jourDuMois(aujourdhui);

  const fluxNonDates = [
    ...config.revenus.filter((r) => r.jour === null).map((r) => r.nom),
    ...config.charges.filter((c) => c.jour === null).map((c) => c.nom),
    ...config.provisions.filter((pr) => pr.jourDotation === null).map((pr) => pr.nom),
  ];

  const actif = (e: { debut?: string; fin?: string }) =>
    (!e.debut || p >= e.debut) && (!e.fin || p <= e.fin);

  const compte = config.comptes.find((c) => c.type === 'courant');
  const dejaRetenu = new Set<string>();
  const estDejaSaisi = (type: 'revenu' | 'depense', montant: Cents, dateJour: number | null, categorieId?: string) => {
    if (!compte || dateJour === null) return false;
    const jourAttendu = Math.min(dateJour, joursDansMois(p));
    const candidats = transactions.filter((t) => t.compteId === compte.id &&
      periodeDe(t.date) === p && (t.type === type || (type === 'depense' && t.type === 'facture')) &&
      t.montant === montant && (!categorieId || t.categorieId === categorieId) &&
      Math.abs(jourDuMois(t.date) - jourAttendu) <= 3 &&
      (t.pointage === 'pointed' || !compte.soldeDate || t.date >= compte.soldeDate) &&
      !dejaRetenu.has(t.id));
    if (candidats.length !== 1) return false;
    dejaRetenu.add(candidats[0]!.id);
    return true;
  };

  const revenusEchus = config.revenus.filter((r) =>
    actif(r) && r.jour !== null && Math.min(r.jour, joursDansMois(p)) > jour &&
    !estDejaSaisi('revenu', r.montant, r.jour));
  const moisNumero = Number(p.slice(5, 7));
  const chargesEchues = config.charges.filter(
    (c) => actif(c) && !c.moisExclus?.includes(moisNumero) &&
      (c.jour === null || Math.min(c.jour, joursDansMois(p)) > jour) &&
      !estDejaSaisi('depense', c.montant, c.jour, c.categorieId),
  );
  const provisionsEchues = config.provisions.filter(
    (pr) => pr.jourDotation === null || pr.jourDotation > jour,
  );

  const revenusAVenirDetail = revenusEchus.map((r) => ({ nom: r.nom, montant: r.montant }));
  const chargesAVenirDetail = chargesEchues.map((c) => ({ nom: c.nom, montant: c.montant, categorieId: c.categorieId }));
  const provisionsAVenirDetail = provisionsEchues.flatMap((pr) => {
    const compte = config.comptes.find((c) => c.type === 'courant');
    const categories = config.categories.filter((c) => c.nature === 'provision' && c.nom === pr.nom);
    // Une dotation programmée reste distincte. Sans jour de transfert, des
    // paiements directs mensuels rapprochés peuvent déjà couvrir cette réserve.
    const montant = compte && categories.length === 1 && pr.jourDotation === null
      ? resteProvisionDirecte(pr.dotationMensuelle, categories[0]!.id, compte, transactions, p)
      : pr.dotationMensuelle;
    return montant > 0 ? [{ nom: pr.nom, montant }] : [];
  });

  const revenusAVenir = somme(revenusEchus.map((r) => r.montant));
  const chargesAVenir = somme(chargesEchues.map((c) => c.montant));
  const provisionsAVenir = somme(provisionsAVenirDetail.map((pr) => pr.montant));

  const mois = synthetiserMois(config, transactions, p);
  // On projette le versement RÉELLEMENT exécutable, pas l'objectif théorique :
  // projeter 200 € alors que le budget n'en dégage que 10,79 € produirait un
  // faux découvert et masquerait la vraie information (l'écart à l'objectif).
  const epargneAVenir = Math.max(
    0,
    situationEpargne(config, p).versementBudgetaire - mois.epargneRealisee,
  );

  return {
    revenusAVenir, chargesAVenir, provisionsAVenir, epargneAVenir,
    revenusAVenirDetail, chargesAVenirDetail, provisionsAVenirDetail,
    fluxNonDates,
  };
}

function resteProvisionDirecte(
  reserve: Cents, categorieId: string, compte: Compte, transactions: Transaction[], p: string,
): Cents {
  const moisIndex = (periode: string) => Number(periode.slice(0, 4)) * 12 + Number(periode.slice(5, 7));
  const mois = moisIndex(p);
  const paiements = transactions.filter((t) => t.compteId === compte.id && t.categorieId === categorieId &&
    (t.type === 'depense' || t.type === 'facture') && t.pointage === 'pointed' &&
    t.montant >= reserve * 0.9 && t.montant <= reserve * 1.1 &&
    moisIndex(periodeDe(t.date)) >= mois - 3 && moisIndex(periodeDe(t.date)) <= mois);
  const precedents = paiements.filter((t) => periodeDe(t.date) < p)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (new Set(precedents.map((t) => periodeDe(t.date))).size < 2) return reserve;
  return paiements.some((t) => periodeDe(t.date) === p) ? 0 : precedents[0]!.montant;
}

interface LigneEnveloppeRestante extends LigneRecurrente {
  categorieId: string;
}

function enveloppesRestantes(
  config: Configuration,
  transactions: Transaction[],
  compte: Compte,
  p: string,
  chargesAVenir: LigneRecurrente[],
): LigneEnveloppeRestante[] {
  const net = new Map<string, Cents>();
  for (const t of transactions) {
    if (t.compteId !== compte.id || !t.categorieId || periodeDe(t.date) !== p) continue;
    // Une ligne ancienne non rapprochée n'est pas considérée comme payée.
    if (t.pointage !== 'pointed' && compte.soldeDate && t.date < compte.soldeDate) continue;
    const signe = t.type === 'depense' || t.type === 'facture' ? 1 :
      t.type === 'remboursement' ? -1 : 0;
    net.set(t.categorieId, (net.get(t.categorieId) ?? 0) + signe * t.montant);
  }
  const dejaPrevu = new Map<string, Cents>();
  for (const c of chargesAVenir) {
    if (c.categorieId) dejaPrevu.set(c.categorieId, (dejaPrevu.get(c.categorieId) ?? 0) + c.montant);
  }
  return config.budgetVariable.flatMap((e) => {
    const cat = config.categories.find((c) => c.id === e.categorieId);
    if (!cat || (cat.nature !== 'variable' && cat.nature !== 'fixe')) return [];
    const montant = Math.max(0, e.montantPrevu - Math.max(0, net.get(cat.id) ?? 0)
      - (dejaPrevu.get(cat.id) ?? 0));
    return montant > 0 ? [{ categorieId: cat.id, nom: cat.nom, montant }] : [];
  });
}

export interface ProjectionSolde {
  /** `null` si le solde du compte courant n'est pas renseigné. */
  soldeActuel: Cents | null;
  revenusAVenir: Cents;
  chargesAVenir: Cents;
  provisionsAVenir: Cents;
  epargneAVenir: Cents;
  /** Hypothèse prudente : toutes les enveloppes variables sont consommées. */
  soldeProjetePrudent: Cents | null;
  /** Hypothèse tendancielle : le rythme de dépense actuel se poursuit. */
  soldeProjeteTendanciel: Cents | null;
  rythmeQuotidienConstate: Cents;
  /** Flux dont le jour de valeur n'est pas confirmé (traités prudemment). */
  fluxNonDates: string[];
}

/**
 * Risque de découvert à fin de mois, sous deux hypothèses de dépense
 * variable — sert uniquement à `genererAlertes` (voir `alertes.ts`).
 *
 * Part du solde THÉORIQUE (relevé + opérations non pointées), pas du seul
 * solde du relevé : sans ça, toute opération saisie mais pas encore
 * retrouvée sur un relevé serait invisible de la projection, faisant
 * diverger l'alerte de risque de découvert de la réalité déjà connue de
 * l'application.
 */
export function projeterSolde(
  config: Configuration,
  transactions: Transaction[],
  aujourdhui: DateISO,
): ProjectionSolde {
  const p = periodeDe(aujourdhui);
  const jour = jourDuMois(aujourdhui);
  const jrMois = joursRestantsMois(aujourdhui);
  const joursEcoules = jour;

  const compteCourant = config.comptes.find((c) => c.type === 'courant');
  const transactionsRetenues = transactions.filter((t) => periodeDe(t.date) <= p);
  const soldeActuel = compteCourant ? calculerSoldeTheorique(transactionsRetenues, compteCourant).soldeTheorique : null;

  const { revenusAVenir, chargesAVenir, provisionsAVenir, epargneAVenir, fluxNonDates } =
    calculerRecurrentsAVenir(config, transactions, aujourdhui);

  const mois = synthetiserMois(config, transactions, p);
  const rythme = joursEcoules > 0 ? round(mois.depensesVariables / joursEcoules) : 0;
  const variablesAVenirTendanciel = rythme * jrMois;
  const prevision = compteCourant ? projeterSoldeTheorique(config, transactions, compteCourant, aujourdhui) : null;

  // Sans solde de départ, aucune projection n'est produite : afficher un
  // chiffre calculé sur un solde supposé nul serait trompeur.
  const socle =
    soldeActuel === null
      ? null
      : soldeActuel + revenusAVenir - chargesAVenir - provisionsAVenir - epargneAVenir;

  return {
    soldeActuel,
    revenusAVenir,
    chargesAVenir,
    provisionsAVenir,
    epargneAVenir,
    soldeProjetePrudent: prevision?.soldeFinMoisPrevu ?? null,
    soldeProjeteTendanciel: socle === null ? null : socle - variablesAVenirTendanciel,
    rythmeQuotidienConstate: rythme,
    fluxNonDates,
  };
}

export interface SoldeTheoriqueProjete extends SoldeCompte {
  soldeFinMoisPrevu: Cents | null;
  revenusEncaisses: Cents;
  depensesPayees: Cents;
  remboursementsEncaisses: Cents;
  revenusRestantARecevoir: Cents;
  depensesRestantAPayer: Cents;
  enveloppesAVenir: Cents;
  enveloppesAVenirDetail: LigneEnveloppeRestante[];
  revenusAVenir: Cents;
  chargesAVenir: Cents;
  provisionsAVenir: Cents;
  epargneAVenir: Cents;
  revenusAVenirDetail: LigneRecurrente[];
  chargesAVenirDetail: LigneRecurrente[];
  provisionsAVenirDetail: LigneRecurrente[];
  /** Flux dont le jour de valeur n'est pas confirmé (traités prudemment). */
  fluxNonDates: string[];
}

/**
 * Solde théorique du compte courant, enrichi des opérations RÉCURRENTES
 * encore attendues d'ici la fin du mois (revenus, charges, provisions,
 * épargne — jamais les dépenses variables, trop incertaines pour être
 * comptées comme un fait). `soldeTheorique` porte donc :
 *
 *   solde du relevé + opérations non pointées + récurrentes à venir.
 *
 * Le prévisionnel de fin de mois est distinct : il déduit le reste des
 * enveloppes, en complément des charges déjà incluses dans le solde théorique.
 */
export function projeterSoldeTheorique(
  config: Configuration,
  transactions: Transaction[],
  compte: Compte,
  aujourdhui: DateISO,
): SoldeTheoriqueProjete {
  const periode = periodeDe(aujourdhui);
  const transactionsRetenues = transactions.filter((t) => periodeDe(t.date) <= periode);
  const base = calculerSoldeTheorique(transactionsRetenues, compte);
  const operationsConfirmees = transactionsRetenues.filter((t) =>
    t.compteId === compte.id && periodeDe(t.date) === periode && t.pointage === 'pointed' && t.date <= aujourdhui);
  const aVenirSaisies = base.operationsNonPointees.map((l) => l.transaction).filter((t) =>
    t.compteId === compte.id && periodeDe(t.date) === periode && t.date > aujourdhui);
  const revenus = (ops: Transaction[]) => somme(ops.filter((t) => t.type === 'revenu').map((t) => t.montant));
  const depenses = (ops: Transaction[]) =>
    somme(ops.filter((t) => t.type === 'depense' || t.type === 'facture').map((t) => t.montant));

  const recurrents = calculerRecurrentsAVenir(config, transactions, aujourdhui);
  const { revenusAVenir, chargesAVenir, provisionsAVenir, epargneAVenir } = recurrents;

  const soldeTheorique = base.soldeTheorique === null ? null
    : base.soldeTheorique + revenusAVenir - chargesAVenir - provisionsAVenir - epargneAVenir;
  const enveloppesAVenirDetail = enveloppesRestantes(
    config, transactions, compte, periodeDe(aujourdhui), recurrents.chargesAVenirDetail,
  );
  const enveloppesAVenir = somme(enveloppesAVenirDetail.map((e) => e.montant));
  return {
    ...base,
    ...recurrents,
    soldeTheorique,
    revenusEncaisses: revenus(operationsConfirmees),
    depensesPayees: depenses(operationsConfirmees),
    remboursementsEncaisses: somme(operationsConfirmees.filter((t) => t.type === 'remboursement').map((t) => t.montant)),
    revenusRestantARecevoir: revenusAVenir + revenus(aVenirSaisies),
    depensesRestantAPayer: chargesAVenir + enveloppesAVenir + depenses(aVenirSaisies),
    soldeFinMoisPrevu: soldeTheorique === null ? null : soldeTheorique - enveloppesAVenir,
    enveloppesAVenir,
    enveloppesAVenirDetail,
  };
}
