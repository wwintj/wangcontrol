import React from 'react';
import ReactDOM from 'react-dom/client';
import { initAndroidBridge } from './lib/androidBridge';
import { App } from './App';
import './styles/global.css';

initAndroidBridge();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
