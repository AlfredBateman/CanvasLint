import React from 'react';
import { createRoot } from 'react-dom/client';
import { PanelApp } from './PanelApp';
import './panel.css';

/** DevTools' theme ('dark' | 'default'); outside DevTools (a plain tab) the OS preference. */
function applyTheme(name?: string): void {
  const dark = name ? name === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
applyTheme(chrome.devtools?.panels?.themeName);
chrome.devtools?.panels?.setThemeChangeHandler?.(applyTheme);

const root = document.getElementById('root');
if (!root) throw new Error('#root element not found');

createRoot(root).render(
  <React.StrictMode>
    <PanelApp />
  </React.StrictMode>
);
