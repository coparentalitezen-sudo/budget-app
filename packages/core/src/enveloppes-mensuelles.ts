import { chargesFixesPrevues, dotationsProvisions, revenusPrevus, situationEpargne } from './budget.ts';
import { somme, type Cents } from './money.ts';
import { bornesCycle, cycleDe, dansBornes, ecartJours } from './cycle.ts';
import { actifSansDate, datesCharge, datesRevenu, nombreCharge } from './occurrences.ts';
import { ajouterMois, type DateISO, type Periode } from './periode.ts';
import { projeterSoldeTheorique } from './projection.ts';
import type { Configuration, LigneBudget, Transaction } from './types.ts';

export interface PropositionEnveloppe {
  categorieId: string;
  nom: string;
  niveau: 'essentielle' | 'semi_essentielle' | 'non_essentielle' | 'non_classee';
  actuel: Cents;
  dejaDepense: Cents;
  historique: Cents | null;
  moisObserves: number;
  propose: Cents;
}

function depense(t: Transaction): boolean {
  return t.type === 'depense' || t.type === 'facture';
}

function net(ops: Transaction[]): Cents {
  return Math.max(0, somme(ops.map((t) => depense(t) ? t.montant : t.type === 'remboursement' ? -t.montant : 0)));
}

function mediane(m: Cents[]): Cents {
  const values = [...m].sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid]! : Math.ceil((values[mid - 1]! + values[mid]!) / 2);
}

export function margeMensuelle(
  config: Configuration, transactions: Transaction[], periode: Periode, aujourdHui: DateISO,
): Cents | null {
  const compte = config.comptes.find((c) => c.type === 'courant');
  if (!compte) return null;
  const cycleCourant = cycleDe(aujourdHui, config.reglageCycle);
  if (periode === cycleCourant) {
    return projeterSoldeTheorique(config, transactions, compte, aujourdHui).soldeFinMoisPrevu;
  }
  if (periode < cycleCourant) return null;

  // Pour un cycle futur, c'est une marge sur les flux du cycle : aucun solde
  // de départ ni hausse de revenu n'est supposé.
  const bornes = bornesCycle(periode, config.reglageCycle);
  const duMois = transactions.filter((t) => t.compteId === compte.id && dansBornes(t.date, bornes));
  const reconnus = new Set<string>();
  const rattacher = (type: 'revenu' | 'depense', cout: Cents, date: DateISO, cat?: string) => {
    const c = duMois.filter((t) => !reconnus.has(t.id) &&
      (t.type === type || (type === 'depense' && t.type === 'facture')) &&
      Math.abs(ecartJours(t.date, date)) <= 3 && t.montant === cout &&
      (!cat || t.categorieId === cat));
    if (c.length === 1) reconnus.add(c[0]!.id);
  };
  config.revenus.forEach((r) => datesRevenu(r, config, bornes).forEach((d) => rattacher('revenu', r.montant, d)));
  config.charges.forEach((c) => datesCharge(c, bornes).forEach((d) => rattacher('depense', c.montant, d, c.categorieId)));
  const entrees = revenusPrevus(config, periode) +
    somme(duMois.filter((t) => t.type === 'revenu' && !reconnus.has(t.id)).map((t) => t.montant));
  if (entrees <= 0) return null;
  const autres = duMois.filter((t) => depense(t) && !reconnus.has(t.id));
  const enveloppes = config.budgetVariable;
  const fixes = chargesFixesPrevues(config, periode);
  const reserves = dotationsProvisions(config);
  const totalEnveloppes = somme(enveloppes.map((e) => {
    const chargeDejaIncluse = somme(config.charges.filter((a) => a.categorieId === e.categorieId)
      .map((a) => a.montant * nombreCharge(a, config, periode)));
    return Math.max(0, e.montantPrevu - chargeDejaIncluse,
      somme(autres.filter((t) => t.categorieId === e.categorieId).map((t) => t.montant)));
  }));
  const depensesHorsEnveloppe = somme(autres.filter((t) =>
    !enveloppes.some((e) => e.categorieId === t.categorieId)).map((t) => t.montant));
  const epargne = situationEpargne(config, periode).versementBudgetaire;
  return entrees - fixes - reserves - totalEnveloppes - depensesHorsEnveloppe - epargne;
}

export function avecEnveloppes(config: Configuration, modifications: LigneBudget[]): Configuration {
  const remplacements = new Map(modifications.map((e) => [e.categorieId, e]));
  return {...config, budgetVariable: [
    ...config.budgetVariable.filter((e) => !remplacements.has(e.categorieId)),
    ...remplacements.values(),
  ]};
}

export function proposerEnveloppes(
  config: Configuration, transactions: Transaction[], periode: Periode, aujourdHui: DateISO,
): { lignes: PropositionEnveloppe[]; marge: Cents | null; cible: Cents } {
  const cycle = (t: Transaction) => cycleDe(t.date, config.reglageCycle);
  const courant = cycleDe(aujourdHui, config.reglageCycle);
  const borne = courant < periode ? courant : periode;
  const debut = ajouterMois(borne, -6);
  const compteCourant = config.comptes.find((c) => c.type === 'courant');
  const ops = transactions.filter((t) => t.compteId === compteCourant?.id && t.statut === 'validated');
  const cible = Math.max(0, config.reglageTresorerie.seuilSecurite);
  // Une charge active reste protégée même si aucune échéance ne tombe dans ce cycle précis.
  const verrouillees = new Set(config.charges.filter((c) =>
    actifSansDate(c, periode) || nombreCharge(c, config, periode) > 0).map((c) => c.categorieId));

  const lignes: PropositionEnveloppe[] = config.categories.flatMap((c) => {
    if (c.nature !== 'variable' || verrouillees.has(c.id)) return [];
    const duPoste = ops.filter((t) => t.categorieId === c.id);
    const historiquePoste = duPoste.filter((t) =>
      t.pointage === 'pointed' && cycle(t) >= debut && cycle(t) < borne);
    const moisObserves = [...new Set(historiquePoste.filter(depense).map(cycle))]
      .sort().reverse().slice(0, 3);
    const estimation = moisObserves.length >= 2 ? mediane(moisObserves.map((m) =>
      net(historiquePoste.filter((t) => cycle(t) === m)))) : null;
    const ligneBudget = config.budgetVariable.find((e) => e.categorieId === c.id);
    if (!ligneBudget && estimation === null) return [];
    const actuel = ligneBudget?.montantPrevu ?? 0;
    const dejaDepense = net(duPoste.filter((t) => cycle(t) === periode &&
      (t.pointage === 'pointed' || !compteCourant?.soldeDate || t.date >= compteCourant.soldeDate)));
    const niveau = c.criticite ?? 'non_classee';
    const plafond = niveau === 'essentielle' || niveau === 'non_classee'
      ? Math.max(actuel, estimation ?? 0) : (estimation ?? actuel);
    return [{ categorieId: c.id, nom: c.nom, niveau, actuel, historique: estimation,
      dejaDepense, moisObserves: moisObserves.length, propose: Math.max(plafond, dejaDepense) }];
  });
  const marge = () => margeMensuelle(avecEnveloppes(config, lignes.map((l) =>
    ({categorieId:l.categorieId, montantPrevu:l.propose}))), transactions, periode, aujourdHui);
  let estimation = marge();
  if (estimation !== null && estimation < cible) {
    for (const niveau of ['non_essentielle', 'semi_essentielle']) {
      const ajustables = lignes.filter((l) => l.niveau === niveau && l.propose > l.dejaDepense)
        .sort((a,b) => (b.propose-b.dejaDepense)-(a.propose-a.dejaDepense));
      for (const l of ajustables) {
        if (estimation !== null && estimation >= cible) break;
        const haut = l.propose;
        l.propose = l.dejaDepense;
        const aMinimum = marge();
        if (aMinimum !== null && aMinimum >= cible) {
          let bas = l.dejaDepense, max = haut;
          while (bas < max) {
            const milieu = Math.ceil((bas + max) / 2);
            l.propose = milieu;
            if ((marge() ?? -Infinity) >= cible) bas = milieu;
            else max = milieu - 1;
          }
          l.propose = bas;
        }
        estimation = marge();
      }
    }
  }
  return { lignes, marge: estimation, cible };
}
