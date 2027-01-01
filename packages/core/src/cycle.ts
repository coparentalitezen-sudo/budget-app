import {
  ajouterMois,
  decomposer,
  finDeMois,
  joursDansMois,
  jourSemaine,
  periodeDe,
  type DateISO,
  type Periode,
} from './periode.ts';

/**
 * Cycle budgétaire : la fenêtre de dates RÉELLES que finance une paie.
 *
 * Un cycle garde un identifiant `YYYY-MM` — les enveloppes enregistrées par
 * mois restent donc valables sans migration — mais cet identifiant n'est
 * plus un préfixe de date. Il désigne le mois FINANCÉ : la paie de fin
 * décembre ouvre le cycle « janvier ». Seules les bornes ci-dessous disent
 * à quel cycle appartient une opération ; sa date n'est jamais modifiée.
 *
 * Aucune fonction ne doit déduire un cycle avec `date.slice(0, 7)`.
 */
export type ReglageCycle =
  | { mode: 'calendaire' }
  | {
      mode: 'paie';
      /** Nombre de jours (ouvrables ou ouvrés) avant le dernier du mois. */
      decalage: number;
      /**
       * `ouvrables` : lundi → samedi, hors fériés. `ouvres` : lundi → vendredi.
       * Dans les deux cas la paie tombe un jour bancaire : un samedi ou un
       * férié est ramené au jour ouvré précédent.
       */
      typeJours: 'ouvrables' | 'ouvres';
      /** Dates réelles imposées, par mois de paie (`"2027-01": "2027-01-27"`). */
      exceptions?: Record<Periode, DateISO>;
    };

export const CYCLE_CALENDAIRE: ReglageCycle = { mode: 'calendaire' };

/**
 * Réglage par défaut de l'application. « Ouvrables » et non « ouvrés » :
 * vérifié sur les huit salaires réels d'avril à décembre 2026 (voir
 * tests/cycle.test.ts) — la variante « ouvrés » n'en retrouve que quatre.
 */
export const CYCLE_PAIE_DEFAUT: ReglageCycle = { mode: 'paie', decalage: 2, typeJours: 'ouvrables' };

export interface BornesCycle {
  /** Premier jour inclus. */
  debut: DateISO;
  /** Dernier jour inclus. */
  fin: DateISO;
}

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

const JOUR_MS = 86_400_000;
const temps = (d: DateISO) => Date.parse(`${d}T00:00:00Z`);

export function ajouterJours(date: DateISO, n: number): DateISO {
  return new Date(temps(date) + n * JOUR_MS).toISOString().slice(0, 10);
}

/** Nombre de jours de a vers b (b − a). */
export function ecartJours(a: DateISO, b: DateISO): number {
  return Math.round((temps(b) - temps(a)) / JOUR_MS);
}

/** Dimanche de Pâques (calendrier grégorien, algorithme de Meeus). */
function paques(annee: number): DateISO {
  const a = annee % 19;
  const b = Math.floor(annee / 100);
  const c = annee % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const g = Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const l = (32 + 2 * e + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${annee}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

const cacheFeries = new Map<number, Set<DateISO>>();

/** Jours fériés légaux, France métropolitaine. */
export function joursFeries(annee: number): Set<DateISO> {
  let feries = cacheFeries.get(annee);
  if (!feries) {
    const p = paques(annee);
    feries = new Set([
      ...['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25'].map((j) => `${annee}-${j}`),
      ajouterJours(p, 1), // lundi de Pâques
      ajouterJours(p, 39), // Ascension
      ajouterJours(p, 50), // lundi de Pentecôte
    ]);
    cacheFeries.set(annee, feries);
  }
  return feries;
}

const estTravaille = (date: DateISO, dernierJourSemaine: 5 | 6): boolean =>
  jourSemaine(date) <= dernierJourSemaine && !joursFeries(Number(date.slice(0, 4))).has(date);

/** Date de réception du salaire du mois calendaire `mois`. */
export function datePaie(mois: Periode, reglage: Extract<ReglageCycle, { mode: 'paie' }>): DateISO {
  // Une exception hors de son mois casserait la continuité des cycles : ignorée.
  const exception = reglage.exceptions?.[mois];
  if (exception && periodeDe(exception) === mois) return exception;

  const limite = reglage.typeJours === 'ouvrables' ? 6 : 5;
  let date = finDeMois(mois);
  while (!estTravaille(date, limite)) date = ajouterJours(date, -1);
  for (let reste = reglage.decalage; reste > 0; ) {
    date = ajouterJours(date, -1);
    if (estTravaille(date, limite)) reste--;
  }
  while (!estTravaille(date, 5)) date = ajouterJours(date, -1);
  return date;
}

/* ------------------------------------------------------------------ */
/* Cycles                                                              */
/* ------------------------------------------------------------------ */

/** Bornes incluses d'un cycle. Deux cycles consécutifs se touchent toujours, sans trou ni recouvrement. */
export function bornesCycle(p: Periode, reglage: ReglageCycle = CYCLE_CALENDAIRE): BornesCycle {
  if (reglage.mode === 'calendaire') return { debut: `${p}-01`, fin: finDeMois(p) };
  return {
    debut: datePaie(ajouterMois(p, -1), reglage),
    fin: ajouterJours(datePaie(p, reglage), -1),
  };
}

/** Cycle auquel appartient une date réelle. */
export function cycleDe(date: DateISO, reglage: ReglageCycle = CYCLE_CALENDAIRE): Periode {
  const mois = periodeDe(date);
  if (reglage.mode === 'calendaire') return mois;
  return date >= datePaie(mois, reglage) ? ajouterMois(mois, 1) : mois;
}

export const dansBornes = (date: DateISO, b: BornesCycle): boolean => date >= b.debut && date <= b.fin;

export function joursDansCycle(b: BornesCycle): number {
  return ecartJours(b.debut, b.fin) + 1;
}

/** Jours restants dans le cycle, aujourd'hui inclus (la journée peut encore générer des dépenses). */
export function joursRestantsCycle(aujourdhui: DateISO, reglage: ReglageCycle = CYCLE_CALENDAIRE): number {
  return ecartJours(aujourdhui, bornesCycle(cycleDe(aujourdhui, reglage), reglage).fin) + 1;
}

/** Jours restants jusqu'à dimanche, tronqués à la fin du cycle. */
export function joursRestantsSemaineCycle(aujourdhui: DateISO, reglage: ReglageCycle = CYCLE_CALENDAIRE): number {
  return Math.min(7 - jourSemaine(aujourdhui) + 1, joursRestantsCycle(aujourdhui, reglage));
}

/**
 * Dates réelles auxquelles tombe un « jour du mois » entre deux bornes.
 *
 * Un cycle de paie chevauche deux mois et sa longueur varie : un prélèvement
 * le 28 peut y tomber une fois, deux fois, ou pas du tout. C'est la
 * conséquence voulue du rattachement à la date réelle.
 * Un jour 31 est ramené au dernier jour des mois plus courts.
 */
export function datesDuJour(jour: number, b: BornesCycle): DateISO[] {
  const dates: DateISO[] = [];
  for (let m = periodeDe(b.debut); m <= periodeDe(b.fin); m = ajouterMois(m, 1)) {
    const date = `${m}-${String(Math.min(jour, joursDansMois(m))).padStart(2, '0')}`;
    if (dansBornes(date, b)) dates.push(date);
  }
  return dates;
}

/**
 * Lit un réglage venu de l'extérieur (base, cache). Toute valeur absente ou
 * incohérente retombe sur le défaut : un réglage abîmé ne doit jamais
 * empêcher l'application de calculer.
 */
export function lireReglageCycle(brut: unknown): ReglageCycle {
  const r = brut as Partial<Extract<ReglageCycle, { mode: 'paie' }>> | { mode: 'calendaire' } | null | undefined;
  if (!r || typeof r !== 'object') return CYCLE_PAIE_DEFAUT;
  if (r.mode === 'calendaire') return CYCLE_CALENDAIRE;
  if (r.mode !== 'paie') return CYCLE_PAIE_DEFAUT;
  const exceptions = Object.fromEntries(
    Object.entries(r.exceptions ?? {}).filter(
      ([mois, date]) =>
        typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        periodeDe(date) === mois && !Number.isNaN(temps(date)) && decomposer(mois).mois <= 12,
    ),
  );
  return {
    mode: 'paie',
    decalage: Number.isInteger(r.decalage) && r.decalage! >= 0 && r.decalage! <= 10 ? r.decalage! : 2,
    typeJours: r.typeJours === 'ouvres' ? 'ouvres' : 'ouvrables',
    ...(Object.keys(exceptions).length > 0 ? { exceptions } : {}),
  };
}
