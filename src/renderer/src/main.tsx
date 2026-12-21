import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { SharedApp } from './share/SharedApp';
import { installWebApi } from './share/webApi';
import './styles.css';

// The app window has the preload bridge. A browser opening a share link does not: it gets the shared view.
const shared = !('ontology' in window);
if (shared) installWebApi();

createRoot(document.getElementById('root') as HTMLElement).render(<StrictMode>{shared ? <SharedApp /> : <App />}</StrictMode>);
