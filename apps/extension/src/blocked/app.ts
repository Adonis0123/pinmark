import type { LanguageOption } from '../strings.js';
import { stringsFor } from '../strings.js';

export type BlockedDeps = {
  root: HTMLElement;
  /** Default: `auto`. */
  language?: LanguageOption;
  /** What the browser's own interface speaks, where the switch for files is. */
  interfaceLanguage: LanguageOption;
};

/** The popup that explains why the click on the icon opened nothing. */
export function renderBlocked({ root, language, interfaceLanguage }: BlockedDeps): void {
  const { locale, blocked: words } = stringsFor(language);
  document.documentElement.lang = locale;
  document.title = words.title;

  const paragraph = (text: string) => {
    const element = document.createElement('p');
    element.textContent = text;
    return element;
  };
  const title = document.createElement('h1');
  title.textContent = words.title;
  const next = document.createElement('p');
  const strong = document.createElement('strong');
  strong.textContent = words.next;
  next.append(strong);
  const files = paragraph(words.files(stringsFor(interfaceLanguage).browser.fileAccess));
  files.className = 'hint';
  const practice = document.createElement('a');
  practice.href = '/welcome.html';
  practice.target = '_blank';
  practice.textContent = words.practice;
  root.replaceChildren(title, paragraph(words.why), next, files, practice);
}
