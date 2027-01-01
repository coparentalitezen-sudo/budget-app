import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { corrigerOperation } from '../src/correction.ts';
import { CYCLE_PAIE_DEFAUT } from '../src/cycle.ts';
import { operationsRecurrentesAGenerer } from '../src/recurrence.ts';
import type { Configuration, Transaction } from '../src/types.ts';

const t: Transaction = {
  id: 'x', date: '2027-01-28', montant: 270000, type: 'revenu', categorieId: 'c', compteId: 'b',
  source: 'manual', statut: 'validated', pointage: 'unpointed', description: 'Salaire',
};
const ok = (montant: string, date = t.date) => {
  const r = corrigerOperation(t, { montant, date });
  assert.ok('transaction' in r, JSON.stringify(r));
  return r.transaction;
};

describe('Corriger une opération', () => {
  test('seuls le montant et la date changent, l’identifiant reste', () => {
    assert.deepEqual(ok('2736,75', '2027-01-27'), { ...t, montant: 273675, date: '2027-01-27' });
    assert.equal(t.montant, 270000, 'l’original n’est pas modifié');
  });
  test('formats de montant usuels, au centime exact', () => {
    assert.equal(ok('2 736,75 €').montant, 273675);
    assert.equal(ok('2\u202f736,7').montant, 273670);
    assert.equal(ok('1.15').montant, 115);
    assert.equal(ok('12').montant, 1200);
  });
  test('saisies refusées', () => {
    for (const m of ['', '0', '0,00', '-5', 'abc', '1,234', '1,2,3', '1e3']) {
      assert.ok('erreur' in corrigerOperation(t, { montant: m, date: t.date }), m);
    }
    for (const d of ['', '2027-02-30', '28/01/2027', '2027-13-01']) {
      assert.ok('erreur' in corrigerOperation(t, { montant: '10', date: d }), d);
    }
  });
  test('une opération pointée n’est pas modifiable', () => {
    assert.ok('erreur' in corrigerOperation({ ...t, pointage: 'pointed' }, { montant: '10', date: t.date }));
  });
  test('une opération automatique corrigée (montant et date) n’est pas régénérée', () => {
    const config = {
      comptes: [{ id: 'b', nom: 'C', type: 'courant', solde: 0 }], categories: [], revenus: [],
      charges: [{ id: 'box', nom: 'Box', montant: 3000, jour: 4, categorieId: 'c' }],
      reglageCycle: CYCLE_PAIE_DEFAUT,
    } as unknown as Configuration;
    const [g] = operationsRecurrentesAGenerer(config, [], '2027-01-10');
    const generee: Transaction = { ...g!, source: 'recurring', statut: 'pending', pointage: 'unpointed' };
    const r = corrigerOperation(generee, { montant: '34,90', date: '2027-01-20' });
    assert.ok('transaction' in r);
    assert.deepEqual(operationsRecurrentesAGenerer(config, [r.transaction], '2027-01-25'), []);
  });
});
