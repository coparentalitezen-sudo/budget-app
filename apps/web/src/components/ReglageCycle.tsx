import { useState } from 'react';
import {
  bornesCycle, cycleDe, CYCLE_CALENDAIRE, CYCLE_PAIE_DEFAUT, datePaie, type ReglageCycle,
} from '@budget/core/src/cycle.ts';
import { ajouterMois, finDeMois, periodeDe } from '@budget/core/src/periode.ts';
import { enregistrerReglageCycle } from '../db/configuration.ts';
import { jourMois, libelleBornes, moisLong } from '../lib/format.ts';
import { useAujourdhui } from '../state/useAujourdhui.ts';
import { Carte, Ligne } from './ui.tsx';

/**
 * Réglage du cycle budgétaire. La règle calcule toutes les dates de paie :
 * rien n'est à saisir chaque mois. Une date ne se corrige que si la banque
 * s'en écarte.
 */
export function ReglageCycleBudgetaire({ reglage }: { reglage: ReglageCycle }) {
  const aujourdhui = useAujourdhui();
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);

  const enregistrer = async (r: ReglageCycle) => {
    setEnCours(true);
    setErreur(null);
    try {
      await enregistrerReglageCycle(r);
    } catch (e) {
      setErreur(e instanceof Error ? e.message : String(e));
    } finally {
      setEnCours(false);
    }
  };

  const paie = reglage.mode === 'paie' ? reglage : null;
  const cycle = cycleDe(aujourdhui, reglage);
  const moisPaie = Array.from({ length: 4 }, (_, i) => ajouterMois(periodeDe(aujourdhui), i));

  const corriger = (mois: string, date: string) => {
    if (!paie) return;
    const { [mois]: _ancienne, ...autres } = paie.exceptions ?? {};
    const calculee = datePaie(mois, { ...paie, exceptions: undefined });
    void enregistrer({ ...paie, exceptions: date && date !== calculee ? { ...autres, [mois]: date } : autres });
  };

  return (
    <Carte titre="Cycle budgétaire">
      <div className="bascule">
        <button
          className={paie ? 'actif' : ''}
          disabled={enCours}
          onClick={() => { if (!paie) void enregistrer(CYCLE_PAIE_DEFAUT); }}
        >
          De paie à paie
        </button>
        <button
          className={paie ? '' : 'actif'}
          disabled={enCours}
          onClick={() => { if (paie) void enregistrer(CYCLE_CALENDAIRE); }}
        >
          Mois calendaire
        </button>
      </div>

      <Ligne libelle={`Cycle en cours (${moisLong(cycle)})`} valeur={libelleBornes(bornesCycle(cycle, reglage))} />

      {paie && (
        <>
          <label className="note" htmlFor="cycle-decalage">Salaire reçu, avant le dernier jour travaillé du mois :</label>
          <div className="filtres">
            <select
              id="cycle-decalage"
              value={paie.decalage}
              disabled={enCours}
              onChange={(e) => void enregistrer({ ...paie, decalage: Number(e.target.value) })}
            >
              {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>J-{n}</option>)}
            </select>
            <select
              aria-label="Jours comptés"
              value={paie.typeJours}
              disabled={enCours}
              onChange={(e) => void enregistrer({ ...paie, typeJours: e.target.value as 'ouvrables' | 'ouvres' })}
            >
              <option value="ouvrables">ouvrables</option>
              <option value="ouvres">ouvrés</option>
            </select>
          </div>

          <p className="detail-solde-soustitre">Dates de paie calculées</p>
          {moisPaie.map((mois) => (
            <div key={mois} className="ligne">
              <span className="ligne-libelle">
                {moisLong(mois)}{paie.exceptions?.[mois] ? ' · corrigée' : ''}
              </span>
              <input
                className="champ"
                style={{ width: 160, minHeight: 38 }}
                type="date"
                aria-label={`Date de paie de ${moisLong(mois)}`}
                min={`${mois}-01`}
                max={finDeMois(mois)}
                value={datePaie(mois, paie)}
                disabled={enCours}
                onChange={(e) => corriger(mois, e.target.value)}
              />
            </div>
          ))}
          <p className="note">
            Ouvrables : du lundi au samedi. Ouvrés : du lundi au vendredi. Rien à saisir chaque mois. Corrigez une date seulement si la banque s’en écarte ;
            videz-la pour revenir au calcul. Prochaine paie :{' '}
            {jourMois(bornesCycle(ajouterMois(cycle, 1), reglage).debut)}.
          </p>
        </>
      )}
      {erreur && <p className="note note-attention">{erreur}</p>}
    </Carte>
  );
}
