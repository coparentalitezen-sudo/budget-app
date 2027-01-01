import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { Compte, Configuration, Transaction } from '../../../packages/core/src/types.ts';
import { synthetiserMois, calculerRealise } from '../../../packages/core/src/budget.ts';
import { categoriesDuMois } from '../../../packages/core/src/comparaison.ts';
import {
  contributionCompte, calculerSoldeTheorique, apparierOperationImportee, fusionnerRapprochement,
} from '../../../packages/core/src/rapprochement.ts';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@budget/core/')) {
      specifier = new URL('../../../packages/core/' + specifier.slice('@budget/core/'.length), import.meta.url).href;
    }
    return next(specifier, context);
  },
});
const { analyserLignes, detecterFormat, versTransactions } = await import('../src/import/parseur.ts');
const p = '2025-03';
const compte: Compte = { id: 'compte-fictif', nom: 'Compte fictif', type: 'courant', solde: 8500, soldeDate: '2025-03-01' };
const config: Configuration = {
  comptes: [compte],
  categories: [
    { id: 'cat-remboursement', nature: 'revenu', nom: 'Remboursements' },
    { id: 'cat-variable', nature: 'variable', nom: 'Dépenses fictives' },
  ],
  revenus: [{ id: 'source', montant: 15000, nom: 'Revenu fictif', jour: null }],
  charges: [], provisions: [], objectifsEpargne: [], reglageEpargne: { objectif: 0, plafondsManuels: [] },
  budgetVariable: [{ categorieId: 'cat-variable', montantPrevu: 10000 }],
  credits: [], echeancesExceptionnelles: [], parametresAConfirmer: [],
  reglageFondUrgence: { mode: 'revenus', nombreDeMois: 3 },
  reglageTresorerie: { seuilSecurite: 0 },
};
const credit: Transaction = {
  id: 'credit-fictif', compteId: compte.id, montant: 2300, date: '2025-03-06',
  commercant: 'Maison Fictive', type: 'revenu', categorieId: 'cat-remboursement',
  source: 'csv_import', statut: 'pending', pointage: 'unpointed',
};
const remboursement: Transaction = { ...credit, type: 'remboursement' };
const revenu: Transaction = { ...credit, id: 'autre-credit', montant: 15000, categorieId: null, statut: 'validated' };
const csv = 'Date;Libellé;Débit;Crédit\n06/03/2025;MAISON FICTIVE;;23,00\n06/03/2025;MAISON FICTIVE;23,00;';

function ecranOperations(enregistrerTransaction: (t: Transaction) => unknown) {
  const fichier = readFileSync(new URL('../src/screens/Transactions.tsx', import.meta.url), 'utf8');
  const debut = fichier.indexOf('  const classerCredit = ');
  const fin = fichier.indexOf('  const nomCategorie =', debut);
  assert.ok(debut >= 0 && fin > debut);
  assert.match(fichier, /onClick=\{\(\) => void classerCredit\(t, t\.type === 'revenu' \? 'remboursement' : 'revenu'\)\}/);
  const classerCredit = runInNewContext(
    stripTypeScriptTypes(fichier.slice(debut, fin) + '\nclasserCredit;'),
    { enregistrerTransaction, setChangementTypeId() {}, setErreurType() {} },
  ) as (t: Transaction, type: 'revenu' | 'remboursement') => Promise<void>;
  return { classerCredit };
}

test('Import CSV fictif → clic Opérations → synthèse du Dashboard, sans deuxième écriture', async () => {
  const operations = versTransactions(analyserLignes(csv, detecterFormat(csv.split('\n'))), compte.id, 'csv_import');
  const [entree, sortie] = operations;
  assert.equal(operations.length, 2);
  assert.equal(entree.type, 'revenu');
  assert.equal(sortie.type, 'depense');
  assert.equal(entree.montant, 2300);
  assert.equal(sortie.montant, 2300);
  const ecritures = new Map(operations.map((t) => [t.id, t]));
  const { classerCredit } = ecranOperations(async (t) => ecritures.set(t.id, t));
  await classerCredit(entree, 'remboursement');
  await classerCredit(sortie, 'remboursement'); // Un débit ne change jamais de sens avec ce bouton.
  assert.equal(ecritures.size, 2);
  assert.deepEqual({ ...ecritures.get(entree.id) }, { ...entree, type: 'remboursement' });
  assert.equal(ecritures.get(sortie.id)?.type, 'depense');
  const mois = synthetiserMois(config, [revenu, ...ecritures.values()], p);
  assert.equal(mois.revenus.total, 15000);
  assert.equal(mois.revenusRealises, 15000);
  assert.equal(mois.remboursements, 2300);
  assert.equal(mois.depensesVariables, 2300);
  assert.match(readFileSync(new URL('../src/screens/Dashboard.tsx', import.meta.url), 'utf8'), /Remboursements séparés : \{montant\(mois\.remboursements\)\}/);
  const reclassee = ecritures.get(entree.id);
  if (!reclassee) throw new Error('Opération reclassée absente');
  await classerCredit(reclassee, 'revenu');
  assert.deepEqual({ ...ecritures.get(entree.id) }, entree);
});

test('Catégorie générique : ni revenu ordinaire, ni dépense négative, ni reste à dépenser gonflé', () => {
  const mois = synthetiserMois(config, [revenu, remboursement], p);
  assert.equal(mois.revenusPrevus, 15000);
  assert.equal(mois.revenusRealises, 15000);
  assert.equal(mois.revenus.total, 15000);
  assert.equal(mois.resteADepenser, 10000);
  assert.equal(mois.remboursements, 2300);
  const comparaison = categoriesDuMois(config, [revenu, remboursement], p);
  assert.equal(comparaison.revenus.reduce((n, l) => n + l.montant, 0), 15000);
  assert.deepEqual(comparaison.depenses, []);
});

test('Remboursement lié à une dépense connue : dépense nette, crédit séparé, jamais revenu', () => {
  const rembourse: Transaction = { ...remboursement, categorieId: 'cat-variable' };
  const depense: Transaction = { ...rembourse, id: 'depense', type: 'depense', montant: 5000 };
  const mois = synthetiserMois(config, [depense, rembourse], p);
  assert.equal(mois.revenusRealises, 0);
  assert.equal(mois.remboursements, 2300);
  assert.equal(mois.depensesVariables, 2700);
  assert.equal(mois.categories[0].depense, 2700);
  assert.equal(mois.resteADepenser, 7300);
});

test('Un crédit reclassé conserve le solde exactement, sans compter deux fois une ligne pointée', () => {
  assert.equal(contributionCompte(remboursement, compte.id), 2300);
  assert.equal(contributionCompte(remboursement, 'autre-compte'), 0);
  assert.equal(calculerSoldeTheorique([credit], compte).soldeTheorique, 10800);
  assert.equal(calculerSoldeTheorique([remboursement], compte).soldeTheorique, 10800);
  assert.equal(calculerSoldeTheorique([{ ...remboursement, pointage: 'pointed' }], compte).soldeTheorique, 8500);
  assert.equal(calculerRealise(config, [remboursement], p, { inclurePending: false }).remboursements, 0);
});

test('Un crédit importé peut pointer le remboursement existant au lieu de créer une ligne', () => {
  const [releve, debit] = versTransactions(analyserLignes(csv, detecterFormat(csv.split('\n'))), compte.id, 'csv_import');
  const versOp = (t: Transaction) => ({ ...t, libelle: t.commercant ?? '' });
  const a = apparierOperationImportee(versOp(releve), [remboursement]);
  assert.equal(a.decision, 'rapprocher');
  if (!a.meilleur) throw new Error('Rapprochement attendu');
  const sortie = fusionnerRapprochement(a.meilleur.transaction, versOp(releve), '2025-03-06T09:00:00Z');
  assert.equal(sortie.id, remboursement.id);
  assert.equal(sortie.type, 'remboursement');
  assert.equal(sortie.montant, releve.montant);
  assert.equal(sortie.pointage, 'pointed');
  assert.equal(apparierOperationImportee(versOp(debit), [remboursement]).decision, 'nouvelle');
  assert.equal(apparierOperationImportee(versOp(releve), [remboursement, { ...credit, id: 'second' }]).decision, 'ambigu');
});

test('Une charge fixe remboursée est comparée en net réalisé sans modifier les charges prévues', () => {
  const cat = { id: 'cat-fixe', nature: 'fixe' as const, nom: 'Charge fictive' };
  const avecCharge: Configuration = {
    ...config,
    categories: [...config.categories, cat],
    charges: [{ id: 'charge-fictive', categorieId: cat.id, montant: 6000, nom: cat.nom, jour: null }],
  };
  const sortie: Transaction = { ...credit, id: 'charge', categorieId: cat.id, type: 'facture', montant: 6000 };
  const entree: Transaction = { ...remboursement, categorieId: cat.id };
  const mois = synthetiserMois(avecCharge, [sortie, entree], p);
  assert.equal(mois.chargesFixes, 6000);
  assert.equal(mois.remboursements, 2300);
  assert.equal(mois.revenusRealises, 0);
  assert.equal(categoriesDuMois(avecCharge, [sortie, entree], p).depenses[0].montant, 3700);
});
