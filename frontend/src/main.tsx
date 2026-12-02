import{StrictMode}from'react';
import{createRoot}from'react-dom/client';
import'./index.css';
import App from'./App';
import{initPwa}from'./pwa/pwa';
// Before React mounts: `beforeinstallprompt` can fire early and is lost if nobody is listening.
initPwa();
createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>);
