import type { Cents } from './money.ts';
import { bornesCycle, cycleDe, ecartJours, type BornesCycle } from './cycle.ts';
import { datesCharge, datesRevenu, estSalaire } from './occurrences.ts';
import { jourDuMois, periodeDe, type DateISO } from './periode.ts';
import { normaliser } from './texte.ts';
import type { Configuration, Transaction } from './types.ts';

/**
 * Matérialisation des opérations récurrentes échues.
 *
 * Jusqu'ici, une charge ou un revenu dont le jour était déjà passé était
 * simplement IGNORÉ du calcul de projection (`calculerRecurrentsAVenir`,
 * voir `projection.ts`) : on supposait qu'il « avait dû se produire »,
 * sans aucune trace dans les opérations. Le solde théorique semblait alors
 * ne montrer que des sorties d'argent, jamais l'entrée pourtant échue le
 * jour même (ex. le salaire, payé aujourd'hui).
 *
 * Cette fonction produit à la place de VRAIES transactions, en statut
 * `pending`/non pointée, dès que le jour configuré est atteint — visibles
 * dans Opérations, comptées dans le solde théorique comme n'importe quelle
 * opération non pointée, et confirmées (ou corrigées) plus tard par le
 * rapprochement bancaire. `recurrentsAVenir` ne projette que les échéances
 * STRICTEMENT futures : aucun chevauchement, donc aucun double comptage.
 *
 * Un revenu ou une charge sans jour confirmé (`jour: null`) n'est jamais
 * matérialisé ici : il n'y a pas de date certaine à laquelle déclencher la
 * génération. Il reste géré comme avant, par hypothèse dans la projection.
 */

export interface OperationRecurrenteAGenerer {
  /** Déterministe (jamais aléatoire) : la même échéance ne génère jamais deux fois la même ligne. */
  id: string;
  type: 'revenu' | 'depense';
  date: DateISO;
  montant: Cents;
  categorieId: string | null;
  compteId: string;
  description: string;
}

/** FNV-1a répété avec un sel différent : suffisant pour un identifiant stable, pas pour de la cryptographie. */
function idDeterministe(graine: string): string {
  const fnv1a = (sel: number): string => {
    let h = (0x811c9dc5 ^ sel) >>> 0;
    for (let i = 0; i < graine.length; i++) {
      h ^= graine.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  const hex32 = fnv1a(0) + fnv1a(1) + fnv1a(2) + fnv1a(3);
  return `${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-${hex32.slice(12, 16)}-${hex32.slice(16, 20)}-${hex32.slice(20, 32)}`;
}

/** Une échéance récurrente, à sa date réelle. */
interface Echeance {
  elementId: string;
  nom: string;
  type: 'revenu' | 'depense';
  montant: Cents;
  categorieId: string | null;
  date: DateISO;
  salaire: boolean;
}

function echeancesEntre(config: Configuration, b: BornesCycle): Echeance[] {
  return [
    ...config.revenus.flatMap((r) =>
      datesRevenu(r, config, b).map((date): Echeance => ({
        elementId: r.id, nom: r.nom, type: 'revenu', montant: r.montant, categorieId: null, date,
        salaire: config.reglageCycle?.mode === 'paie' && estSalaire(r),
      })),
    ),
    ...config.charges.flatMap((c) =>
      datesCharge(c, b).map((date): Echeance => ({
        elementId: c.id, nom: c.nom, type: 'depense', montant: c.montant, categorieId: c.categorieId, date,
        salaire: false,
      })),
    ),
  ];
}

/**
 * L'identifiant porte le mois CALENDAIRE de l'échéance, jamais le cycle :
 * il reste celui des versions précédentes, donc une opération déjà générée
 * est reconnue après le passage aux cycles de paie — et après tout
 * changement ultérieur de réglage.
 */
const idEcheance = (e: Echeance): string =>
  idDeterministe(`${e.type === 'revenu' ? 'revenu' : 'charge'}:${e.elementId}:${periodeDe(e.date)}`);

/** Écart toléré entre l'échéance et l'opération réelle, quand elles ne sont pas dans le même mois. */
const TOLERANCE_JOURS = 10;
/** Un salaire varie (primes, heures) et peut être versé un peu avant ou après la date calculée. */
const TOLERANCE_JOURS_SALAIRE = 5;
const TOLERANCE_MONTANT_SALAIRE = 0.15;

/**
 * L'opération qui couvre déjà cette échéance, s'il y en a une — générée
 * auparavant, saisie à la main ou importée d'un relevé. Le mois calendaire
 * ne suffit plus : un prélèvement du 1er peut passer le 31.
 */
function transactionCorrespondante(transactions: Transaction[], e: Echeance): Transaction | undefined {
  const id = idEcheance(e);
  const generee = transactions.find((t) => t.id === id);
  if (generee) return generee;

  return transactions.find((t) => {
    const memeSens = e.type === 'revenu' ? t.type === 'revenu' : t.type === 'depense' || t.type === 'facture';
    if (!memeSens) return false;
    const ecart = Math.abs(ecartJours(e.date, t.date));
    if (t.montant === e.montant) return periodeDe(t.date) === periodeDe(e.date) || ecart <= TOLERANCE_JOURS;
    if (!e.salaire || ecart > TOLERANCE_JOURS_SALAIRE) return false;
    return (
      /\b(SALAIRE|PAIE)\b/.test(normaliser(`${t.commercant ?? ''} ${t.description ?? ''}`)) ||
      Math.abs(t.montant - e.montant) <= e.montant * TOLERANCE_MONTANT_SALAIRE
    );
  });
}

export interface OptionsGeneration {
  /**
   * Remonter avant le début du cycle : une échéance de la veille de la paie
   * ne doit pas être perdue si l'application n'a été ouverte que le lendemain.
   */
  depuis?: DateISO;
  /** Identifiants déjà générés une fois : supprimés par l'utilisateur, ils ne reviennent pas. */
  dejaGenerees?: ReadonlySet<string>;
}

export function operationsRecurrentesAGenerer(
  config: Configuration,
  transactions: Transaction[],
  aujourdhui: DateISO,
  options: OptionsGeneration = {},
): OperationRecurrenteAGenerer[] {
  const compteCourant = config.comptes.find((c) => c.type === 'courant');
  if (!compteCourant) return [];

  const debut =
    options.depuis ?? bornesCycle(cycleDe(aujourdhui, config.reglageCycle), config.reglageCycle).debut;

  return echeancesEntre(config, { debut, fin: aujourdhui })
    .filter((e) => !options.dejaGenerees?.has(idEcheance(e)) && !transactionCorrespondante(transactions, e))
    .map((e) => ({
      id: idEcheance(e),
      type: e.type,
      date: e.date,
      montant: e.montant,
      categorieId: e.categorieId,
      compteId: compteCourant.id,
      description: `${e.nom} (généré automatiquement, jour ${jourDuMois(e.date)})`,
    }));
}

export interface EcheancePassee {
  nom: string;
  type: 'revenu' | 'depense';
  montant: Cents;
  /** Date réelle de l'échéance. */
  date: DateISO;
  /**
   * La transaction retrouvée pour cette échéance, s'il y en a une — pointée
   * (confirmée par un relevé) ou non. `undefined` = aucune trace trouvée, ce
   * qui ne devrait normalement pas arriver puisque
   * `operationsRecurrentesAGenerer` en crée une dès que le jour est atteint.
   */
  transaction: Transaction | undefined;
}

/**
 * Échéances confirmées déjà passées dans le cycle en cours, avec la
 * transaction qui les couvre si elle existe — pour EXPLIQUER un solde
 * théorique, jamais pour le recalculer : une échéance déjà « trouvée » ici
 * peut très bien être pointée et antérieure au dernier relevé, donc déjà
 * comptée dans le solde RÉEL plutôt que dans les opérations non pointées —
 * elle n'apparaît alors nulle part ailleurs dans le détail affiché, ce qui
 * peut donner l'impression trompeuse qu'elle a été oubliée.
 */
export function echeancesDejaPassees(
  config: Configuration,
  transactions: Transaction[],
  aujourdhui: DateISO,
): EcheancePassee[] {
  const { debut } = bornesCycle(cycleDe(aujourdhui, config.reglageCycle), config.reglageCycle);
  return echeancesEntre(config, { debut, fin: aujourdhui })
    .map((e) => ({
      nom: e.nom,
      type: e.type,
      montant: e.montant,
      date: e.date,
      transaction: transactionCorrespondante(transactions, e),
    }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
