import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import AuthGate from './components/AuthGate';
import StaffApp from './components/StaffApp';
import TradeClaim from './components/TradeClaim';
import './styles.css';
import './theme.css';

const staffMatch = window.location.pathname.match(/^\/s\/([^/]+)/);
const tradeMatch = window.location.pathname.match(/^\/trade\/([^/]+)/);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {tradeMatch ? (
      <TradeClaim token={decodeURIComponent(tradeMatch[1])} />
    ) : staffMatch ? (
      <StaffApp token={decodeURIComponent(staffMatch[1])} />
    ) : (
      <AuthGate>
        <App />
      </AuthGate>
    )}
  </React.StrictMode>,
);
