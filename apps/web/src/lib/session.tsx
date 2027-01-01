import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { obtenirSupabase } from './supabase.ts';
import { features } from '../config/features.config.ts';
import { identiteEditeur } from './legal.ts';
import { journaliserConsentement } from './conformite.ts';

/**
 * Session.
 *
 * Deux décisions issues d'un échec concret :
 *
 * 1. PLUS DE LIEN MAGIQUE. Dans une PWA installée sur iPhone, le lien
 *    reçu par courriel s'ouvre dans Safari, dont le stockage est isolé de
 *    celui de l'application ajoutée à l'écran d'accueil. La session
 *    atterrit donc au mauvais endroit et l'app reste déconnectée, sans
 *    message d'erreur. Un mot de passe se saisit dans l'application
 *    elle-même : aucun aller-retour, rien à configurer côté redirections.
 *
 * 2. LA CONNEXION N'EST PAS OBLIGATOIRE. L'application fonctionne
 *    entièrement en local (IndexedDB). Le compte ne sert qu'à
 *    synchroniser entre appareils et à sauvegarder. On peut donc s'en
 *    passer et se connecter plus tard : les données saisies hors compte
 *    seront envoyées à la première synchronisation.
 */
interface EtatSession {
  userId: string | null;
  email: string | null;
  pret: boolean;
  modeLocal: boolean;
  recuperation: boolean;
  recuperationPrete: boolean;
  demanderRecuperation: (adresse: string) => Promise<void>;
  changerMotDePasse: (motDePasse: string) => Promise<string | null>;
  quitterRecuperation: () => Promise<string | null>;
  activerModeLocal: () => void;
  ouvrirConnexion: () => void;
  connecter: (email: string, motDePasse: string) => Promise<string | null>;
  creerCompte: (email: string, motDePasse: string) => Promise<string | null>;
  deconnecter: () => Promise<void>;
}

const CLE_RECUPERATION = 'budget.recuperation';
const demanderModeRecuperation = () => {
  const hash = new URLSearchParams(location.hash.slice(1));
  return Boolean(sessionStorage.getItem(CLE_RECUPERATION)) || hash.get('type') === 'recovery';
};
const CLE_MODE_LOCAL = 'budget.modeLocal';
const Contexte = createContext<EtatSession | null>(null);

export function FournisseurSession({ children }: { children: ReactNode }) {
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [pret, setPret] = useState(false);
  const [modeLocal, setModeLocal] = useState(
    () => localStorage.getItem(CLE_MODE_LOCAL) === 'oui',
  );

  const [recuperation, setRecuperation] = useState(demanderModeRecuperation);

  const [recuperationUtilisateur, setRecuperationUtilisateur] = useState(() => sessionStorage.getItem(CLE_RECUPERATION));
  const recuperationPrete = Boolean(recuperationUtilisateur && recuperationUtilisateur === userId);

  useEffect(() => {
    let annule = false;
    let desabonner: (() => void) | undefined;
    void (async () => {
      const supabase = await obtenirSupabase();
      if (annule) return;
      if (!supabase) { setPret(true); return; }
      // S’abonner avant getSession : l’initialisation peut terminer le lien
      // de récupération avant la première lecture explicite de la session.
      const { data } = supabase.auth.onAuthStateChange((evenement, session) => {
        if (annule) return;
        if (evenement === 'PASSWORD_RECOVERY' && session?.user.id) {
          sessionStorage.setItem(CLE_RECUPERATION, session.user.id);
          setRecuperationUtilisateur(session.user.id);
          setRecuperation(true);
        }
        setUserId(session?.user.id ?? null);
        setEmail(session?.user.email ?? null);
      });
      desabonner = () => data.subscription.unsubscribe();
      try {
        const { data } = await supabase.auth.getSession();
        if (!annule) {
          setUserId(data.session?.user.id ?? null);
          setEmail(data.session?.user.email ?? null);
        }
      } finally {
        if (!annule) setPret(true);
      }
    })().catch(() => { if (!annule) setPret(true); });
    return () => { annule = true; desabonner?.(); };
  }, []);

  const demanderRecuperation = async (adresse: string) => {
    const supabase = await obtenirSupabase();
    await supabase?.auth.resetPasswordForEmail(adresse.trim(), {
      redirectTo: new URL('/', location.origin).href,
    });
  };

  const quitterRecuperation = async (): Promise<string | null> => {
    const supabase = await obtenirSupabase();
    const resultat = await supabase?.auth.signOut({ scope: 'local' });
    if (resultat?.error && resultat.error.name !== 'AuthSessionMissingError') {
      return 'Impossible de clôturer cette session. Réessayez.';
    }
    setUserId(null);
    setEmail(null);
    sessionStorage.removeItem(CLE_RECUPERATION);
    localStorage.removeItem(CLE_MODE_LOCAL);
    setModeLocal(false);
    history.replaceState(null, '', location.pathname + location.search);
    setRecuperationUtilisateur(null);
    setRecuperation(false);
    return null;
  };

  const changerMotDePasse = async (motDePasse: string): Promise<string | null> => {
    const supabase = await obtenirSupabase();
    if (!supabase || !recuperationPrete) return 'Ce lien n’est plus valide. Demandez un nouveau lien.';
    const { error } = await supabase.auth.updateUser({ password: motDePasse });
    if (error) return 'Le mot de passe n’a pas été modifié. Choisissez un autre mot de passe ou demandez un nouveau lien.';
    return quitterRecuperation();
  };

  const activerModeLocal = () => {
    localStorage.setItem(CLE_MODE_LOCAL, 'oui');
    setModeLocal(true);
  };

  const ouvrirConnexion = () => {
    localStorage.removeItem(CLE_MODE_LOCAL);
    setModeLocal(false);
  };

  /** Renvoie un message d'erreur, ou `null` si tout s'est bien passé. */
  const connecter = async (adresse: string, motDePasse: string): Promise<string | null> => {
    const supabase = await obtenirSupabase();
    if (!supabase) return 'Supabase n’est pas configuré sur ce déploiement.';
    const { error } = await supabase.auth.signInWithPassword({
      email: adresse.trim(),
      password: motDePasse,
    });
    if (!error) {
      localStorage.removeItem(CLE_MODE_LOCAL);
      setModeLocal(false);
      return null;
    }
    return /invalid login/i.test(error.message)
      ? 'Adresse ou mot de passe incorrect.'
      : error.message;
  };

  const creerCompte = async (adresse: string, motDePasse: string): Promise<string | null> => {
    const supabase = await obtenirSupabase();
    if (!supabase) return 'Supabase n’est pas configuré sur ce déploiement.';
    const { error } = await supabase.auth.signUp({
      email: adresse.trim(),
      password: motDePasse,
    });
    if (!error) {
      localStorage.removeItem(CLE_MODE_LOCAL);
      setModeLocal(false);
      return null;
    }
    return error.message;
  };

  const deconnecter = async () => {
    const supabase = await obtenirSupabase();
    await supabase?.auth.signOut();
  };

  return (
    <Contexte.Provider
      value={{ userId, email, pret, modeLocal, activerModeLocal, ouvrirConnexion, connecter, creerCompte, deconnecter, recuperation, recuperationPrete, demanderRecuperation, changerMotDePasse, quitterRecuperation }}
    >
      {children}
    </Contexte.Provider>
  );
}

export function useSession(): EtatSession {
  const valeur = useContext(Contexte);
  if (!valeur) throw new Error('useSession hors du fournisseur');
  return valeur;
}

export function Connexion() {
  const { connecter, creerCompte, activerModeLocal, demanderRecuperation } = useSession();
  const [adresse, setAdresse] = useState('');
  const [motDePasse, setMotDePasse] = useState('');
  const [vue, setVue] = useState<'connexion' | 'recuperation' | 'creation'>('connexion');
  const [info, setInfo] = useState('');
  const [accepteCGU, setAccepteCGU] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [occupe, setOccupe] = useState(false);

  const valide = adresse.includes('@') && motDePasse.length >= 6;
  // Case explicite, jamais pré-cochée : seule la CRÉATION de compte
  // l'exige (se connecter à un compte existant ne redemande rien).
  const peutCreer = valide && (!features.rgpd || accepteCGU);

  const lancer = async (action: () => Promise<string | null>) => {
    setOccupe(true);
    setErreur(null);
    try {
      const message = await action();
      if (message) setErreur(message);
    } catch { setErreur('La demande a échoué. Réessayez.'); }
    finally { setOccupe(false); }
  };

  const creer = async (): Promise<string | null> => {
    const message = await creerCompte(adresse, motDePasse);
    if (message) return message;
    if (features.rgpd) {
      try {
        await journaliserConsentement('terms', identiteEditeur.versionTextes, true);
      } catch {
        // Le compte reste créé même si la journalisation échoue : ne
        // jamais bloquer une inscription sur un problème d'écriture annexe.
      }
    }
    return null;
  };

  const aller = (v: typeof vue) => { setVue(v); setErreur(null); setInfo(''); setMotDePasse(''); };

  return (
    <div className="ecran">
      <form className="carte" onSubmit={(e) => {
        e.preventDefault();
        if (occupe) return;
        if (vue === 'recuperation') {
          void lancer(async () => {
            try { await demanderRecuperation(adresse); } catch { /* réponse identique */ }
            setInfo('Si un compte correspond à cette adresse, vous recevrez un lien pour changer votre mot de passe.');
            return null;
          });
        } else if (vue === 'creation' ? peutCreer : valide) {
          void lancer(vue === 'creation' ? creer : () => connecter(adresse, motDePasse));
        }
      }}>
        <h2>{vue === 'recuperation' ? 'Mot de passe oublié' : vue === 'creation' ? 'Créer un compte' : 'Se connecter'}</h2>
        <label htmlFor="budget-email">Adresse électronique</label>
        <input id="budget-email" className="champ" name="email" type="email" required autoComplete="username"
          value={adresse} onChange={(e) => setAdresse(e.target.value)} />
        {vue !== 'recuperation' && <>
          <label htmlFor="budget-password">Mot de passe</label>
          <input id="budget-password" className="champ" name="password" type="password" required
            autoComplete={vue === 'creation' ? 'new-password' : 'current-password'}
            value={motDePasse} onChange={(e) => setMotDePasse(e.target.value)} />
        </>}
        {vue === 'creation' && features.rgpd && <label className="ligne-case">
          <input type="checkbox" checked={accepteCGU} onChange={(e) => setAccepteCGU(e.target.checked)} />
          <span>J’accepte les conditions générales d’utilisation et la politique de confidentialité.</span>
        </label>}
        <button type="submit" className="bouton bouton-principal" disabled={occupe ||
          (vue === 'creation' ? !peutCreer : vue === 'recuperation' ? !adresse.trim() : !valide)}>
          {vue === 'recuperation' ? 'Envoyer le lien' : vue === 'creation' ? 'Créer un compte' : 'Se connecter'}
        </button>
        {erreur && <p role="alert" className="note note-attention">{erreur}</p>}
        {info && <p role="status" className="note">{info}</p>}
        {vue === 'connexion' ? <>
          <button type="button" className="lien" onClick={() => aller('recuperation')}>Mot de passe oublié ?</button>
          <button type="button" className="bouton" onClick={() => aller('creation')}>Créer un compte</button>
        </> : <button type="button" className="lien" onClick={() => aller('connexion')}>Retour à la connexion</button>}
      </form>
      <div className="carte">
        <p className="note">Sans compte, vos données restent sur cet appareil.</p>
        <button type="button" className="bouton" onClick={activerModeLocal}>Continuer sans compte</button>
      </div>
    </div>
  );
}

export function Recuperation() {
  const { recuperationPrete, changerMotDePasse, quitterRecuperation } = useSession();
  const [motDePasse, setMotDePasse] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [erreur, setErreur] = useState('');
  const [occupe, setOccupe] = useState(false);
  const executer = async (action: () => Promise<string | null>) => {
    setOccupe(true);
    setErreur('');
    try { setErreur((await action()) ?? ''); }
    catch { setErreur('La demande a échoué. Réessayez.'); }
    finally { setOccupe(false); }
  };
  return <div className="ecran"><form className="carte" onSubmit={(e) => {
    e.preventDefault();
    if (recuperationPrete && !occupe && motDePasse.length >= 6 && motDePasse === confirmation) {
      void executer(() => changerMotDePasse(motDePasse));
    }
  }}>
    <h2>Choisir un nouveau mot de passe</h2>
    {recuperationPrete ? <>
      <p className="note">Une fois le mot de passe changé, reconnectez-vous dans Budget, y compris si l’app est installée sur votre écran d’accueil.</p>
      <label htmlFor="budget-new-password">Nouveau mot de passe</label>
      <input id="budget-new-password" className="champ" type="password" autoComplete="new-password" required
        minLength={6} value={motDePasse} onChange={(e) => setMotDePasse(e.target.value)} />
      <label htmlFor="budget-repeat-password">Confirmer le nouveau mot de passe</label>
      <input id="budget-repeat-password" className="champ" type="password" autoComplete="new-password" required
        value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
      {confirmation && confirmation !== motDePasse && <p role="status">Les mots de passe ne correspondent pas.</p>}
      <button type="submit" className="bouton bouton-principal"
        disabled={occupe || motDePasse.length < 6 || confirmation !== motDePasse}>Enregistrer le mot de passe</button>
    </> : <p role="alert">Ce lien n’est plus valide. Revenez à la connexion pour en demander un nouveau.</p>}
    {erreur && <p role="alert">{erreur}</p>}
    <button type="button" className="lien" disabled={occupe} onClick={() => void executer(quitterRecuperation)}>Retour à la connexion</button>
  </form></div>;
}
