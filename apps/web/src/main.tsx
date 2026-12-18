import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const base = import.meta.env.BASE_URL;
    void navigator.serviceWorker
        .register(base + 'sw.js', { scope: base, updateViaCache: 'none' })
        .catch(() => console.warn('Offline mode is unavailable in this browser.'));
}
