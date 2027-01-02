import { situationEpargne } from './budget.ts';
import { bornesCycle, cycleDe } from './cycle.ts';
import type { Cents } from './money.ts';
import { ajouterMois, type DateISO, type Periode } from './periode.ts';
import type { Configuration, ObjectifEpargne } from './types.ts';

/** Plan d'un projet d'épargne si la somme prévue est versée à chaque cycle. */
export interface PlanProjet {
  /** `null` = somme visée ou solde actuel inconnu : rien n'est supposé. */
  restant: Cents | null;
  atteint: boolean;
  /** Nombre de versements nécessaires. `null` si inconnu ou jamais atteint. */
  versements: number | null;
  /** Jour du dernier versement, supposé fait le jour de la paie qui ouvre le cycle. */
  dateAtteinte: DateISO | null;
  /** Versement possible dans le cycle en cours, plafonds manuels compris. */
  versementCeCycle: Cents;
}

const HORIZON = 600; // 50 ans : au-delà, l'objectif n'est pas atteignable à ce rythme.

/**
 * Simule les versements cycle par cycle, sans intérêts. Les plafonds
 * manuels (« rien en janvier ») retardent l'échéance au lieu d'être ignorés ;
 * ils sont partagés entre les projets au prorata de leur versement prévu.
 */
export function planifierProjet(config: Configuration, o: ObjectifEpargne, p: Periode): PlanProjet {
  const total = config.objectifsEpargne.reduce(
    (s, x) => s + (x.id === o.id ? 0 : x.versementMensuelCible), o.versementMensuelCible,
  );
  const versementDe = (m: Periode): Cents => {
    const plafond = config.reglageEpargne.plafondsManuels.find((x) => m >= x.debut && m <= x.fin)?.montant;
    return plafond === undefined || plafond >= total
      ? o.versementMensuelCible
      : Math.floor((o.versementMensuelCible * plafond) / total);
  };

  const plan: PlanProjet = {
    restant: null, atteint: false, versements: null, dateAtteinte: null, versementCeCycle: versementDe(p),
  };
  if (o.objectifTotal === null || o.objectifTotal <= 0 || o.montantActuel === null) return plan;

  let restant = Math.max(0, o.objectifTotal - o.montantActuel);
  plan.restant = restant;
  if (restant === 0) return { ...plan, atteint: true, versements: 0 };
  if (o.versementMensuelCible <= 0) return plan;

  let versements = 0;
  for (let i = 0; i < HORIZON; i++) {
    const cycle = ajouterMois(p, i);
    const v = versementDe(cycle);
    if (v <= 0) continue;
    versements++;
    restant -= v;
    if (restant <= 0) return { ...plan, versements, dateAtteinte: bornesCycle(cycle, config.reglageCycle).debut };
  }
  return plan;
}

/**
 * Plus petite somme, à l'euro près, à verser à chaque cycle pour être prêt
 * à une date donnée. Le cycle qui contient la date compte. Les plafonds
 * manuels sont respectés : un mois sans versement se rattrape sur les autres.
 * `null` si la date est passée ou impossible à tenir.
 */
export function versementPourDate(
  config: Configuration, o: ObjectifEpargne, aujourdhui: DateISO, date: DateISO,
): Cents | null {
  if (date < aujourdhui || o.objectifTotal === null || o.montantActuel === null) return null;
  const p = cycleDe(aujourdhui, config.reglageCycle);
  const restant = Math.max(0, o.objectifTotal - o.montantActuel);
  if (restant === 0) return 0;
  const suffit = (euros: number) => {
    const d = planifierProjet(config, { ...o, versementMensuelCible: euros * 100 }, p).dateAtteinte;
    return d !== null && d <= date;
  };
  let haut = Math.ceil(restant / 100);
  if (!suffit(haut)) return null;
  for (let bas = 0; haut - bas > 1; ) {
    const milieu = Math.floor((bas + haut) / 2);
    if (suffit(milieu)) haut = milieu; else bas = milieu;
  }
  return haut * 100;
}

/** Le total prévu pour les projets tient-il dans ce que le budget dégage ? */
export function faisabiliteProjets(config: Configuration, p: Periode): { total: Cents; capacite: Cents; manque: Cents } {
  const total = config.objectifsEpargne.reduce((s, o) => s + o.versementMensuelCible, 0);
  const capacite = situationEpargne(config, p).capaciteEpargneBudgetaire;
  return { total, capacite, manque: Math.max(0, total - Math.max(0, capacite)) };
}
