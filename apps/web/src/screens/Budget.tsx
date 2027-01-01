import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { synthetiserMois, synthetiserSemaine } from '@budget/core/src/budget.ts';
import { categoriesDuMois, comparerLignes } from '@budget/core/src/comparaison.ts';
import { bornesCycle, cycleDe } from '@budget/core/src/cycle.ts';
import { ajouterMois } from '@budget/core/src/periode.ts';
import type { Configuration, LigneBudget, Transaction } from '@budget/core/src/types.ts';
import { Carte, Ligne, Valeur, Vide } from '../components/ui.tsx';
import { LigneEnveloppe } from '../components/Graphiques.tsx';
import { styleCategorie } from '../lib/categories.ts';
import { jourMois, libelleBornes, montant, montantSigne, moisLong } from '../lib/format.ts';
import { useAujourdhui } from '../state/useAujourdhui.ts';
import { useConfiguration, useTransactions } from '../state/useDonnees.ts';
import { AjusterEnveloppes } from '../components/AjusterEnveloppes.tsx';
import { lireEnveloppesMensuelles } from '../db/repository.ts';

export function Budget() {
  const { config } = useConfiguration();
  const transactions = useTransactions();
  const [vue, setVue] = useState<'mois' | 'semaine' | 'comparaison'>('mois');
  const aujourdhui = useAujourdhui();
  const periodeCourante = cycleDe(aujourdhui, config.reglageCycle);

  // Décalage en cycles par rapport au cycle courant : 0 = celui-ci, -1 = le
  // précédent. Partagé entre les vues « Cycle » et « Comparaison ».
  const [decalage, setDecalage] = useState(0);
  const [lecture, setLecture] = useState<{ periode: string; lignes: LigneBudget[] | null }>();
  const periode = ajouterMois(periodeCourante, decalage);
  const limiteFuture = vue === 'comparaison' ? 0 : 12;
  const estCycleCourant = decalage === 0;
  const chargerAutreCycle = vue === 'mois' && !estCycleCourant;

  useEffect(() => {
    if (!chargerAutreCycle) return;
    let active = true;
    setLecture(undefined);
    void lireEnveloppesMensuelles(periode)
      .then((lignes) => { if (active) setLecture({ periode, lignes }); })
      .catch(() => { if (active) setLecture({ periode, lignes: null }); });
    return () => { active = false; };
  }, [chargerAutreCycle, periode]);

  const lignesDuCycle = lecture?.periode === periode ? lecture.lignes : undefined;
  const configDuCycle = estCycleCourant ? config : { ...config, budgetVariable: lignesDuCycle ?? [] };
  const mois = synthetiserMois(configDuCycle, transactions, periode);
  const enveloppesDisponibles = estCycleCourant || Array.isArray(lignesDuCycle);
  const semaine = synthetiserSemaine(config, transactions, aujourdhui);

  const naviguer = (
    <div className="navigateur-mois">
      <button
        className="navigateur-fleche"
        onClick={() => setDecalage((d) => d - 1)}
        aria-label="Cycle précédent"
      >
        ‹
      </button>
      <span className="navigateur-libelle">
        {moisLong(periode)}
        <span className="navigateur-dates">{libelleBornes(mois.bornes)}</span>
      </span>
      <button
        className="navigateur-fleche"
        onClick={() => setDecalage((d) => Math.min(limiteFuture, d + 1))}
        disabled={decalage >= limiteFuture}
        aria-label="Cycle suivant"
      >
        ›
      </button>
      {!estCycleCourant && (
        <button className="lien navigateur-retour" onClick={() => setDecalage(0)}>
          Revenir au cycle en cours
        </button>
      )}
    </div>
  );

  return (
    <div className="ecran">
      <div className="bascule">
        <button className={vue === 'mois' ? 'actif' : ''} onClick={() => setVue('mois')}>
          Cycle
        </button>
        <button className={vue === 'semaine' ? 'actif' : ''} onClick={() => setVue('semaine')}>
          Hebdomadaire
        </button>
        <button className={vue === 'comparaison' ? 'actif' : ''} onClick={() => { setDecalage((d) => Math.min(0, d)); setVue('comparaison'); }}>
          Comparaison
        </button>
      </div>

      {vue === 'semaine' && (
        <Carte titre="Cette semaine">
          <Valeur texte={montant(semaine.disponibleCetteSemaine)} taille="grande" />
          <Ligne libelle="Budget disponible" valeur={montant(semaine.disponibleCetteSemaine)} />
          <Ligne libelle="Déjà dépensé depuis lundi" valeur={montant(semaine.depensesDepuisLundi)} />
          <Ligne libelle="Reste réellement disponible" valeur={montant(semaine.resteReelSemaine)} />
          <Ligne libelle="Jours restants (cycle)" valeur={String(semaine.joursRestantsMois)} />
          <p className="note">
            Une semaine à cheval sur deux cycles est tronquée : le budget de{' '}
            {moisLong(periodeCourante)} s’arrête le{' '}
            {jourMois(bornesCycle(periodeCourante, config.reglageCycle).fin)}.
          </p>
        </Carte>
      )}

      {vue === 'mois' && (
        <>
          {naviguer}

          <Carte titre={`Synthèse — ${moisLong(periode)}`}>
            <Ligne libelle="Revenus prévus" valeur={montant(mois.revenusPrevus)} />
            <Ligne libelle="Charges fixes" valeur={montant(mois.chargesFixes)} />
            <Ligne libelle="Dotations provisions" valeur={montant(mois.provisions)} />
            <Ligne libelle="Enveloppes variables" valeur={enveloppesDisponibles ? montant(mois.budgetVariable) : 'Non disponibles'} />
            <Ligne libelle="Dépensé" valeur={montant(mois.depensesVariables)} />
            <Ligne
              libelle="Reste à dépenser"
              valeur={enveloppesDisponibles ? montant(mois.resteADepenser) : 'Non disponible'}
              ton={mois.resteADepenser >= 0 ? 'positif' : 'negatif'}
            />
          </Carte>

          {enveloppesDisponibles && periode >= periodeCourante && (
            <AjusterEnveloppes key={periode} config={configDuCycle} transactions={transactions}
              periode={periode} aujourdhui={aujourdhui} onEnregistre={(lignes) => {
                if (estCycleCourant) return;
                setLecture((avant) => {
                  if (avant?.periode !== periode) return avant;
                  const modifies = new Set(lignes.map((l) => l.categorieId));
                  return { periode, lignes: [...(avant.lignes ?? []).filter((l)=>!modifies.has(l.categorieId)), ...lignes] };
                });
              }} />
          )}

          <Carte titre="Enveloppes">
            {enveloppesDisponibles && mois.categories.length === 0 && <Vide message="Aucune enveloppe configurée pour ce cycle." />}
            {!enveloppesDisponibles && <Vide message={lignesDuCycle === null ? 'Enveloppes de ce cycle indisponibles. Vérifiez la connexion à Budget.' : 'Chargement des enveloppes de ce cycle…'} />}
            {mois.categories.map((c) => (
              <div key={c.categorieId} className="enveloppe-bloc">
                <LigneEnveloppe
                  nom={c.nom}
                  style={styleCategorie(c.nom, c.categorieId)}
                  depense={c.depense}
                  prevu={c.prevu}
                  ratio={c.pourcentage}
                />
                <p className={`note note-enveloppe${c.pourcentage >= 1 ? ' note-attention' : ''}`}>
                  {c.pourcentage > 1
                    ? `Enveloppe dépassée de ${montant(-c.restant)}.`
                    : c.pourcentage >= 1
                      ? 'Enveloppe épuisée.'
                      : `Restant ${montant(c.restant)}${c.pourcentage >= 0.8 ? ' · seuil de vigilance à 80 % atteint' : ''}.`}
                </p>
              </div>
            ))}
          </Carte>
        </>
      )}

      {vue === 'comparaison' && (
        <Comparaison config={config} transactions={transactions} periode={periode} naviguer={naviguer} />
      )}
    </div>
  );
}

/**
 * Compare le cycle affiché au cycle précédent, catégorie par catégorie —
 * uniquement du réalisé (voir `categoriesDuMois`), jamais du prévisionnel :
 * comparer un budget prévu à un budget prévu ne dit rien de ce qui s'est
 * vraiment passé.
 */
function Comparaison({
  config,
  transactions,
  periode,
  naviguer,
}: {
  config: Configuration;
  transactions: Transaction[];
  periode: string;
  naviguer: ReactNode;
}) {
  const periodePrecedente = ajouterMois(periode, -1);
  const actuel = categoriesDuMois(config, transactions, periode);
  const precedent = categoriesDuMois(config, transactions, periodePrecedente);

  const revenus = comparerLignes(actuel.revenus, precedent.revenus);
  const depenses = comparerLignes(actuel.depenses, precedent.depenses);

  return (
    <>
      {naviguer}
      <p className="note">
        {moisLong(periode)} ({libelleBornes(bornesCycle(periode, config.reglageCycle))}) face à{' '}
        {moisLong(periodePrecedente)} ({libelleBornes(bornesCycle(periodePrecedente, config.reglageCycle))}) — uniquement ce qui a été
        réellement encaissé ou décaissé, catégorie par catégorie.
      </p>

      <Carte titre="Revenus par catégorie">
        {revenus.length === 0 && <Vide message="Aucun revenu sur ces deux mois." />}
        {revenus.map((l) => (
          <LigneComparaison key={l.categorieId ?? '__non_categorise__'} ligne={l} favorable="hausse" />
        ))}
      </Carte>

      <Carte titre="Dépenses par catégorie">
        {depenses.length === 0 && <Vide message="Aucune dépense sur ces deux mois." />}
        {depenses.map((l) => (
          <LigneComparaison key={l.categorieId ?? '__non_categorise__'} ligne={l} favorable="baisse" />
        ))}
      </Carte>
    </>
  );
}

function LigneComparaison({
  ligne,
  favorable,
}: {
  ligne: { nom: string; actuel: number; precedent: number; delta: number };
  /** Le sens d'évolution considéré comme une bonne nouvelle. */
  favorable: 'hausse' | 'baisse';
}) {
  const bonneNouvelle = favorable === 'hausse' ? ligne.delta >= 0 : ligne.delta <= 0;
  const ton = ligne.delta === 0 ? '' : bonneNouvelle ? 'ton-positif' : 'ton-negatif';

  return (
    <div className="comparaison-ligne">
      <div className="comparaison-tete">
        <span className="comparaison-nom">{ligne.nom}</span>
        <span className={`comparaison-delta ${ton}`}>{montantSigne(ligne.delta)}</span>
      </div>
      <div className="comparaison-pied">
        <span>{montant(ligne.actuel)} ce cycle</span>
        <span>{montant(ligne.precedent)} le précédent</span>
      </div>
    </div>
  );
}
