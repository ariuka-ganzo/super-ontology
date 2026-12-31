// While the project is shared, sends the owner's changes to the share server: the project a moment
// after each edit, and a signal whenever a table's data changes, so viewers stay current.
import type { ShareStatus } from '@shared/api';
import { useStore } from './store';

const DEBOUNCE_MS = 700;
const ENDED = 'Sharing stopped because another project was opened. Share again to make a link for it.';

function setStatus(status: ShareStatus): void {
  const st = useStore.getState();
  if (st.share?.running && !status.running && status.ended) st.toast('info', status.ended);
  // Cloudflare can take minutes to set an address up, so the owner may be doing something else by now.
  const was = st.share?.tunnel;
  if (st.share?.running && status.running && was && was !== status.tunnel) {
    if (status.tunnel === 'ready') st.toast('info', 'Your internet link is ready. Open Share to copy it.');
    if (status.tunnel === 'failed') st.toast('error', status.error ?? 'The internet link stopped.');
  }
  st.setShare(status);
}

export function startShareSync(): () => void {
  const offStatus = window.ontology.onShareStatus(setStatus);
  void window.ontology
    .shareStatus()
    .then(setStatus)
    .catch(() => {});
  let timer: ReturnType<typeof setTimeout> | null = null;
  const offStore = useStore.subscribe((s, prev) => {
    if (!s.share?.running) return;
    // A link is for the project it was made for. Opening a file ends it in the main process; a new project ends it here.
    if (s.loads !== prev.loads) {
      if (timer) clearTimeout(timer);
      timer = null;
      void window.ontology.shareStop().then((status) => {
        useStore.getState().setShare(status);
        useStore.getState().toast('info', ENDED);
      });
      return;
    }
    if (s.project !== prev.project) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const st = useStore.getState();
        if (st.share?.running) void window.ontology.shareProject(st.project).catch(() => {});
      }, DEBOUNCE_MS);
    }
    if (s.dataVersion !== prev.dataVersion) void window.ontology.shareData().catch(() => {});
  });
  return () => {
    offStatus();
    offStore();
    if (timer) clearTimeout(timer);
  };
}
