import React, { useState, useEffect, lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import SummaryWindow from './components/SummaryWindow.tsx'
import { AudioPlayerProvider } from './contexts/AudioPlayerContext.tsx'
import MiniPlayer from './components/MiniPlayer.tsx'
import './index.css'

const DriveMode = lazy(() => import('./components/DriveMode.tsx'));

// Simple hash-based routing
function RootComponent() {
    const [hash, setHash] = useState(window.location.hash);

    useEffect(() => {
        const handleHashChange = () => {
            console.log('Hash changed to:', window.location.hash);
            setHash(window.location.hash);
        };

        window.addEventListener('hashchange', handleHashChange);
        console.log('Initial hash:', hash);

        return () => window.removeEventListener('hashchange', handleHashChange);
    }, []);

    // Check if hash starts with #/summary (to handle #/summary/article-id)
    if (hash.startsWith('#/summary')) {
        console.log('Rendering SummaryWindow for hash:', hash);
        return <SummaryWindow />;
    }

    console.log('Rendering App');
    return (
        <AudioPlayerProvider>
            <App />
            <MiniPlayer />
            <Suspense fallback={null}>
                <DriveMode />
            </Suspense>
        </AudioPlayerProvider>
    );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <RootComponent />
    </React.StrictMode>,
)

