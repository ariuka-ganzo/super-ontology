// What a browser shows for a share link: the shared dashboards and Explore, read-only, with the data
// on the owner's computer. It checks every few seconds for the owner's changes. See docs/SHARING.md.
import { useEffect, useRef, useState } from 'react';
import type { ShareScope } from '@shared/api';
import type { Project, Story } from '@shared/types';
import { Logo } from '../App';
import { clearQueryCache } from '../query';
import { useStore } from '../store';
import { DashboardView } from '../views/DashboardView';
import { ExploreView } from '../views/ExploreView';
import { StoryPlayer } from '../components/StoryPlayer';
import { getJson } from './webApi';

interface Shared {
  project: Project;
  scope: ShareScope;
  version: number;
  dataVersion: number;
}

type Phase = 'loading' | 'ready' | 'offline' | 'ended' | 'locked';
const POLL_MS = 4000;
const NO_STORIES: Story[] = [];

/** Asks for the access code. Until it is right, the owner's computer sends nothing about the project. */
function CodeGate(): React.JSX.Element {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await getJson('api/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      location.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <form
      className="share-gate"
      data-testid="share-locked"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Logo />
      <h2>Enter the access code</h2>
      <p className="muted">The person who shared this has the code.</p>
      <input
        className="share-code-input"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        inputMode="numeric"
        autoComplete="off"
        maxLength={12}
        placeholder="0000 0000"
        aria-label="Access code"
        autoFocus
        data-testid="share-code-input"
      />
      <button className="primary" type="submit" disabled={busy || !code.trim()} data-testid="share-code-open">
        {busy ? 'Checking…' : 'Open'}
      </button>
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function SharedApp(): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('loading');
  const [scope, setScope] = useState<ShareScope | null>(null);
  const [checked, setChecked] = useState<Date | null>(null);
  const versions = useRef<{ version: number; dataVersion: number } | null>(null);
  const view = useStore((s) => s.view);
  const theme = useStore((s) => s.theme);
  const name = useStore((s) => s.project.name);
  const dashboards = useStore((s) => s.project.dashboards);
  const dashboardId = useStore((s) => s.dashboardId);
  const stories = useStore((s) => s.project.stories) ?? NO_STORIES;
  const storyId = useStore((s) => s.storyId);
  const toasts = useStore((s) => s.toasts);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    document.title = `${name || 'Shared view'} - Super Ontology`;
  }, [name]);

  useEffect(() => {
    let alive = true;
    const failed = (e: Error & { code?: string }): void => {
      if (alive) setPhase(e.code === 'ended' || e.code === 'locked' ? e.code : 'offline');
    };
    const load = async (): Promise<void> => {
      const s = await getJson<Shared>('api/shared');
      if (!alive) return;
      const st = useStore.getState();
      const first = versions.current === null;
      versions.current = { version: s.version, dataVersion: s.dataVersion };
      setScope(s.scope);
      if (first) {
        useStore.setState({ readOnly: true });
        st.load(s.project, null);
        if (s.project.dashboards.length) st.go('dashboard', s.project.dashboards[0].id);
        else if (s.project.stories?.length) st.go('story', s.project.stories[0].id);
        else st.go('explore');
      } else {
        // Keep the viewer where they are, unless what they were looking at is no longer shared.
        useStore.setState({ project: s.project });
        const gone =
          st.view === 'story'
            ? !s.project.stories?.some((x) => x.id === st.storyId)
            : st.view === 'dashboard' && !s.project.dashboards.some((d) => d.id === st.dashboardId);
        if (gone) {
          if (s.project.dashboards[0]) st.go('dashboard', s.project.dashboards[0].id);
          else if (s.project.stories?.[0]) st.go('story', s.project.stories[0].id);
          else if (s.scope.explore) st.go('explore');
        }
        if (!s.scope.explore && st.view === 'explore' && s.project.dashboards[0]) st.go('dashboard', s.project.dashboards[0].id);
        clearQueryCache();
        st.dataChanged();
      }
      setPhase('ready');
    };
    const poll = async (): Promise<void> => {
      try {
        const v = await getJson<{ version: number; dataVersion: number }>('api/version');
        if (!alive) return;
        setChecked(new Date());
        const known = versions.current;
        if (!known || v.version !== known.version) await load();
        else if (v.dataVersion !== known.dataVersion) {
          versions.current = v;
          clearQueryCache();
          useStore.getState().dataChanged();
        }
        setPhase((p) => (p === 'offline' ? 'ready' : p));
      } catch (e) {
        failed(e as Error);
      }
    };
    load().catch(failed);
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  if (phase === 'locked') return <CodeGate />;
  if (phase === 'loading' || phase === 'ended') {
    return (
      <div className="share-gate" data-testid="share-gate">
        <Logo />
        {phase === 'loading' ? (
          <p>Opening the shared view…</p>
        ) : (
          <>
            <h2>This link has ended</h2>
            <p className="muted">The person who shared it stopped sharing, or started again with a new link. Ask them for the current link.</p>
          </>
        )}
      </div>
    );
  }

  const go = useStore.getState().go;
  return (
    <div className="app viewer" data-testid="shared-view">
      <header className="topbar">
        <div className="brand">
          <Logo />
          <span className="share-project">{name}</span>
        </div>
        <nav className="share-tabs" aria-label="Shared pages">
          {dashboards.map((d) => (
            <button
              key={d.id}
              className={`page-tab small${view === 'dashboard' && dashboardId === d.id ? ' active' : ''}`}
              onClick={() => go('dashboard', d.id)}
            >
              {d.name}
            </button>
          ))}
          {stories.map((s) => (
            <button
              key={s.id}
              className={`page-tab small${view === 'story' && storyId === s.id ? ' active' : ''}`}
              onClick={() => go('story', s.id)}
              data-testid="share-tab-story"
            >
              ▶ {s.name}
            </button>
          ))}
          {scope?.explore && (
            <button className={`page-tab small${view === 'explore' ? ' active' : ''}`} onClick={() => go('explore')} data-testid="share-tab-explore">
              Explore
            </button>
          )}
        </nav>
        <span className="spacer" />
        <span className="share-pill" title={checked ? `Last checked ${checked.toLocaleTimeString()}` : undefined}>
          {phase === 'offline' ? 'Offline' : 'Live'} · shared from Super Ontology
        </span>
        <button
          className="ghost"
          onClick={() => useStore.getState().setTheme(theme === 'dark' ? 'light' : 'dark')}
          title="Switch light and dark theme"
          aria-label="Toggle theme"
        >
          {theme === 'dark' ? '☀' : '☾'}
        </button>
      </header>
      <main className="main">
        {phase === 'offline' && (
          <div className="banner warning share-offline" data-testid="share-offline">
            The computer that shares this view cannot be reached right now: the app may be closed, asleep or offline. This page reconnects by itself.
          </div>
        )}
        {view === 'explore' && scope?.explore ? (
          <ExploreView />
        ) : view === 'story' && stories.some((s) => s.id === storyId) ? (
          <StoryPlayer key={storyId} inline story={stories.find((s) => s.id === storyId) as Story} />
        ) : dashboards.length ? (
          <DashboardView />
        ) : (
          <div className="empty">Nothing is shared.</div>
        )}
      </main>
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <span className="text">{t.text}</span>
            <button className="small ghost" onClick={() => useStore.getState().dismiss(t.id)} aria-label="Dismiss">
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
