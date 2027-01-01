import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eur } from '../src/money.ts';
import { ajouterJours, CYCLE_PAIE_DEFAUT } from '../src/cycle.ts';
import { proposerBudgetCycle } from '../src/cycle-prevision-budget.ts';
import { margeMensuelle, proposerEnveloppes } from '../src/enveloppes-mensuelles.ts';
import { fluxBudgetPointes } from '../src/flux-budget-pointes.ts';
import { projeterSoldeTheorique } from '../src/projection.ts';
import { suivreEnveloppes } from '../src/suivi-enveloppes.ts';
import { calculerTresorerieQuotidienne, cyclesAReserver, prochainesPaies } from '../src/tresorerie-quotidienne.ts';
import type { Configuration, Transaction } from '../src/types.ts';

/* Les modules de décembre 2026, sur des cycles de paie. Janvier : 29 déc. → 27 janv. ; février : 28 janv. → 24 févr. */
const config = (partiel: Partial<Configuration> = {}): Configuration => ({
  comptes: [{ id: 'b', nom: 'Courant', type: 'courant', solde: eur(3000), soldeDate: '2027-01-28' }],
  categories: [
    { id: 'pret', nom: 'Prêt', nature: 'fixe' },
    { id: 'courses', nom: 'Courses', nature: 'variable', criticite: 'essentielle' },
    { id: 'essence', nom: 'Essence', nature: 'variable', criticite: 'essentielle' },
    { id: 'paie', nom: 'Salaire', nature: 'revenu' },
  ],
  revenus: [
    { id: 's1', nom: 'Salaire', montant: eur(2700), jour: 27, debut: '2027-01', fin: '2027-01' },
    { id: 's2', nom: 'Salaire', montant: eur(2800), jour: 28, debut: '2027-02' },
    { id: 'caf', nom: 'CAF', montant: eur(170), jour: 4 },
  ],
  charges: [{ id: 'immo', nom: 'Prêt immobilier', montant: eur(1100), jour: 29, categorieId: 'pret' }],
  provisions: [], echeancesExceptionnelles: [], objectifsEpargne: [], credits: [], parametresAConfirmer: [],
  budgetVariable: [{ categorieId: 'courses', montantPrevu: eur(600) }, { categorieId: 'essence', montantPrevu: eur(100) }],
  reglageEpargne: { objectif: 0, plafondsManuels: [] },
  reglageFondUrgence: { mode: 'manuel', montant: 0 },
  reglageTresorerie: { seuilSecurite: 0 },
  reglageCycle: CYCLE_PAIE_DEFAUT,
  ...partiel,
});
let n = 0;
const t = (date: string, montant: number, x: Partial<Transaction> = {}): Transaction => ({
  id: `d${++n}`, date, montant: eur(montant), type: 'depense', categorieId: 'courses', compteId: 'b',
  source: 'pdf_import', statut: 'validated', pointage: 'pointed', ...x,
});
const salaire = t('2027-01-28', 2710, { type: 'revenu', categorieId: 'paie' });

describe('Trésorerie jour par jour', () => {
  test('les prochaines paies suivent la règle, pas le jour fixe enregistré', () => {
    assert.deepEqual(prochainesPaies(config(), '2027-01-10'), ['2027-01-28', '2027-02-25']);
    assert.deepEqual(prochainesPaies(config(), '2027-01-28'), ['2027-02-25', '2027-03-26'], 'le jour de la paie, la suivante');
  });

  test('jusqu’à la paie, seules les enveloppes du cycle en cours sont réservées', () => {
    assert.deepEqual(cyclesAReserver('2027-02-01', '2027-02-25', CYCLE_PAIE_DEFAUT), ['2027-02']);
    assert.deepEqual(cyclesAReserver('2027-02-01', '2027-03-26', CYCLE_PAIE_DEFAUT), ['2027-02', '2027-03']);
  });

  test('prêt du 29 déduit, paie de fin non comptée, enveloppes diminuées des dépenses du cycle', () => {
    const c = config();
    const r = calculerTresorerieQuotidienne(
      c, [salaire, t('2027-02-02', 50, { pointage: 'unpointed', source: 'manual' })], c.comptes[0],
      '2027-02-02', '2027-02-25', { '2027-02': c.budgetVariable },
    )!;
    assert.deepEqual(r.enveloppesManquantes, []);
    // 3 000 − 1 100 (prêt, échéance passée à vérifier) − 50 + 170 (CAF du 4)
    assert.equal(r.soldeFin, eur(2020));
    assert.equal(r.enveloppesReservees, eur(650));
    assert.equal(r.marge, eur(1370));
  });
});

describe('Recalcul des enveloppes', () => {
  test('la paie qui ouvre le cycle le finance, celle qui le clôt n’est pas comptée', () => {
    const r = proposerBudgetCycle(config(), [salaire], '2027-02', '2027-02-02')!;
    assert.equal(r.entrees, eur(2710 + 170));
    assert.equal(r.charges, eur(1100));
  });

  test('un prélèvement absent du cycle n’est pas réservé, deux échéances le sont', () => {
    const c = config({
      comptes: [{ id: 'b', nom: 'Courant', type: 'courant', solde: 0, soldeDate: '2026-11-27' }],
      revenus: [{ id: 's', nom: 'Salaire', montant: eur(2700), jour: 29 }],
      charges: [{ id: 'i', nom: 'Impôt', montant: eur(390), jour: 28, categorieId: 'pret' }],
    });
    assert.equal(proposerBudgetCycle(c, [], '2026-12', '2026-11-27')!.charges, eur(780));
    assert.equal(proposerBudgetCycle(c, [], '2027-01', '2026-11-27')!.charges, 0);
  });

  test('« déjà dépensé » part de la paie', () => {
    const tx = [t('2027-01-27', 10), t('2027-01-28', 20), t('2027-02-01', 40)];
    const l = proposerEnveloppes(config(), tx, '2027-02', '2027-02-02').lignes.find((x) => x.categorieId === 'courses')!;
    assert.equal(l.dejaDepense, eur(60));
    assert.equal(suivreEnveloppes(config(), tx, '2027-02', '2027-02-02').utilise, eur(60));
  });

  test('marge d’un cycle futur : une paie, les échéances du cycle, les enveloppes', () => {
    assert.equal(margeMensuelle(config(), [], '2027-03', '2027-02-02'), eur(2800 + 170 - 1100 - 700));
  });
});

describe('Suivi réel et prévision du cycle', () => {
  test('le salaire du 28 janvier est encaissé dans février, pas dans janvier', () => {
    assert.equal(fluxBudgetPointes(config(), [salaire], '2027-02', '2027-02-02').revenus, eur(2710));
    assert.equal(fluxBudgetPointes(config(), [salaire], '2027-01', '2027-02-02').nombre, 0);
  });

  test('prévision à la veille de la paie suivante, enveloppes restantes déduites', () => {
    const c = config();
    const s = projeterSoldeTheorique(c, [salaire], c.comptes[0], '2027-01-28');
    assert.equal(s.revenusEncaisses, eur(2710));
    assert.equal(s.revenusAVenir, eur(170));
    assert.equal(s.chargesAVenir, eur(1100));
    assert.equal(s.soldeFinMoisPrevu, eur(3000 + 170 - 1100 - 700));
  });

  test('une opération du cycle suivant n’entre jamais dans la prévision', () => {
    const c = config();
    for (let d = '2027-01-28'; d <= '2027-02-24'; d = ajouterJours(d, 1)) {
      const sans = projeterSoldeTheorique(c, [], c.comptes[0], d).soldeFinMoisPrevu;
      const avec = projeterSoldeTheorique(c, [t('2027-02-25', 99, { pointage: 'unpointed' })], c.comptes[0], d).soldeFinMoisPrevu;
      assert.equal(avec, sans, d);
    }
  });
});
