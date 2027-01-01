import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fluxBudgetPointes } from '../src/flux-budget-pointes.ts';
import type { Configuration, Transaction } from '../src/types.ts';

const config = {
  comptes:[{id:'bank',type:'courant'},{id:'save',type:'epargne'},{id:'other',type:'courant'}],
  categories:[{id:'housing',nature:'fixe'},{id:'food',nature:'variable'},
    {id:'saving',nature:'epargne'},{id:'reserve',nature:'provision'}],
} as Configuration;
const op=(id:string,type:Transaction['type'],montant:number,extra:Partial<Transaction>={}):Transaction=>
  ({id,date:'2027-01-03',compteId:'bank',type,categorieId:null,montant,pointage:'pointed',statut:'validated',source:'pdf_import',...extra});
const mois='2027-01', date='2027-01-19';

test('La capacité planifiée ne figure pas dans les flux pointés',()=>{
  const r=fluxBudgetPointes(config,[op('direct','epargne',130000,{pointage:'unpointed'}),op('future','revenu',270000,{date:'2027-01-29'}),
    op('precedent','epargne',8000,{date:'2026-12-28'})],mois,date);
  assert.equal(r.nombre,0);assert.equal(r.epargneNette,0);assert.equal(r.revenus,0);assert.equal(r.totalSorties,0);
});
test('Les versements et retraits donnent une épargne nette signée sans compter les transferts neutres',()=>{
  const r=fluxBudgetPointes(config,[
    op('transfer','transfert',3000,{compteDestinationId:'save'}),op('category','transfert',2000,{categorieId:'saving'}),
    op('retour','transfert',9000,{compteId:'save',compteDestinationId:'bank'}),
    op('prise','reprise_epargne',1000),op('internal','transfert',100000,{compteDestinationId:'other',categorieId:'saving'}),
  ],mois,date);
  assert.equal(r.versements,5000);assert.equal(r.reprises,10000);assert.equal(r.epargneNette,-5000);assert.equal(r.totalSorties,5000);
});
test('Les sorties confirmées restent brutes : remboursements et prêts ne gonflent pas les revenus',()=>{
  const r=fluxBudgetPointes(config,[op('pay','revenu',250000),op('rent','depense',110000,{categorieId:'housing'}),
    op('food','depense',7500,{categorieId:'food'}),op('card','facture',2500,{statut:'pending'}),
    op('reserve','transfert',3500,{categorieId:'reserve'}),op('loan','capital_emprunte',40000),
    op('refund','remboursement',1000,{categorieId:'food'})],mois,date);
  assert.deepEqual([r.revenus,r.charges,r.depenses,r.provisions,r.totalSorties],[250000,110000,10000,3500,123500]);
  assert.deepEqual([...r.vieCourante],[['food',7500],['non_categorise',2500]]);
});
