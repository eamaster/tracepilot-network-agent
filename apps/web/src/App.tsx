import React from 'react';
import { HashRouter, Routes, Route } from 'react-router-dom';
import { ChatPanel } from './components/ChatPanel';

export function App() {
    return (
        <HashRouter>
            <Routes>
                <Route path="/" element={<ChatPanel />} />
            </Routes>
        </HashRouter>
    );
}
