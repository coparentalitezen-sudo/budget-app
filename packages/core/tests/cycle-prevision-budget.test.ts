import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposerBudgetCycle } from '../src/cycle-prevision-budget.ts';
import type { Configuration, Transaction } from '../src/types.ts';

const budget:Configuration={
  comptes:[{id:'bank',nom:'Compte fictif',type:'courant',solde:12000,soldeDate:'2027-01-15'}],
  categories:[{id:'pay',nom:'Salaire',nature:'revenu'},{id:'tax',nom:'Impôt',nature:'fixe'},
    {id:'rent',nom:'Loyer',nature:'fixe'},{id:'food',nom:'Courses',nature:'variable'},
    {id:'fuel',nom:'Essence / voiture',nature:'variable'},{id:'leisure',nom:'Sorties',nature:'variable'}],
  revenus:[
    {id:'s1',nom:'Salaire',jour:29,montant:180000,fin:'2027-01'},
    {id:'s2',nom:'Salaire',jour:25,montant:220000,debut:'2027-02'},
    {id:'a',nom:'Allocation',jour:4,montant:20000,debut:'2027-02'},
  ],
  charges:[
    {id:'tax',nom:'Impôt',jour:28,montant:20000,categorieId:'tax',fin:'2027-01'},
    {id:'rent',nom:'Loyer',jour:28,montant:140000,categorieId:'rent',debut:'2027-02'}
  ],
  budgetVariable:[{categorieId:'food',montantPrevu:45000},{categorieId:'fuel',montantPrevu:4000},
    {categorieId:'leisure',montantPrevu:1000}],
  credits:[],provisions:[],echeancesExceptionnelles:[],objectifsEpargne:[],
  reglageTresorerie:{seuilSecurite:15000},reglageFondUrgence:{mode:'revenus',nombreDeMois:3},
  reglageEpargne:{objectif:20000,plafondsManuels:[]},parametresAConfirmer:[],
};
const fuel:Transaction={id:'fuel-transaction',type:'depense',categorieId:'fuel',compteId:'bank',
  date:'2027-01-12',montant:6000,source:'pdf_import',pointage:'pointed',statut:'validated'};
test('le bouton reçoit le résultat du cycle financé par le salaire précédent, pas le salaire du mois cible',()=>{
  const r=proposerBudgetCycle(budget,[fuel],'2027-02','2027-01-19')!;
  assert.equal(r.entrees,200000);assert.equal(r.charges,160000);assert.equal(r.resteAVivre,40000);
  assert.deepEqual(r.lignes.map(l=>[l.id,l.plafond]),[['food',34000],['fuel',6000],['leisure',0]]);
  assert.ok(r.chargesProtegees.has('rent'));assert.equal(r.epargneBudgetaire,0);
});
test('les revenus échus non confirmés ne financent pas une proposition',()=>{
  const r=proposerBudgetCycle(budget,[fuel],'2027-02','2027-02-05')!;
  assert.equal(r.entrees,0); assert.equal(r.lignes.every(l=>l.plafond===0),true);
});
test('le relevé inconnu ne déclenche pas d’écriture automatique',()=>{
  assert.equal(proposerBudgetCycle({...budget,comptes:[{...budget.comptes[0]!,soldeDate:null}]},[],'2027-02','2027-01-19'),null);
});
