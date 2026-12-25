import React from 'react';
import ReactDOM from 'react-dom/client';
import { initMobileBridge } from './lib/androidBridge';
import { App } from './App';
import './styles/global.css';

initMobileBridge();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
