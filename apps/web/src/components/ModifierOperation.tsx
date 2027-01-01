import { useState } from 'react';
import { corrigerOperation } from '@budget/core/src/correction.ts';
import type { Transaction } from '@budget/core/src/types.ts';
import { enregistrerTransaction } from '../db/dexie.ts';

/** Correction sur place du montant et de la date d'une opération. */
export function ModifierOperation({ transaction, onFerme }: { transaction: Transaction; onFerme: () => void }) {
  const [montant, setMontant] = useState((transaction.montant / 100).toFixed(2).replace('.', ','));
  const [date, setDate] = useState(transaction.date);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);

  const enregistrer = async () => {
    const r = corrigerOperation(transaction, { montant, date });
    if ('erreur' in r) { setErreur(r.erreur); return; }
    setEnCours(true);
    try {
      await enregistrerTransaction(r.transaction);
      onFerme();
    } catch {
      setErreur('La modification n’a pas pu être enregistrée. Réessayez.');
      setEnCours(false);
    }
  };

  return (
    <form className="modifier-operation" onSubmit={(e) => { e.preventDefault(); void enregistrer(); }}>
      <label htmlFor={`montant-${transaction.id}`}>Montant (€)</label>
      <input
        id={`montant-${transaction.id}`}
        className="champ"
        type="text"
        inputMode="decimal"
        autoFocus
        value={montant}
        onChange={(e) => { setMontant(e.target.value); setErreur(null); }}
      />
      <label htmlFor={`date-${transaction.id}`}>Date</label>
      <input
        id={`date-${transaction.id}`}
        className="champ"
        type="date"
        value={date}
        onChange={(e) => { setDate(e.target.value); setErreur(null); }}
      />
      {erreur && <p role="alert" className="note note-attention">{erreur}</p>}
      <div className="modifier-operation-actions">
        <button type="submit" className="bouton bouton-principal" disabled={enCours}>
          {enCours ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        <button type="button" className="bouton" disabled={enCours} onClick={onFerme}>Annuler</button>
      </div>
    </form>
  );
}
