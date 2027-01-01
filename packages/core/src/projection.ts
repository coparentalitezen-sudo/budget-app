import { somme, round, type Cents } from './money.ts';
import { ajouterJours, bornesCycle, cycleDe, datesDuJour, ecartJours, joursRestantsCycle } from './cycle.ts';
import { actifSansDate, datesCharge, datesRevenu, estSalaire } from './occurrences.ts';
import type { DateISO } from './periode.ts';
import type { Compte, Configuration, Transaction } from './types.ts';
import { situationEpargne, synthetiserMois } from './budget.ts';
import { calculerSoldeTheorique, type SoldeCompte } from './rapprochement.ts';

export interface LigneRecurrente {
  nom: string;
  montant: Cents;
  /** Date réelle attendue. `null` = jour non confirmé. */
  date: DateISO | null;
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
        ? actifSansDate(c, p) ? [{ nom: c.nom, montant: c.montant, date: null }] : []
        : datesCharge(c, reste).map((date) => ({ nom: c.nom, montant: c.montant, date })),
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

  const {
    revenus: revenusAVenirDetail,
    charges: chargesAVenirDetail,
    provisions: provisionsAVenirDetail,
  } = recurrentsAVenir(config, aujourdhui);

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

  const compteCourant = config.comptes.find((c) => c.type === 'courant');
  const soldeActuel = compteCourant ? calculerSoldeTheorique(transactions, compteCourant).soldeTheorique : null;

  const { revenusAVenir, chargesAVenir, provisionsAVenir, epargneAVenir, fluxNonDates } =
    calculerRecurrentsAVenir(config, transactions, aujourdhui);

  const mois = synthetiserMois(config, transactions, p);
  const rythme = joursEcoules > 0 ? round(mois.depensesVariables / joursEcoules) : 0;
  const variablesAVenirTendanciel = rythme * jrCycle;
  const variablesAVenirPrudent = Math.max(0, mois.resteADepenser);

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
    soldeProjetePrudent: socle === null ? null : socle - variablesAVenirPrudent,
    soldeProjeteTendanciel: socle === null ? null : socle - variablesAVenirTendanciel,
    rythmeQuotidienConstate: rythme,
    fluxNonDates,
  };
}

export interface SoldeTheoriqueProjete extends SoldeCompte {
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
 * Volontairement UNE seule valeur, pas deux hypothèses : le prochain relevé
 * importé révèle de lui-même l'écart via le rapprochement bancaire, aucun
 * besoin d'un second chiffre « prudent »/« tendanciel » ici.
 */
export function projeterSoldeTheorique(
  config: Configuration,
  transactions: Transaction[],
  compte: Compte,
  aujourdhui: DateISO,
): SoldeTheoriqueProjete {
  const base = calculerSoldeTheorique(transactions, compte);
  const recurrents = calculerRecurrentsAVenir(config, transactions, aujourdhui);
  const { revenusAVenir, chargesAVenir, provisionsAVenir, epargneAVenir } = recurrents;

  return {
    ...base,
    ...recurrents,
    soldeTheorique:
      base.soldeTheorique === null
        ? null
        : base.soldeTheorique + revenusAVenir - chargesAVenir - provisionsAVenir - epargneAVenir,
  };
}
