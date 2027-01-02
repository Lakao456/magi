import { CSPProvider } from '@base-ui/react/csp-provider';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { TooltipProvider } from './components/ui/tooltip';
import './index.css';
import { start } from './store';

// What went wrong on the page, kept where a test run (or a person at the console) can read it: anything the page's
// content rules refused, and any error nothing caught. Nothing is sent anywhere.
const errors: string[] = [];
(window as unknown as Record<string, unknown>).__errors = errors;
const note = (text: string) => { if (errors.length < 50) errors.push(text.slice(0, 300)); };
document.addEventListener('securitypolicyviolation', (e) => note(`refused ${e.violatedDirective}: ${e.blockedURI || 'inline'}`));
window.addEventListener('error', (e) => note(`error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => note(`unhandled: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`));

void start();

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <CSPProvider disableStyleElements>
      <TooltipProvider delay={400}>
        <App />
      </TooltipProvider>
    </CSPProvider>
  </StrictMode>,
);
