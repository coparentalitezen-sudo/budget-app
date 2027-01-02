import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CYCLE_PAIE_DEFAUT } from '../src/cycle.ts';
import { eur } from '../src/money.ts';
import { faisabiliteProjets, planifierProjet, versementPourDate } from '../src/projets.ts';
import type { Configuration, ObjectifEpargne } from '../src/types.ts';

const voiture: ObjectifEpargne = {
  id: 'v', nom: 'Voiture', type: 'autre', objectifTotal: eur(1000), montantActuel: eur(0),
  versementMensuelCible: eur(150), priorite: 1,
};
const config = (p: Partial<Configuration> = {}) => ({
  comptes: [], categories: [], charges: [], provisions: [], budgetVariable: [], credits: [],
  revenus: [{ id: 's', nom: 'Salaire', montant: eur(200), jour: 28 }],
  objectifsEpargne: [voiture], reglageEpargne: { objectif: eur(150), plafondsManuels: [] },
  reglageCycle: CYCLE_PAIE_DEFAUT, ...p,
}) as unknown as Configuration;

describe('Projets d’épargne', () => {
  test('1 000 € à 150 € par mois : 7 versements, le dernier à la paie de juin', () => {
    const r = planifierProjet(config(), voiture, '2027-01');
    assert.deepEqual([r.restant, r.versements, r.dateAtteinte], [eur(1000), 7, '2027-06-28']);
  });
  test('la somme déjà épargnée avance la date', () => {
    assert.equal(planifierProjet(config(), { ...voiture, montantActuel: eur(850) }, '2027-01').versements, 1);
  });
  test('objectif atteint ou dépassé', () => {
    const r = planifierProjet(config(), { ...voiture, montantActuel: eur(1200) }, '2027-01');
    assert.deepEqual([r.atteint, r.restant, r.versements], [true, 0, 0]);
  });
  test('solde ou cible inconnus : rien n’est inventé', () => {
    for (const x of [{ montantActuel: null }, { objectifTotal: null }]) {
      const r = planifierProjet(config(), { ...voiture, ...x }, '2027-01');
      assert.deepEqual([r.restant, r.versements, r.dateAtteinte], [null, null, null]);
    }
  });
  test('sans versement, aucune date', () => {
    assert.equal(planifierProjet(config(), { ...voiture, versementMensuelCible: 0 }, '2027-01').dateAtteinte, null);
  });
  test('un plafond à 0 en janvier décale d’un cycle', () => {
    const c = config({ reglageEpargne: { objectif: 0, plafondsManuels: [{ debut: '2027-01', fin: '2027-01', montant: 0 }] } });
    const r = planifierProjet(c, voiture, '2027-01');
    assert.deepEqual([r.versements, r.versementCeCycle], [7, 0]);
    assert.equal(r.dateAtteinte, planifierProjet(config(), voiture, '2027-02').dateAtteinte);
  });
  test('un plafond partiel est partagé entre les projets', () => {
    const c = config({
      objectifsEpargne: [voiture, { ...voiture, id: 'x', versementMensuelCible: eur(50) }],
      reglageEpargne: { objectif: 0, plafondsManuels: [{ debut: '2027-01', fin: '2027-01', montant: eur(100) }] },
    });
    assert.equal(planifierProjet(c, voiture, '2027-01').versementCeCycle, eur(75));
  });
  test('date souhaitée : la somme proposée suffit toujours', () => {
    for (const date of ['2027-01-10', '2027-06-30', '2027-07-15', '2028-12-31']) {
      const v = versementPourDate(config(), voiture, '2027-01-02', date)!;
      const avec = (c: number) => planifierProjet(config(), { ...voiture, versementMensuelCible: c }, '2027-01').dateAtteinte!;
      assert.ok(avec(v) <= date, date);
      assert.ok(v === 100 || avec(v - 100) > date, `${date} : un euro de moins ne suffirait pas`);
    }
    assert.equal(versementPourDate(config(), voiture, '2027-01-02', '2027-05-10'), eur(200)); // 5 cycles
    assert.equal(versementPourDate(config(), voiture, '2027-01-02', '2027-01-01'), null);
  });
  test('date souhaitée avec un plafond à 0 en janvier : rattrapé sur les cycles suivants', () => {
    const c = config({ reglageEpargne: { objectif: 0, plafondsManuels: [{ debut: '2027-01', fin: '2027-01', montant: 0 }] } });
    assert.equal(versementPourDate(c, voiture, '2027-01-02', '2027-05-10'), eur(250)); // 4 cycles
    assert.equal(versementPourDate(c, voiture, '2027-01-02', '2027-01-20'), null, 'impossible à tenir');
  });
  test('faisabilité : ce que le budget dégage face au total prévu', () => {
    assert.equal(faisabiliteProjets(config(), '2027-01').manque, 0);
    assert.equal(faisabiliteProjets(config({ objectifsEpargne: [{ ...voiture, versementMensuelCible: eur(250) }] }), '2027-01').manque, eur(50));
  });
});
