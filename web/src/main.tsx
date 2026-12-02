import { StrictMode, useCallback, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, get } from './api';
import { Link, Router, match, navigate, useLocation } from './router';
import type { User } from './types';
import { SessionContext } from './session';
import { Setup, Login } from './pages/Auth';
import { Brands } from './pages/Brands';
import { BrandPage } from './pages/Brand';
import { Settings } from './pages/Settings';
import './styles.css';

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [phase, setPhase] = useState<'loading' | 'setup' | 'login' | 'ready'>('loading');
  const { path } = useLocation();

  const refresh = useCallback(async () => {
    try {
      const status = await get<{ needsOwner: boolean }>('/setup/status');
      if (status.needsOwner) {
        setUser(null);
        setPhase('setup');
        return;
      }
      setUser(await get<User>('/me'));
      setPhase('ready');
    } catch {
      setUser(null);
      setPhase('login');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onSignedOut = () => {
      setUser(null);
      setPhase('login');
    };
    window.addEventListener('po:signed-out', onSignedOut);
    return () => window.removeEventListener('po:signed-out', onSignedOut);
  }, [refresh]);

  if (phase === 'loading') return <div className="boot" aria-busy="true" />;
  if (phase === 'setup') return <Setup onDone={refresh} />;
  if (phase === 'login' || !user) return <Login onDone={refresh} />;

  let page: ReactNode;
  let params: Record<string, string> | null;
  if ((params = match('/brands/:id', path))) page = <BrandPage key={params.id} id={Number(params.id)} />;
  else if (path === '/settings') page = <Settings />;
  else page = <Brands />;

  return (
    <SessionContext.Provider value={{ user, refresh }}>
      <Shell user={user}>{page}</Shell>
    </SessionContext.Provider>
  );
}

function Shell({ user, children }: { user: User; children: ReactNode }) {
  const { path } = useLocation();
  const signOut = async () => {
    await api('POST', '/logout').catch(() => {});
    window.dispatchEvent(new Event('po:signed-out'));
    navigate('/', { replace: true });
  };
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Link href="/" className="brand" aria-label="AskMinds home">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>AskMinds</span>
        </Link>
        <nav aria-label="Main">
          <Link href="/" aria-current={path === '/' || path.startsWith('/brands') ? 'page' : undefined}>Brands</Link>
          <Link href="/settings" aria-current={path === '/settings' ? 'page' : undefined}>Settings</Link>
        </nav>
        <div className="who">
          <span title={user.email}>{user.name}</span>
          <button className="link" onClick={signOut}>Sign out</button>
        </div>
      </header>
      <main id="main">{children}</main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router>
      <App />
    </Router>
  </StrictMode>,
);
