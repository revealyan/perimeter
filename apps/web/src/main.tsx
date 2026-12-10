// Стили — по порядку: шрифты, токены (тема и палитры), иконки, компоненты окна, страницы, правки приложения.
import './styles/base.css';
import './styles/tokens.css';
import './styles/icons.css';
import './styles/glass.css';
import './styles/pages.css';
import './styles/app.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
