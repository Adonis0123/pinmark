import { renderBlocked } from '../../blocked/app.js';
import { interfaceLanguage } from '../../strings.js';

const root = document.querySelector('main');
if (root) renderBlocked({ root, interfaceLanguage: interfaceLanguage(chrome) });
