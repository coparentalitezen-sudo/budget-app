import { somme, round, type Cents } from './money.ts';
import { ajouterJours, bornesCycle, cycleDe, dansBornes, datesDuJour, ecartJours, joursRestantsCycle } from './cycle.ts';
import { actifSansDate, datesCharge, datesRevenu, estSalaire } from './occurrences.ts';
import { ajouterMois, type DateISO, type Periode } from './periode.ts';
import type { Compte, Configuration, Transaction } from './types.ts';
import { situationEpargne, synthetiserMois } from './budget.ts';
import { calculerSoldeTheorique, type SoldeCompte } from './rapprochement.ts';

export interface LigneRecurrente {
  nom: string;
  montant: Cents;
  /** Date réelle attendue. `null` = jour non confirmé. */
  date: DateISO | null;
  categorieId?: string;
}

/**
 * Récurrentes attendues de DEMAIN à la fin du cycle, chacune à sa date
 * réelle — celles d'aujourd'hui sont déjà matérialisées par
 * `operationsRecurrentesAGenerer`, donc jamais comptées deux fois.
 */
export function recurrentsAVenir(
  config: Configuration,
  aujourdhui: DateISO,
): { revenus: LigneRecurrente[]; charges: LigneRecurrente[]; provisions: LigneRecurrente[] } {
  const p = cycleDe(aujourdhui, config.reglageCycle);
  const reste = { debut: ajouterJours(aujourdhui, 1), fin: bornesCycle(p, config.reglageCycle).fin };

  return {
    // Revenu sans date confirmée -> supposé déjà encaissé (prudent).
    revenus: config.revenus.flatMap((r) =>
      datesRevenu(r, config, reste).map((date) => ({ nom: r.nom, montant: r.montant, date })),
    ),
    // Charge sans date confirmée -> supposée encore à décaisser (prudent).
    charges: config.charges.flatMap((c): LigneRecurrente[] =>
      c.jour === null
        ? actifSansDate(c, p) ? [{ nom: c.nom, montant: c.montant, date: null, categorieId: c.categorieId }] : []
        : datesCharge(c, reste).map((date) => ({ nom: c.nom, montant: c.montant, date, categorieId: c.categorieId })),
    ),
    // Une dotation est versée une seule fois par cycle.
    provisions: config.provisions.flatMap((pr): LigneRecurrente[] => {
      const date = pr.jourDotation === null ? null : datesDuJour(pr.jourDotation, reste)[0];
      return date === undefined ? [] : [{ nom: pr.nom, montant: pr.dotationMensuelle, date }];
    }),
  };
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
 * d'ici la fin du cycle — utilisé à la fois par `projeterSolde` et par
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
  const p = cycleDe(aujourdhui, config.reglageCycle);

  const fluxNonDates = [
    ...config.revenus
      .filter((r) => r.jour === null && !(config.reglageCycle?.mode === 'paie' && estSalaire(r)))
      .map((r) => r.nom),
    ...config.charges.filter((c) => c.jour === null).map((c) => c.nom),
    ...config.provisions.filter((pr) => pr.jourDotation === null).map((pr) => pr.nom),
  ];

  const compte = config.comptes.find((c) => c.type === 'courant');
  const bornes = bornesCycle(p, config.reglageCycle);

  // Une échéance future déjà saisie (ou importée) ne doit pas compter deux fois.
  const dejaRetenu = new Set<string>();
  const estDejaSaisi = (type: 'revenu' | 'depense', l: LigneRecurrente): boolean => {
    const date = l.date;
    if (!compte || date === null) return false;
    const candidats = transactions.filter((t) => t.compteId === compte.id &&
      dansBornes(t.date, bornes) && (t.type === type || (type === 'depense' && t.type === 'facture')) &&
      t.montant === l.montant && (!l.categorieId || t.categorieId === l.categorieId) &&
      Math.abs(ecartJours(t.date, date)) <= 3 &&
      (t.pointage === 'pointed' || !compte.soldeDate || t.date >= compte.soldeDate) &&
      !dejaRetenu.has(t.id));
    if (candidats.length !== 1) return false;
    dejaRetenu.add(candidats[0]!.id);
    return true;
  };

  const attendus = recurrentsAVenir(config, aujourdhui);
  const revenusAVenirDetail = attendus.revenus.filter((l) => !estDejaSaisi('revenu', l));
  const chargesAVenirDetail = attendus.charges.filter((l) => !estDejaSaisi('depense', l));
  const provisionsAVenirDetail = attendus.provisions.flatMap((l) => {
    const categories = config.categories.filter((c) => c.nature === 'provision' && c.nom === l.nom);
    // Une dotation programmée reste distincte. Sans jour de transfert, des
    // paiements directs mensuels rapprochés peuvent déjà couvrir cette réserve.
    const montant = compte && categories.length === 1 && l.date === null
      ? resteProvisionDirecte(config, l.montant, categories[0]!.id, compte, transactions, p)
      : l.montant;
    return montant > 0 ? [{ ...l, montant }] : [];
  });

  const revenusAVenir = somme(revenusAVenirDetail.map((l) => l.montant));
  const chargesAVenir = somme(chargesAVenirDetail.map((l) => l.montant));
  const provisionsAVenir = somme(provisionsAVenirDetail.map((l) => l.montant));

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
  config: Configuration, reserve: Cents, categorieId: string, compte: Compte, transactions: Transaction[], p: Periode,
): Cents {
  const cycle = (t: Transaction) => cycleDe(t.date, config.reglageCycle);
  const plusAncien = ajouterMois(p, -3);
  const paiements = transactions.filter((t) => t.compteId === compte.id && t.categorieId === categorieId &&
    (t.type === 'depense' || t.type === 'facture') && t.pointage === 'pointed' &&
    t.montant >= reserve * 0.9 && t.montant <= reserve * 1.1 &&
    cycle(t) >= plusAncien && cycle(t) <= p);
  const precedents = paiements.filter((t) => cycle(t) < p)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (new Set(precedents.map(cycle)).size < 2) return reserve;
  return paiements.some((t) => cycle(t) === p) ? 0 : precedents[0]!.montant;
}

interface LigneEnveloppeRestante {
  nom: string;
  montant: Cents;
  categorieId: string;
}

function enveloppesRestantes(
  config: Configuration,
  transactions: Transaction[],
  compte: Compte,
  p: Periode,
  chargesAVenir: LigneRecurrente[],
): LigneEnveloppeRestante[] {
  const bornes = bornesCycle(p, config.reglageCycle);
  const net = new Map<string, Cents>();
  for (const t of transactions) {
    if (t.compteId !== compte.id || !t.categorieId || !dansBornes(t.date, bornes)) continue;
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
 * Risque de découvert à fin de cycle, sous deux hypothèses de dépense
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
  const p = cycleDe(aujourdhui, config.reglageCycle);
  const jrCycle = joursRestantsCycle(aujourdhui, config.reglageCycle);
  const joursEcoules = ecartJours(bornesCycle(p, config.reglageCycle).debut, aujourdhui) + 1;

  const mois = synthetiserMois(config, transactions, p);
  const compteCourant = config.comptes.find((c) => c.type === 'courant');
  const transactionsRetenues = transactions.filter((t) => t.date <= mois.bornes.fin);
  const soldeActuel = compteCourant ? calculerSoldeTheorique(transactionsRetenues, compteCourant).soldeTheorique : null;

  const { revenusAVenir, chargesAVenir, provisionsAVenir, epargneAVenir, fluxNonDates } =
    calculerRecurrentsAVenir(config, transactions, aujourdhui);

  const rythme = joursEcoules > 0 ? round(mois.depensesVariables / joursEcoules) : 0;
  const variablesAVenirTendanciel = rythme * jrCycle;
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
  /** Prévision à la FIN DU CYCLE, enveloppes restantes déduites. */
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
 * encore attendues d'ici la fin du cycle (revenus, charges, provisions,
 * épargne — jamais les dépenses variables, trop incertaines pour être
 * comptées comme un fait). `soldeTheorique` porte donc :
 *
 *   solde du relevé + opérations non pointées + récurrentes à venir.
 *
 * Le prévisionnel de fin de cycle est distinct : il déduit le reste des
 * enveloppes, en complément des charges déjà incluses dans le solde théorique.
 */
export function projeterSoldeTheorique(
  config: Configuration,
  transactions: Transaction[],
  compte: Compte,
  aujourdhui: DateISO,
): SoldeTheoriqueProjete {
  const periode = cycleDe(aujourdhui, config.reglageCycle);
  const bornes = bornesCycle(periode, config.reglageCycle);
  const transactionsRetenues = transactions.filter((t) => t.date <= bornes.fin);
  const base = calculerSoldeTheorique(transactionsRetenues, compte);
  const operationsConfirmees = transactionsRetenues.filter((t) =>
    t.compteId === compte.id && dansBornes(t.date, bornes) && t.pointage === 'pointed' && t.date <= aujourdhui);
  const aVenirSaisies = base.operationsNonPointees.map((l) => l.transaction).filter((t) =>
    t.compteId === compte.id && dansBornes(t.date, bornes) && t.date > aujourdhui);
  const revenus = (ops: Transaction[]) => somme(ops.filter((t) => t.type === 'revenu').map((t) => t.montant));
  const depenses = (ops: Transaction[]) =>
    somme(ops.filter((t) => t.type === 'depense' || t.type === 'facture').map((t) => t.montant));

  const recurrents = calculerRecurrentsAVenir(config, transactions, aujourdhui);
  const { revenusAVenir, chargesAVenir, provisionsAVenir, epargneAVenir } = recurrents;

  const soldeTheorique = base.soldeTheorique === null ? null
    : base.soldeTheorique + revenusAVenir - chargesAVenir - provisionsAVenir - epargneAVenir;
  const enveloppesAVenirDetail = enveloppesRestantes(
    config, transactions, compte, periode, recurrents.chargesAVenirDetail,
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
