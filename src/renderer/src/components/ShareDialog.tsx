// Share: serve the project's dashboards and Explore to browsers from this computer, while the app runs.
// See docs/SHARING.md.
import { useState } from 'react';
import type { ShareMode, ShareStatus } from '@shared/api';
import type { Story } from '@shared/types';
import { useStore } from '../store';
import { Modal } from './Modal';

const NO_STORIES: Story[] = [];

const MODES: { mode: ShareMode; label: string; detail: string }[] = [
  { mode: 'local', label: 'This computer only', detail: 'To check what viewers will see. Nobody else can open the link.' },
  {
    mode: 'network',
    label: 'People on my network',
    detail: 'Devices on the same Wi-Fi or office network. On Windows, the app checks that the firewall lets them in, and offers to fix it if not.'
  },
  {
    mode: 'internet',
    label: 'People anywhere, over the internet',
    detail:
      'The app sets everything up; you need no account. No copy is stored online: viewers read from this computer through Cloudflare’s free service, and only while you share.'
  }
];

export function ShareDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const status = useStore((s) => s.share);
  return (
    <Modal title="Share" onClose={onClose} wide>
      {status?.running ? <Sharing status={status} /> : <StartSharing status={status} />}
    </Modal>
  );
}

function StartSharing({ status }: { status: ShareStatus | null }): React.JSX.Element {
  const dashboards = useStore((s) => s.project.dashboards);
  const hasData = useStore((s) => s.project.model.tables.length > 0);
  const [ids, setIds] = useState<string[]>(() => dashboards.map((d) => d.id));
  const stories = useStore((s) => s.project.stories) ?? NO_STORIES;
  const [storyIds, setStoryIds] = useState<string[]>(() => stories.map((s) => s.id));
  const [explore, setExplore] = useState(false);
  const sensitiveCount = useStore((s) => s.project.privacy?.sensitive?.length ?? 0);
  const [sensitive, setSensitive] = useState(false);
  const [mode, setMode] = useState<ShareMode>('network');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const nothing = !ids.length && !explore && !storyIds.length;
  // Someone could forward an internet link, so when it shows personal data the code starts ticked.
  const [codeChoice, setCodeChoice] = useState<boolean | null>(null);
  const code = mode !== 'local' && (codeChoice ?? (mode === 'internet' && (explore || (sensitive && sensitiveCount > 0))));
  const download = mode === 'internet' && status && !status.cloudflared;

  const start = async (): Promise<void> => {
    setStarting(true);
    setError(null);
    try {
      const s = await window.ontology.shareStart(
        mode,
        { dashboardIds: ids, storyIds, explore, sensitive: sensitive && sensitiveCount > 0 },
        useStore.getState().project,
        code
      );
      useStore.getState().setShare(s);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="col share-dialog" data-testid="share-dialog">
      <p className="muted">
        Super Ontology serves what you choose to web browsers, from this computer. Viewers can filter and explore but cannot change anything. The link works
        only while this app is open and sharing.
      </p>
      <h3>What to share</h3>
      {dashboards.map((d) => (
        <label className="opt" key={d.id}>
          <input type="checkbox" checked={ids.includes(d.id)} onChange={(e) => setIds(e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id))} />
          Dashboard: {d.name}
        </label>
      ))}
      {stories.map((s) => (
        <label className="opt" key={s.id}>
          <input
            type="checkbox"
            checked={storyIds.includes(s.id)}
            onChange={(e) => setStoryIds(e.target.checked ? [...storyIds, s.id] : storyIds.filter((x) => x !== s.id))}
            data-testid="share-story"
          />
          Story: {s.name}
        </label>
      ))}
      <label className="opt">
        <input type="checkbox" checked={explore} onChange={(e) => setExplore(e.target.checked)} data-testid="share-explore" />
        Explore (records and patterns)
      </label>
      <p className="faint">
        {explore
          ? 'Explore shows every record of every table, so viewers can see all of the project’s data.'
          : 'Viewers can only read the fields the shared dashboards and stories use.'}
      </p>
      {sensitiveCount > 0 && (
        <>
          <label className="opt">
            <input type="checkbox" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} data-testid="share-sensitive" />
            Show sensitive fields ({sensitiveCount})
          </label>
          <p className="faint">
            {sensitive
              ? 'Viewers can see the fields marked sensitive, such as names or pay. Share this link only with people allowed to see them.'
              : 'Fields marked sensitive in Trust are left out; charts that use them show a message instead.'}
          </p>
        </>
      )}
      <h3>Who can open it</h3>
      {MODES.map((m) => (
        <label className="opt share-mode" key={m.mode}>
          <input type="radio" name="share-mode" checked={mode === m.mode} onChange={() => setMode(m.mode)} data-testid={`share-mode-${m.mode}`} />
          <span>
            <b>{m.label}</b>
            <span className="faint"> {m.detail}</span>
          </span>
        </label>
      ))}
      {mode !== 'local' && (
        <>
          <label className="opt">
            <input type="checkbox" checked={code} onChange={(e) => setCodeChoice(e.target.checked)} data-testid="share-code-on" />
            Ask for an access code
          </label>
          <p className="faint">
            {code
              ? 'Viewers type a code before they see anything. You get the code with the link; send it separately, such as by phone.'
              : 'Anyone who gets the link can open it, even if someone forwards it.'}
          </p>
        </>
      )}
      {download && (
        <div className="banner info" data-testid="share-download-note">
          The first time, the app downloads Cloudflare’s free program (about 20 to 55 MB) and checks that it is the genuine file. By using it you accept
          Cloudflare’s website terms (cloudflare.com/website-terms).
        </div>
      )}
      {!hasData && <div className="banner info">This project has no data yet.</div>}
      {error && <div className="banner error">{error}</div>}
      <div className="row">
        <span className="grow" />
        <button className="primary" disabled={nothing || starting} onClick={() => void start()} data-testid="share-start">
          {starting ? 'Starting…' : 'Start sharing'}
        </button>
      </div>
    </div>
  );
}

/** What the app is doing to get the internet link, and what went wrong if it could not. */
function InternetProgress({ status }: { status: ShareStatus }): React.JSX.Element | null {
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const again = async (): Promise<void> => {
    if (!status.scope) return;
    setBusy(true);
    try {
      const st = useStore.getState();
      st.setShare(await window.ontology.shareStart('internet', status.scope, st.project, !!status.code));
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (status.tunnel === 'failed')
    return (
      <div className="banner error">
        <span className="grow">{status.error}</span>
        <button className="small" disabled={busy} onClick={() => void again()} data-testid="share-again">
          Try again
        </button>
      </div>
    );
  if (status.tunnel === 'ready')
    return status.unchecked ? (
      <div className="banner warning">This network did not let the app check the link. Open it on your phone, without Wi-Fi, before you send it.</div>
    ) : null;
  const d = status.download;
  const mb = (n: number): string => (n / 1_000_000).toFixed(0);
  return (
    <div className="banner info share-progress" role="status" data-testid="share-progress">
      <div>
        <b>{status.tunnel === 'downloading' ? 'Step 1 of 3' : status.tunnel === 'starting' ? 'Step 2 of 3' : 'Step 3 of 3'}</b>{' '}
        {status.tunnel === 'downloading' && `Getting Cloudflare’s program${d ? `: ${mb(d.done)} of ${mb(d.total)} MB` : ''}. This happens only once.`}
        {status.tunnel === 'starting' && 'Asking Cloudflare for an internet address…'}
        {status.tunnel === 'checking' &&
          'Waiting until the link works for other people. Often under a minute, but it can take 15 minutes when Cloudflare is busy. You can close this window; the app tells you when the link is ready.'}
      </div>
      {status.tunnel === 'downloading' && d && <progress value={d.done} max={d.total} aria-label="Download" />}
    </div>
  );
}

/** Windows Firewall keeps other devices out: the link would just keep loading on them. */
function FirewallWarning({ blocked }: { blocked: NonNullable<ShareStatus['firewall']>['blocked'] }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allow = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      useStore.getState().setShare(await window.ontology.shareAllowFirewall());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const kinds = blocked.map((k) => k.toLowerCase()).join(' and ');
  return (
    <div className="banner warning" data-testid="share-firewall">
      <div>
        <b>Other devices cannot open these links yet.</b> Windows Firewall does not let Super Ontology accept connections on {kinds} networks, so the link keeps
        loading on the other device and never opens.
        {blocked.includes('Public') && (
          <>
            {' '}
            This Wi-Fi is marked <b>Public</b>. If it is your home or office network, you can also mark it Private in Windows Settings → Network &amp; internet
            → Wi-Fi.
          </>
        )}
      </div>
      <div className="row">
        <button className="primary small" disabled={busy} onClick={() => void allow()} data-testid="share-firewall-allow">
          {busy ? 'Waiting for Windows…' : `Allow on ${kinds} networks`}
        </button>
        <span className="faint">Windows asks for permission. The rule only lets in connections to Super Ontology, and the links still need their secret.</span>
      </div>
      {error && <div className="error-text">{error}</div>}
    </div>
  );
}

/** "12345678" as "1234 5678", which is easier to read out. */
const showCode = (c: string): string => `${c.slice(0, 4)} ${c.slice(4)}`;

function Sharing({ status }: { status: ShareStatus }): React.JSX.Element {
  const [copied, setCopied] = useState<string | null>(null);
  const toast = useStore((s) => s.toast);
  const dashboards = useStore((s) => s.project.dashboards);
  const stories = useStore((s) => s.project.stories);
  const stop = async (): Promise<void> => useStore.getState().setShare(await window.ontology.shareStop());
  const copy = async (url: string): Promise<void> => {
    await window.ontology.copyText(url);
    setCopied(url);
  };
  const link = (label: string, url: string, testId: string): React.JSX.Element => (
    <div className="share-link" key={url}>
      <span className="faint">{label}</span>
      <input readOnly value={url} onFocus={(e) => e.target.select()} data-testid={testId} aria-label={label} />
      <button onClick={() => void copy(url)}>{copied === url ? 'Copied' : 'Copy'}</button>
      <button className="ghost" onClick={() => void window.ontology.shareOpen(url).catch((e: Error) => toast('error', e.message))}>
        Open
      </button>
    </div>
  );
  const shared = status.scope;
  const names = [
    ...dashboards.filter((d) => shared?.dashboardIds.includes(d.id)).map((d) => d.name),
    ...(stories ?? []).filter((s) => shared?.storyIds?.includes(s.id)).map((s) => s.name)
  ];
  return (
    <div className="col share-dialog" data-testid="share-running">
      <p>
        <b>Sharing</b> {[...names, ...(shared?.explore ? ['Explore'] : [])].join(', ') || 'nothing'}.{' '}
        <span className="muted">
          {status.viewers === 1 ? '1 viewer' : `${status.viewers} viewers`} in the last two minutes. Your edits reach viewers within a few seconds.
        </span>
      </p>
      {status.mode === 'internet' && (
        <>
          {status.internetUrl && link('Internet', status.internetUrl, 'share-url-internet')}
          <InternetProgress status={status} />
        </>
      )}
      {status.networkUrls.map((u, i) => link(status.networkNames?.[i] ?? (i === 0 ? 'Network' : ''), u, `share-url-network-${i}`))}
      {status.mode === 'network' && status.networkUrls.length > 1 && (
        <p className="faint">Use the link of the network the other device is on: the same Wi-Fi, or a VPN such as Tailscale that both are in.</p>
      )}
      {status.mode === 'network' && !status.networkUrls.length && (
        <div className="banner warning">This computer is not connected to a network, so only this computer can open the link.</div>
      )}
      {status.mode === 'network' && !!status.firewall?.blocked.length && <FirewallWarning blocked={status.firewall.blocked} />}
      {status.localUrl && link('This computer', status.localUrl, 'share-url-local')}
      {status.code && (
        <div className="share-link">
          <span className="faint">Access code</span>
          <input readOnly value={showCode(status.code)} onFocus={(e) => e.target.select()} data-testid="share-code" aria-label="Access code" />
          <button onClick={() => void copy(showCode(status.code ?? ''))}>{copied === showCode(status.code) ? 'Copied' : 'Copy'}</button>
          <span />
        </div>
      )}
      <p className="faint">
        {status.code
          ? 'Viewers need the link and the code. Send them separately, for example the link by email and the code by phone.'
          : 'Anyone who has the link can open it, so share it only with the people it is for.'}{' '}
        To end access, stop sharing or close the app; sharing again makes a new link.
      </p>
      <div className="row">
        <span className="grow" />
        <button className="danger" onClick={() => void stop()} data-testid="share-stop">
          Stop sharing
        </button>
      </div>
    </div>
  );
}
