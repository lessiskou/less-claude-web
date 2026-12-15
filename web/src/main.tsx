import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { applyTheme, loadTheme } from './theme';
import './styles.css';

applyTheme(loadTheme());

const container = document.getElementById('root');
if (container === null) {
  throw new Error('缺少 #root 挂载点。');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
