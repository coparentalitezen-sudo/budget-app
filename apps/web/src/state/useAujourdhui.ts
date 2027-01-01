import { useEffect, useState } from 'react';
import { aujourdhuiISO } from '../lib/format.ts';

/**
 * Date du jour, tenue à jour pendant que l'application reste ouverte.
 *
 * Une PWA sur iPhone peut rester en mémoire plusieurs jours : sans cela, le
 * nouveau cycle ne s'ouvrirait le jour de la paie qu'après un redémarrage.
 */
export function useAujourdhui(): string {
  const [jour, setJour] = useState(aujourdhuiISO);
  useEffect(() => {
    const verifier = () => setJour(aujourdhuiISO());
    const minuterie = setInterval(verifier, 60_000);
    document.addEventListener('visibilitychange', verifier);
    return () => {
      clearInterval(minuterie);
      document.removeEventListener('visibilitychange', verifier);
    };
  }, []);
  return jour;
}
