import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eur, somme } from '../src/money.ts';
import { ajouterMois } from '../src/periode.ts';
import {
  ajouterJours, bornesCycle, cycleDe, CYCLE_CALENDAIRE, CYCLE_PAIE_DEFAUT, datePaie, joursDansCycle,
  joursFeries, joursRestantsCycle, lireReglageCycle, type ReglageCycle,
} from '../src/cycle.ts';
import {
  calculerRealise, chargesFixesMensuelles, chargesFixesPrevues, depensesVariablesParJour,
  revenusPrevus, synthetiserMois, synthetiserSemaine,
} from '../src/budget.ts';
import { categoriesDuMois } from '../src/comparaison.ts';
import { projeterSolde, projeterSoldeTheorique, recurrentsAVenir } from '../src/projection.ts';
import { calculerSoldeTheorique } from '../src/rapprochement.ts';
import { situationVirement } from '../src/tresorerie.ts';
import { echeancesDejaPassees, operationsRecurrentesAGenerer } from '../src/recurrence.ts';
import type { Configuration, Transaction } from '../src/types.ts';

const PAIE = CYCLE_PAIE_DEFAUT as Extract<ReglageCycle, { mode: 'paie' }>;
const OUVRES = { ...PAIE, typeJours: 'ouvres' as const };
const COMPTE = 'cpt';

const config = (partiel: Partial<Configuration> = {}): Configuration => ({
  comptes: [{ id: COMPTE, nom: 'Courant', type: 'courant', solde: eur(1000), soldeDate: '2027-01-20' }],
  categories: [
    { id: 'courses', nom: 'Courses', nature: 'variable' },
    { id: 'impot', nom: 'Impôt', nature: 'fixe' },
    { id: 'pret', nom: 'Prêt', nature: 'fixe' },
    { id: 'salaire', nom: 'Salaire', nature: 'revenu' },
  ],
  revenus: [
    { id: 'sal', nom: 'Salaire', montant: eur(2700), jour: 29 },
    { id: 'caf', nom: 'CAF', montant: eur(170), jour: 4 },
  ],
  charges: [
    { id: 'impot', nom: 'Impôt', montant: eur(390), jour: 28, categorieId: 'impot' },
    { id: 'pret', nom: 'Prêt', montant: eur(180), jour: 4, categorieId: 'pret' },
  ],
  provisions: [],
  echeancesExceptionnelles: [],
  objectifsEpargne: [],
  reglageEpargne: { objectif: 0, plafondsManuels: [] },
  credits: [],
  budgetVariable: [{ categorieId: 'courses', montantPrevu: eur(600) }],
  reglageFondUrgence: { mode: 'manuel', montant: 0 },
  reglageTresorerie: { seuilSecurite: 0 },
  parametresAConfirmer: [],
  reglageCycle: PAIE,
  ...partiel,
});

let n = 0;
const t = (date: string, montant: number, partiel: Partial<Transaction> = {}): Transaction => ({
  id: `t${++n}`, date, montant: eur(montant), type: 'depense', categorieId: 'courses', compteId: COMPTE,
  source: 'manual', statut: 'validated', pointage: 'unpointed', ...partiel,
});

const JANVIER = '2027-01'; // 29 déc. 2026 -> 27 janv. 2027
const FEVRIER = '2027-02'; // 28 janv. -> 24 févr. 2027

describe('Date de paie', () => {
  test('retrouve les huit salaires réellement reçus d’avril à décembre 2026', () => {
    const reels: Record<string, string> = {
      '2026-04': '2026-04-28', '2026-05': '2026-05-28', '2026-06': '2026-06-26', '2026-08': '2026-08-28',
      '2026-09': '2026-09-28', '2026-10': '2026-10-29', '2026-11': '2026-11-27', '2026-12': '2026-12-29',
    };
    for (const [mois, date] of Object.entries(reels)) assert.equal(datePaie(mois, PAIE), date, mois);
  });

  test('exemple de la demande : paie du 28 janvier 2027', () => {
    assert.equal(datePaie('2027-01', PAIE), '2027-01-28');
  });

  test('variante « ouvrés » : le samedi ne compte pas', () => {
    assert.equal(datePaie('2027-01', OUVRES), '2027-01-27');
    assert.equal(datePaie('2026-04', OUVRES), '2026-04-28');
  });

  test('fériés français, fixes et mobiles', () => {
    const f = joursFeries(2027);
    for (const d of ['2027-01-01', '2027-03-29', '2027-05-06', '2027-05-17', '2027-07-14', '2027-12-25']) {
      assert.ok(f.has(d), d);
    }
    assert.equal(f.size, 11);
    assert.ok(joursFeries(2026).has('2026-04-06'), 'lundi de Pâques 2026');
  });

  test('mois finissant par un week-end et un férié : la paie recule', () => {
    // Mars 2024 : 31 = Pâques, 30 = samedi. Dernier ouvrable 30, puis 29, 28.
    assert.equal(datePaie('2024-03', PAIE), '2024-03-28');
    // Avril 2029 : 30 = lundi, 29 = dimanche ; 28 samedi (1), 27 vendredi (2).
    assert.equal(datePaie('2029-04', PAIE), '2029-04-27');
    // Mai 2026, « ouvrés », décalage 4 : traverse le lundi de Pentecôte (25).
    assert.equal(datePaie('2026-05', { ...OUVRES, decalage: 4 }), '2026-05-22');
  });

  test('ne tombe jamais un week-end ni un férié, et toujours dans son mois (20 ans)', () => {
    for (let m = '2020-01'; m < '2040-01'; m = ajouterMois(m, 1)) {
      for (const r of [PAIE, OUVRES]) {
        const d = datePaie(m, r);
        assert.ok(d.startsWith(m), `${m} -> ${d}`);
        const js = new Date(`${d}T00:00:00Z`).getUTCDay();
        assert.ok(js >= 1 && js <= 5, d);
        assert.ok(!joursFeries(Number(d.slice(0, 4))).has(d), d);
      }
    }
  });

  test('une date réelle imposée prime ; hors de son mois, elle est ignorée', () => {
    assert.equal(datePaie('2027-01', { ...PAIE, exceptions: { '2027-01': '2027-01-26' } }), '2027-01-26');
    assert.equal(datePaie('2027-01', { ...PAIE, exceptions: { '2027-01': '2027-03-02' } }), '2027-01-28');
  });
});

describe('Bornes et passage d’un cycle à l’autre', () => {
  test('le nouveau cycle s’ouvre le jour de la paie, l’ancien finit la veille', () => {
    assert.deepEqual(bornesCycle(JANVIER, PAIE), { debut: '2026-12-29', fin: '2027-01-27' });
    assert.deepEqual(bornesCycle(FEVRIER, PAIE), { debut: '2027-01-28', fin: '2027-02-24' });
    assert.equal(cycleDe('2027-01-27', PAIE), JANVIER);
    assert.equal(cycleDe('2027-01-28', PAIE), FEVRIER);
    assert.equal(cycleDe('2027-02-01', PAIE), FEVRIER);
  });

  test('chaque jour appartient à un cycle et un seul, sans trou (20 ans)', () => {
    for (const r of [PAIE, OUVRES, CYCLE_CALENDAIRE]) {
      for (let d = '2020-01-01'; d < '2040-01-01'; d = ajouterJours(d, 1)) {
        const b = bornesCycle(cycleDe(d, r), r);
        assert.ok(b.debut <= d && d <= b.fin, d);
      }
      for (let m = '2020-01'; m < '2040-01'; m = ajouterMois(m, 1)) {
        assert.equal(ajouterJours(bornesCycle(m, r).fin, 1), bornesCycle(ajouterMois(m, 1), r).debut);
      }
    }
  });

  test('jours restants : dernier jour, puis remise à zéro le jour de la paie', () => {
    assert.equal(joursRestantsCycle('2027-01-27', PAIE), 1);
    assert.equal(joursRestantsCycle('2027-01-28', PAIE), 28);
    assert.equal(joursDansCycle(bornesCycle(FEVRIER, PAIE)), 28);
  });

  test('sans réglage, le moteur reste sur les mois calendaires', () => {
    assert.deepEqual(bornesCycle('2027-02'), { debut: '2027-02-01', fin: '2027-02-28' });
    assert.equal(cycleDe('2027-01-31'), '2027-01');
  });

  test('un réglage abîmé retombe sur le défaut', () => {
    assert.deepEqual(lireReglageCycle(null), CYCLE_PAIE_DEFAUT);
    assert.deepEqual(lireReglageCycle({ mode: 'x' }), CYCLE_PAIE_DEFAUT);
    assert.deepEqual(lireReglageCycle({ mode: 'calendaire' }), CYCLE_CALENDAIRE);
    assert.deepEqual(
      lireReglageCycle({ mode: 'paie', decalage: -3, typeJours: 'ouvres', exceptions: { '2027-01': 'demain', '2027-02': '2027-02-26' } }),
      { mode: 'paie', decalage: 2, typeJours: 'ouvres', exceptions: { '2027-02': '2027-02-26' } },
    );
  });
});

describe('Dépenses rattachées à leur date réelle', () => {
  const veille = t('2027-01-27', 10);
  const jourPaie = t('2027-01-28', 20);
  const debutMois = t('2027-02-01', 40);
  const tx = [veille, jourPaie, debutMois];

  test('veille de la paie : ancien cycle ; jour de paie et début du mois suivant : nouveau cycle', () => {
    assert.equal(synthetiserMois(config(), tx, JANVIER).depensesVariables, eur(10));
    assert.equal(synthetiserMois(config(), tx, FEVRIER).depensesVariables, eur(60));
    assert.equal(synthetiserMois(config(), tx, FEVRIER).resteADepenser, eur(540));
  });

  test('le budget repart plein le jour de la paie, sans attendre le 1er', () => {
    const avant = synthetiserSemaine(config(), [t('2027-01-10', 590)], '2027-01-27');
    const apres = synthetiserSemaine(config(), [t('2027-01-10', 590)], '2027-01-28');
    assert.equal(avant.allocationQuotidienne, eur(10));
    assert.equal(apres.allocationQuotidienne, 2143); // 600 € / 28 jours
  });

  test('semaine à cheval : ce qui précède la paie n’est pas compté', () => {
    // 28 janvier 2027 = jeudi ; lundi = 25.
    const s = synthetiserSemaine(config(), [t('2027-01-25', 50), ...tx], '2027-01-28');
    assert.equal(s.depensesDepuisLundi, eur(20));
    assert.equal(s.joursRestantsSemaine, 4);
  });

  test('pointée ou non, une dépense compte une fois et dans le même cycle', () => {
    for (const pointage of ['pointed', 'unpointed'] as const) {
      const r = calculerRealise(config(), [t('2027-01-28', 25, { pointage })], FEVRIER);
      assert.equal(r.depensesVariables, eur(25), pointage);
      assert.equal(calculerRealise(config(), [t('2027-01-28', 25, { pointage })], JANVIER).depensesVariables, 0);
    }
  });

  test('calendrier : la somme des jours égale le total du cycle', () => {
    const jours = depensesVariablesParJour(config(), tx, FEVRIER);
    assert.deepEqual(jours.map((j) => j.date), ['2027-01-28', '2027-02-01']);
    assert.equal(somme(jours.map((j) => j.depensesVariables)), eur(60));
  });

  test('changer de découpage ne perd, ne duplique et ne modifie aucune opération', () => {
    const historique = Array.from({ length: 400 }, (_, i) => t(ajouterJours('2026-01-01', i), 1 + (i % 37)));
    const copie = structuredClone(historique);
    const total = (c: Configuration) => {
      let s = 0;
      for (let m = '2025-12'; m <= '2027-04'; m = ajouterMois(m, 1)) {
        s += somme(categoriesDuMois(c, historique, m).depenses.map((l) => l.montant));
      }
      return s;
    };
    const attendu = somme(historique.map((x) => x.montant));
    assert.equal(total(config()), attendu);
    assert.equal(total(config({ reglageCycle: OUVRES })), attendu);
    assert.equal(total(config({ reglageCycle: CYCLE_CALENDAIRE })), attendu);
    assert.deepEqual(historique, copie, 'les opérations ne sont jamais modifiées');
  });
});

describe('Opérations récurrentes', () => {
  test('le salaire ouvre le cycle : un par cycle, à la date de paie et non au jour fixe', () => {
    for (let m = '2026-02'; m < '2030-01'; m = ajouterMois(m, 1)) {
      assert.equal(revenusPrevus(config(), m), eur(2870), m);
    }
    const g = operationsRecurrentesAGenerer(config(), [], '2027-01-28');
    assert.deepEqual(g.map((o) => [o.description.split(' ')[0], o.date]), [
      ['Salaire', '2027-01-28'], ['Impôt', '2027-01-28'],
    ]);
  });

  test('salaires successifs (début/fin) : jamais deux à la fois', () => {
    const c = config({ revenus: [
      { id: 's1', nom: 'Salaire', montant: eur(2700), jour: 29, fin: '2026-12' },
      { id: 's2', nom: 'Salaire', montant: eur(2800), jour: 27, debut: '2027-01' },
    ] });
    assert.equal(revenusPrevus(c, JANVIER), eur(2700)); // paie de décembre
    assert.equal(revenusPrevus(c, FEVRIER), eur(2800)); // paie de janvier
  });

  test('un prélèvement proche de la paie suit sa date : 0, 1 ou 2 fois par cycle, 12 par an', () => {
    assert.equal(chargesFixesPrevues(config(), '2026-12'), eur(390 * 2 + 180)); // 28 nov. et 28 déc.
    assert.equal(chargesFixesPrevues(config(), JANVIER), eur(180)); // aucun 28
    assert.equal(chargesFixesPrevues(config(), FEVRIER), eur(390 + 180));
    assert.equal(chargesFixesMensuelles(config(), JANVIER), eur(570), 'le fonds d’urgence garde un mois type');
  });

  test('une opération générée avant la migration est reconnue : aucun doublon', () => {
    const calendaire = config({ reglageCycle: CYCLE_CALENDAIRE });
    const anciennes = operationsRecurrentesAGenerer(calendaire, [], '2027-01-31').map((g): Transaction => ({
      ...g, source: 'recurring', statut: 'pending', pointage: 'unpointed',
    }));
    assert.equal(anciennes.length, 4);
    assert.deepEqual(operationsRecurrentesAGenerer(config(), anciennes, '2027-01-31', { depuis: '2027-01-01' }), []);
  });

  test('salaire ressaisi avec un autre montant : pas régénéré', () => {
    const reel = t('2026-12-29', 2708.49, { type: 'revenu', categorieId: 'salaire' });
    const g = operationsRecurrentesAGenerer(config(), [reel], '2027-01-01');
    assert.ok(!g.some((o) => o.type === 'revenu'), 'écart de montant de 0,3 %');
  });

  test('opération supprimée par l’utilisateur : ne revient pas', () => {
    const g = operationsRecurrentesAGenerer(config(), [], '2027-01-05');
    const ids = new Set(g.map((o) => o.id));
    assert.deepEqual(operationsRecurrentesAGenerer(config(), [], '2027-01-05', { dejaGenerees: ids }), []);
  });

  test('application ouverte après la paie : l’échéance de la veille n’est pas perdue', () => {
    const c = config({ charges: [{ id: 'x', nom: 'Box', montant: eur(30), jour: 27, categorieId: 'pret' }] });
    const g = operationsRecurrentesAGenerer(c, [], '2027-01-29', { depuis: '2026-12-29' });
    assert.ok(g.some((o) => o.date === '2027-01-27'));
  });

  test('prélèvement du 1er passé le 31 : reconnu malgré le changement de mois', () => {
    const c = config({ charges: [{ id: 'l', nom: 'Loyer', montant: eur(900), jour: 1, categorieId: 'pret' }] });
    const g = operationsRecurrentesAGenerer(c, [t('2027-01-30', 900, { type: 'facture' })], '2027-02-01');
    assert.ok(!g.some((o) => o.type === 'depense'));
  });

  test('échues et à venir se complètent sans se recouvrir, chaque jour du cycle', () => {
    for (let d = '2027-01-28'; d <= '2027-02-24'; d = ajouterJours(d, 1)) {
      const passees = echeancesDejaPassees(config(), [], d);
      const futures = recurrentsAVenir(config(), d);
      assert.equal(passees.length + futures.revenus.length + futures.charges.length, 4, d);
    }
  });
});

describe('Soldes et rapprochement', () => {
  const compte = config().comptes[0];
  const tx = [
    t('2027-01-15', 30, { pointage: 'pointed' }),
    t('2027-01-25', 50),
    t('2027-01-28', 20),
  ];

  test('solde réel et solde théorique avant récurrentes : identiques dans les deux découpages', () => {
    const base = calculerSoldeTheorique(tx, compte);
    for (const reglageCycle of [PAIE, CYCLE_CALENDAIRE]) {
      const s = projeterSoldeTheorique(config({ reglageCycle }), tx, compte, '2027-01-28');
      assert.equal(s.soldeReel, base.soldeReel);
      assert.equal(s.ecartNonPointe, base.ecartNonPointe);
      assert.deepEqual(s.operationsNonPointees, base.operationsNonPointees);
    }
  });

  test('l’horizon est la veille de la prochaine paie : le salaire suivant n’est jamais anticipé', () => {
    const p = projeterSolde(config(), tx, '2027-01-28');
    assert.equal(p.revenusAVenir, eur(170)); // CAF du 4 février seulement
    assert.equal(p.chargesAVenir, eur(180));
    const v = situationVirement(config(), tx, '2027-01-28');
    assert.equal(v.detail.revenusDatesAVenir, p.revenusAVenir);
    assert.equal(v.detail.chargesAVenir, p.chargesAVenir);
  });
});
