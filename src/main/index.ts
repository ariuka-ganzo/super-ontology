import { app, BrowserWindow, dialog, session } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Engine } from './engine/engine';
import { HistoryStore } from './history';
import { registerIpc } from './ipc';
import { PendingOpen, projectFromArgv } from './open-file';
import { buildMenu } from './menu';
import { ClaudeLink } from './mcp/server';
import { extensionsDir, samplesDir } from './paths';
import { ShareServer } from './share/server';

// Tests and smoke checks can isolate settings in their own folder.
if (process.env['ONTOLOGY_USER_DATA']) app.setPath('userData', process.env['ONTOLOGY_USER_DATA']);

const devUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;
let mainWindow: BrowserWindow | null = null;
let engine: Engine | null = null;
let share: ShareServer | null = null;
let claude: ClaudeLink | null = null;

/** Help > Connect to Claude Desktop: turns the connection on or off. See docs/CLAUDE-DESKTOP.md. */
async function claudeDialog(link: ClaudeLink): Promise<void> {
  const win = mainWindow ?? undefined;
  const show = (o: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> => (win ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o));
  try {
    const on = (await link.enabled('claude')) && (await link.inClient('claude'));
    if (on) {
      const r = await show({
        type: 'info',
        buttons: ['Keep connected', 'Disconnect'],
        defaultId: 0,
        cancelId: 0,
        title: 'Claude Desktop',
        message: 'Super Ontology is connected to Claude Desktop.',
        detail:
          'In Claude Desktop, ask about your data, for example "Which region sold the most last year? Show it as a chart."\n\nDisconnect removes Super Ontology from Claude Desktop\'s settings. Restart Claude Desktop afterwards.'
      });
      if (r.response === 1) {
        await link.disconnect();
        await show({ type: 'info', title: 'Claude Desktop', message: 'Disconnected.', detail: 'Quit Claude Desktop completely and open it again to finish.' });
      }
      return;
    }
    const r = await show({
      type: 'question',
      buttons: ['Connect', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      title: 'Claude Desktop',
      message: 'Let Claude Desktop control Super Ontology?',
      detail:
        "Claude will be able to see your project, read and add up its data, import files, make charts and dashboards, and take pictures of this window. Every change shows here and can be undone with Ctrl+Z.\n\nThis adds Super Ontology to Claude Desktop's settings. Only programs on this computer can reach it."
    });
    if (r.response !== 0) return;
    const files = await link.connect();
    await show({
      type: 'info',
      title: 'Claude Desktop',
      message: 'Connected. One more step: restart Claude Desktop.',
      detail: `Quit Claude Desktop completely (${process.platform === 'darwin' ? 'Claude > Quit' : 'File > Exit, or right-click its icon in the taskbar corner > Quit'}) and open it again. Super Ontology then shows in its list of connectors.\n\nSettings updated: ${files.join('\n')}`
    });
  } catch (e) {
    await show({ type: 'error', title: 'Claude Desktop', message: 'Could not connect to Claude Desktop.', detail: (e as Error).message });
  }
}

/** Help > Connect to ChatGPT: the same for the ChatGPT desktop app. See docs/CHATGPT.md. */
async function chatgptDialog(link: ClaudeLink): Promise<void> {
  const win = mainWindow ?? undefined;
  const show = (o: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> => (win ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o));
  const restart = 'In ChatGPT, open Settings > MCP servers and select Restart, or quit ChatGPT completely and open it again.';
  try {
    const on = (await link.enabled('chatgpt')) && (await link.inClient('chatgpt'));
    if (on) {
      const r = await show({
        type: 'info',
        buttons: ['Keep connected', 'Disconnect'],
        defaultId: 0,
        cancelId: 0,
        title: 'ChatGPT',
        message: 'Super Ontology is connected to ChatGPT.',
        detail: `In the ChatGPT desktop app, ask about your data, for example "Which region sold the most last year? Show it as a chart."\n\nDisconnect removes Super Ontology from ChatGPT's settings. ${restart}`
      });
      if (r.response === 1) {
        await link.disconnect('chatgpt');
        await show({ type: 'info', title: 'ChatGPT', message: 'Disconnected.', detail: restart });
      }
      return;
    }
    const r = await show({
      type: 'question',
      buttons: ['Connect', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      title: 'ChatGPT',
      message: 'Let the ChatGPT desktop app control Super Ontology?',
      detail:
        "ChatGPT will be able to see your project, read and add up its data, import files, make charts and dashboards, and take pictures of this window. Every change shows here and can be undone with Ctrl+Z. What it reads is sent to OpenAI as part of your chat.\n\nThis adds Super Ontology to ChatGPT's settings (config.toml, shared with Codex). Only programs on this computer can reach it. It works in the desktop app, not on chatgpt.com."
    });
    if (r.response !== 0) return;
    const files = await link.connect('chatgpt');
    await show({
      type: 'info',
      title: 'ChatGPT',
      message: 'Connected. One more step: restart ChatGPT.',
      detail: `${restart} Super Ontology then shows in its list of MCP servers.\n\nSettings updated: ${files.join('\n')}`
    });
  } catch (e) {
    await show({ type: 'error', title: 'ChatGPT', message: 'Could not connect to ChatGPT.', detail: (e as Error).message });
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    title: 'Super Ontology',
    backgroundColor: '#f6f7f9',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged || process.env['ONTOLOGY_DEVTOOLS'] === '1'
    }
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The window cancels closing while the project has unsaved changes. Electron shows no prompt for that, so
  // the window would simply refuse to close: ask here instead.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Close without saving', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved changes',
      message: 'Close without saving?',
      detail: 'This project has changes that are not saved. To keep them, choose Cancel, then Save (Ctrl+S).'
    });
    if (choice === 0) e.preventDefault();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  return win;
}

function lockDownSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  // The window has no network access: only the app's own files load (and the dev server during development).
  // Database connections are made by DuckDB in the main process, not by the window.
  ses.webRequest.onBeforeRequest((details, cb) => {
    const url = details.url;
    const ok =
      url.startsWith('file://') ||
      url.startsWith('devtools://') ||
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      (!!devUrl && (url.startsWith(devUrl) || url.startsWith('ws://localhost')));
    cb({ cancel: !ok });
  });
}

/** GUI apps on Windows have no console, so the smoke result can also go to a file. */
function report(line: string): void {
  process.stdout.write(line);
  const out = process.env['ONTOLOGY_SMOKE_OUT'];
  if (out) writeFileSync(out, line);
}

/** `--smoke-test`: load DuckDB, import the bundled sample, run a query, print the result and exit. */
async function smokeTest(): Promise<void> {
  try {
    const e = await Engine.create({ extensionsDir: extensionsDir() });
    const r = await e.importTable('smoke', { path: join(samplesDir(), 'orders.csv'), format: 'csv' });
    const rows = await e.unsafeRawForTests('SELECT COUNT(*), version() FROM t_smoke');
    // Loading the database connectors checks that they were packaged and that their signatures are valid.
    const connectors = await e.connector.selfTest();
    e.close();
    report(
      `ONTOLOGY_SMOKE_OK rows=${r.rowCount} count=${rows[0][0]} duckdb=${rows[0][1]} connectors=${connectors} packaged=${app.isPackaged} resources=${process.resourcesPath}\n`
    );
    app.exit(0);
  } catch (err) {
    report(`ONTOLOGY_SMOKE_FAIL ${(err as Error).stack ?? err}\n`);
    app.exit(1);
  }
}

/** Project files opened from the OS wait here until the renderer is ready for them. */
const pendingOpen = new PendingOpen((path) => {
  if (!mainWindow || mainWindow.webContents.isLoading()) return false;
  mainWindow.webContents.send('open-path', path);
  return true;
});

function showWindow(): void {
  if (!engine) return; // Not ready yet: the window is created once the engine starts.
  if (!mainWindow) {
    pendingOpen.reset();
    mainWindow = createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

if (process.argv.includes('--smoke-test')) {
  app.whenReady().then(smokeTest);
} else if (!app.requestSingleInstanceLock()) {
  // Another instance is running. It receives our arguments through 'second-instance'.
  app.quit();
} else {
  const fromArgs = projectFromArgv(process.argv, process.cwd());
  if (fromArgs) pendingOpen.request(fromArgs);

  app.on('second-instance', (_e, argv, workingDirectory) => {
    const path = projectFromArgv(argv, workingDirectory);
    if (path) pendingOpen.request(path);
    showWindow();
  });
  // macOS delivers opened files as events, possibly before the app is ready.
  app.on('open-file', (e, path) => {
    e.preventDefault();
    pendingOpen.request(path);
    showWindow();
  });

  app.whenReady().then(async () => {
    lockDownSession();
    engine = await Engine.create({ extensionsDir: extensionsDir() });
    const shareServer = new ShareServer({
      engine,
      rendererDir: join(__dirname, '../renderer'),
      toolsDir: join(app.getPath('userData'), 'tools'),
      onChange: () => mainWindow?.webContents.send('share-status', shareServer.status())
    });
    share = shareServer;
    registerIpc(
      engine,
      () => mainWindow,
      () => pendingOpen.take(),
      shareServer,
      new HistoryStore(join(app.getPath('userData'), 'history'))
    );
    const link = new ClaudeLink(app.getPath('userData'), () => mainWindow, showWindow);
    claude = link;
    buildMenu(
      () => mainWindow,
      !app.isPackaged,
      () => void claudeDialog(link),
      () => void chatgptDialog(link)
    );
    mainWindow = createWindow();
    // Tests turn the connection on without touching Claude Desktop's settings.
    const startLink = process.env['ONTOLOGY_CLAUDE'] === '1' ? link.start() : link.startIfEnabled();
    startLink.catch((e: Error) => console.error(`Claude connection: ${e.message}`));
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) showWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('will-quit', () => {
    // Links end with the app, and cloudflared must not outlive it.
    void share?.stop();
    void claude?.stop();
    engine?.close();
  });
}
