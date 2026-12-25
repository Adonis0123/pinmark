import type { ConfigField, PluginMeta, PluginSetting } from '@ua/plugins-builtin';
import { isChoice, isPluginEnabled, parseConfig } from '@ua/plugins-builtin';
import type { Strings as LayerStrings } from '@ua/ui';
import { stringsFor as layerStringsFor } from '@ua/ui';
import { repairSettings } from '../repair-settings.js';
import type { Settings, SettingsChange, SettingsStore } from '../settings.js';
import { carriesAnnotations, HISTORY, outputRoles } from '../settings.js';
import type { LanguageOption, Strings } from '../strings.js';
import { stringsFor } from '../strings.js';

const WEBHOOK = 'webhook-multipart';
const DOM = 'dom-hybrid-enricher';

/** Fields that have a place of their own at the top of the page. */
const UP_FRONT: Readonly<Record<string, string>> = { [WEBHOOK]: 'url', [DOM]: 'sourceLocation' };

type Child = Node | string;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

type FieldView = {
  node: HTMLElement;
  control: HTMLInputElement | HTMLSelectElement;
  read(): unknown;
  show(value: unknown): void;
  /** Whether the control shows exactly this value, and as something that is valid. */
  shows(value: unknown): boolean;
  isInvalid(): boolean;
  setHint(text: string): void;
  setError(message: string | undefined): void;
};

function createField(id: string, field: ConfigField): FieldView {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  let control: HTMLInputElement | HTMLSelectElement;
  if (isChoice(field)) {
    const options = field.enum.map((option, i) =>
      h('option', { value: option }, field.enumTitles[i] ?? option),
    );
    control = h('select', {}, ...options);
  } else if (field.type === 'boolean') {
    control = h('input', { type: 'checkbox' });
  } else {
    // Not type="number" or "url": those hide what was typed when it is not valid.
    const inputmode = field.type === 'integer' ? 'numeric' : field.format ? 'url' : 'text';
    control = h('input', { type: 'text', inputmode, autocomplete: 'off', spellcheck: 'false' });
  }
  control.id = id;
  control.setAttribute('aria-describedby', `${hintId} ${errorId}`);

  const label = h('label', { for: id }, field.title);
  const hint = h('p', { id: hintId, class: 'hint' });
  const error = h('p', { id: errorId, class: 'error', role: 'alert' });
  error.hidden = true;
  const setHint = (text: string) => {
    hint.textContent = text;
    hint.hidden = text === '';
  };
  setHint(field.description ?? '');
  const isCheckbox = field.type === 'boolean';
  const row = h('div', { class: 'row' }, ...(isCheckbox ? [control, label] : [label, control]));

  let isTyping = false;
  control.addEventListener('input', () => (isTyping = true));
  for (const type of ['change', 'blur']) control.addEventListener(type, () => (isTyping = false));
  const isInvalid = () => control.hasAttribute('aria-invalid');
  const read = () => {
    if (field.type === 'boolean') return (control as HTMLInputElement).checked;
    if (field.type !== 'integer') return control.value;
    const typed = control.value.trim();
    return /^-?\d+$/.test(typed) ? Number(typed) : typed;
  };

  return {
    node: h('div', { class: 'field' }, row, hint, error),
    control,
    read,
    shows: (value) => !isInvalid() && read() === value,
    isInvalid,
    show(value) {
      // Neither what still has to be corrected nor what is being typed may vanish.
      if (isTyping || isInvalid()) return;
      if (field.type === 'boolean') (control as HTMLInputElement).checked = value === true;
      else control.value = String(value);
    },
    setHint,
    setError(message) {
      // Written only when it changes, or it would be read out again.
      if (error.textContent !== (message ?? '')) error.textContent = message ?? '';
      error.hidden = message === undefined;
      if (message === undefined) control.removeAttribute('aria-invalid');
      else control.setAttribute('aria-invalid', 'true');
    },
  };
}

const intro = ({ heading, how, scope, practice }: Strings['options']['intro'], menu: string) =>
  h(
    'section',
    { class: 'intro' },
    h('h2', {}, heading),
    h('p', {}, how(menu)),
    h('p', {}, scope),
    h('p', {}, h('a', { href: '/welcome.html' }, practice)),
  );

type View = {
  node: HTMLElement;
  sync(settings: Settings): void;
  /** False while something else than what these settings say, or nothing valid, is shown. */
  isInStep(settings: Settings): boolean;
};
type Apply = (change: SettingsChange) => void;
type ConfigView = View & { field: FieldView };
/** A destination, with the settings that the user saw when choosing it. */
type Choice = { plugin: PluginMeta; shown: Settings };
/** `choice` is set when the change is the choice of a destination. */
type Pending = { change: SettingsChange; choice?: Choice };

const settingOf = ({ plugins }: Settings, id: string): PluginSetting | undefined =>
  Object.hasOwn(plugins, id) ? plugins[id] : undefined;
const configOf = (plugin: PluginMeta, settings: Settings) =>
  parseConfig(plugin.configSchema, settingOf(settings, plugin.id)?.config).config;
/** Whether everything the plugin needs is filled in, no matter if it is on. */
const isConfigured = ({ id, configSchema }: PluginMeta, settings: Settings) => {
  const { errors } = parseConfig(configSchema, settingOf(settings, id)?.config, {
    enforceRequired: true,
  });
  return Object.keys(errors).length === 0;
};

/** Values without a control on the page survive, and defaults are not written down. */
const withSetting =
  (id: string, { enabled, config }: PluginSetting): SettingsChange =>
  (latest) => {
    const old = settingOf(latest, id);
    const setting: PluginSetting = {
      ...old,
      ...(enabled !== undefined && { enabled }),
      ...(config && { config: { ...old?.config, ...config } }),
    };
    return { ...latest, plugins: { ...latest.plugins, [id]: setting } };
  };

/** Another page may have changed or removed the address in the meantime. */
const isAsShown = ({ plugin, shown }: Choice, latest: Settings) => {
  const seen = configOf(plugin, shown);
  const isSame = Object.entries(configOf(plugin, latest)).every(([k, v]) => seen[k] === v);
  return isSame && isConfigured(plugin, latest);
};

/**
 * Takes the choice only while `isAsShown`. Whether it was taken has to be asked the same way: the
 * destination may apply anyway, chosen on another page and set differently.
 */
const withSendTo =
  (choice: Choice): SettingsChange =>
  (latest) => {
    if (!isAsShown(choice, latest)) return latest;
    const { plugin } = choice;
    const isOn = isPluginEnabled(plugin, settingOf(latest, plugin.id));
    const next = isOn ? latest : withSetting(plugin.id, { enabled: true })(latest);
    return { ...next, sendTo: plugin.id };
  };

/** The address is the switch: without one, nothing of the webhook stays behind. */
const withWebhook =
  (url: string): SettingsChange =>
  (latest) => {
    const next = withSetting(WEBHOOK, { enabled: url !== '', config: { url } })(latest);
    if (url !== '' || next.sendTo !== WEBHOOK) return next;
    const { sendTo: _gone, ...rest } = next;
    return rest;
  };

/** One field of a plugin. Values that are not valid are explained and never stored. */
function configView(
  { catalog }: Strings,
  plugin: PluginMeta,
  name: string,
  { apply, refuse }: { apply(value: unknown): void; refuse(problem: string): string },
  valueOf = (settings: Settings): unknown => configOf(plugin, settings)[name],
): ConfigView {
  const schema = plugin.configSchema.properties[name]!;
  const field = createField(`${plugin.id}-${name}`, {
    ...schema,
    ...catalog.field(plugin.id, name),
  });
  let stored: unknown;
  let isRefusing = false;
  field.control.addEventListener('change', () => {
    const typed = field.read();
    const { config, errors } = parseConfig(
      { type: 'object', properties: { [name]: schema } },
      { [name]: typed },
    );
    const said = errors[name];
    const problem = said === undefined ? undefined : catalog.problem(schema, typed, said);
    field.setError(problem);
    if (problem === undefined) return apply(config[name]);
    isRefusing = true;
    field.setError(refuse(problem));
    isRefusing = false;
  });
  return {
    node: field.node,
    field,
    isInStep: (settings) => field.shows(valueOf(settings)),
    sync(settings) {
      const value = valueOf(settings);
      // Another page has set a value since. It counts now, so it has to be seen here as well.
      if (field.isInvalid() && !isRefusing && value !== stored) field.setError(undefined);
      stored = value;
      field.show(value);
    },
  };
}

/** `configView` in the language of the page. */
type MakeConfigView = (
  ...args: Parameters<typeof configView> extends [Strings, ...infer Rest] ? Rest : never
) => ConfigView;

/** The output that annotations go to by default, chosen or not. */
const destinationOf = (outputs: readonly PluginMeta[], settings: Settings) => {
  const running = outputs.filter(
    (plugin) =>
      isConfigured(plugin, settings) && isPluginEnabled(plugin, settingOf(settings, plugin.id)),
  );
  return outputRoles(running.map(({ id }) => id), settings.sendTo).send;
};

/**
 * Offers a destination only while this page shows all of its settings the way they apply. Otherwise
 * the user would choose, say, an address that is not the one on the screen.
 */
function sendView(
  { options: { send: words }, catalog }: Strings,
  layer: LayerStrings,
  outputs: readonly PluginMeta[],
  fieldsOf: (id: string) => ReadonlyMap<string, ConfigView>,
  choose: (plugin: PluginMeta) => void,
): View & { refuse(choice: Choice, applied: Settings): void; own(change: SettingsChange): void } {
  const field = createField('send-to', {
    type: 'string',
    title: words.title,
    default: '',
    enum: outputs.map(({ id }) => id),
    enumTitles: outputs.map((plugin) => catalog.plugin(plugin).label),
  });
  const select = field.control as HTMLSelectElement;
  let latest: Settings | undefined;
  /**
   * The choice that was not taken. `shown` and `instead` go on as this page alone would have them:
   * what the user saw when choosing and what applied instead, each with every change made here
   * since. `hasApplied` when the refused one applied all the same, chosen on another page.
   */
  let refused: (Choice & { instead: Settings; hasApplied: boolean }) | undefined;
  /** What to do before this one can be chosen. */
  const missing = (plugin: PluginMeta, settings: Settings): string | undefined => {
    const wrong = [...fieldsOf(plugin.id)].filter(([, view]) => !view.isInStep(settings));
    if (!isConfigured(plugin, settings) || wrong.some(([name]) => name === UP_FRONT[plugin.id])) {
      return words.needsAddress;
    }
    return wrong.length > 0 ? words.needsAdvanced : undefined;
  };
  select.addEventListener('change', () => {
    const plugin = outputs.find(({ id }) => id === select.value);
    if (!plugin || !latest || missing(plugin, latest) !== undefined) return;
    // Chosen with the settings as they are now, so the earlier choice does not count any more.
    refused = undefined;
    choose(plugin);
  });
  const shownBy = (settings: Settings) => destinationOf(outputs, settings) ?? '';
  return {
    node: field.node,
    isInStep: (settings) => field.shows(shownBy(settings)),
    refuse(choice, applied) {
      refused = { ...choice, instead: applied, hasApplied: shownBy(applied) === choice.plugin.id };
    },
    own(change) {
      if (!refused) return;
      // Changes set values, so one that `instead` has got already does no harm.
      refused = { ...refused, shown: change(refused.shown), instead: change(refused.instead) };
      // Made unusable here: the user has given the choice up.
      if (!isConfigured(refused.plugin, refused.shown)) refused = undefined;
    },
    sync(settings) {
      latest = settings;
      for (const [i, plugin] of outputs.entries()) {
        const option = select.options[i]!;
        const reason = missing(plugin, settings);
        const { label } = catalog.plugin(plugin);
        option.disabled = reason !== undefined;
        option.textContent = reason === undefined ? label : words.unavailable(label, reason);
      }
      // What applies is shown in any case, even when it could not be chosen here right now.
      const chosen = shownBy(settings);
      select.value = chosen;
      // The refused one may apply all the same, chosen on another page. That has to be said for as
      // long as any of its settings is one that the user has neither seen when choosing nor set
      // here: what else is changed in the meantime, here or there, does not make it known.
      const isTheSame = refused?.plugin.id === chosen;
      // Another one applies. What was done here may have put it there, which leaves the choice as
      // refused as before, while the choice of another page ends it. Unless the refused one had
      // applied, which looks as if the choice was taken: then nothing but this says otherwise, so
      // it is kept, in silence, for the time that the refused one applies again.
      const isInstead = refused && !refused.hasApplied && shownBy(refused.instead) === chosen;
      const isOver =
        refused &&
        (isTheSame ? isAsShown(refused, settings) : !isInstead && !refused.hasApplied);
      if (isOver) refused = undefined;
      const say = isTheSame ? words.changed : words.refused;
      field.setError(
        refused && (isTheSame || isInstead) ? say(catalog.plugin(refused.plugin).label) : undefined,
      );
      const applies = outputs.find(({ id }) => id === chosen);
      const description = applies && catalog.plugin(applies).description;
      if (!description) return field.setHint(words.none);
      const effect = chosen === WEBHOOK ? words.toWebhook(layer) : words.toChat;
      field.setHint(words.hint(description, effect));
    },
  };
}

/** What is left of a plugin after `UP_FRONT`. Undefined when that is nothing. */
function advancedView(
  { options: words, catalog }: Strings,
  plugin: PluginMeta,
  apply: Apply,
  configField: MakeConfigView,
): View | undefined {
  const { id, kind } = plugin;
  const { label, description } = catalog.plugin(plugin);
  const fields = Object.keys(plugin.configSchema.properties)
    .filter((name) => name !== UP_FRONT[id])
    .map((name) =>
      configField(plugin, name, {
        apply: (value) => apply(withSetting(id, { config: { [name]: value } })),
        refuse: words.notSaved,
      }),
    );
  const details = h('div', { class: 'fields' }, ...fields.map(({ node }) => node));
  const areInStep = (settings: Settings) => fields.every((view) => view.isInStep(settings));
  const syncFields = (settings: Settings, areHidden: boolean) => {
    for (const view of fields) {
      // Nobody could correct it there.
      if (areHidden) view.field.setError(undefined);
      view.sync(settings);
    }
  };
  // An output needs no switch: it does nothing until it is chosen.
  if (kind === 'output') {
    if (fields.length === 0) return undefined;
    const node = h('li', { class: 'plugin' }, h('p', { class: 'name' }, label), details);
    return {
      node,
      isInStep: areInStep,
      sync(settings) {
        node.hidden = !isConfigured(plugin, settings);
        syncFields(settings, node.hidden);
      },
    };
  }
  const toggle = h('input', { type: 'checkbox', id: `plugin-${id}` });
  toggle.addEventListener('change', () => apply(withSetting(id, { enabled: toggle.checked })));
  const isOn = (settings: Settings) => isPluginEnabled(plugin, settingOf(settings, id));
  return {
    node: h(
      'li',
      { class: 'plugin' },
      h('div', { class: 'row' }, toggle, h('label', { for: toggle.id }, label)),
      h('p', { class: 'hint' }, description),
      ...(fields.length > 0 ? [details] : []),
    ),
    isInStep: (settings) => toggle.checked === isOn(settings) && areInStep(settings),
    sync(settings) {
      toggle.checked = isOn(settings);
      details.hidden = !toggle.checked;
      syncFields(settings, details.hidden);
    },
  };
}

/** Long enough to read. */
const SAVED_MS = 4000;

export type OptionsDeps = {
  root: HTMLElement;
  catalog: readonly PluginMeta[];
  settings: SettingsStore;
  /** What the page speaks, and which names of layer buttons it gives. Default: `auto`. */
  language?: LanguageOption;
  /** What the menu of the page speaks, which is the language of the manifest. */
  menuLanguage: LanguageOption;
};

/** Renders the settings page. Resolves when the settings, or the reason they are missing, show. */
export async function renderOptions(deps: OptionsDeps): Promise<void> {
  const { root, catalog, settings } = deps;
  const strings = stringsFor(deps.language);
  const { options: words } = strings;
  document.documentElement.lang = strings.locale;
  document.title = words.title;
  const loading = h('p', { role: 'status', class: 'state' }, words.loading);
  const { menu } = stringsFor(deps.menuLanguage).action;
  root.replaceChildren(h('h1', {}, words.title), intro(words.intro, menu), loading);

  const repaired = (raw: Settings) => repairSettings(raw, catalog);
  let stored: Settings;
  try {
    stored = repaired(await settings.load());
  } catch {
    const retry = h('button', { type: 'button' }, words.reload);
    retry.addEventListener('click', () => void renderOptions(deps));
    loading.replaceWith(
      h('div', { role: 'alert', class: 'state is-error' }, words.loadFailed, retry),
    );
    return;
  }

  // The extension takes its own screenshots, so there is nothing to decide about capturing. And
  // nothing shows the history yet, so nobody is asked to keep one. What is stored about it stays,
  // but the canvas does not go by it: see `withoutHistory`.
  const shown = catalog.filter(
    ({ id, supports, status, required, kind }) =>
      supports.includes('extension') &&
      status === 'ready' &&
      !required &&
      kind !== 'capture' &&
      id !== HISTORY,
  );
  if (shown.length === 0) {
    loading.replaceWith(h('p', { class: 'state' }, words.empty));
    return;
  }

  const views: View[] = [];
  /** Changes that are not stored yet, oldest first. */
  const pending: Pending[] = [];
  /** What applies as soon as the changes of this page are stored. They are stored all at once. */
  const current = () => pending.reduce((latest, { change }) => change(latest), stored);
  function sync(): void {
    const settings = current();
    for (const view of views) view.sync(settings);
  }
  const fields = new Map<string, Map<string, ConfigView>>();
  const configField: MakeConfigView = (plugin, name, ...rest) => {
    const view = configView(strings, plugin, name, ...rest);
    fields.set(plugin.id, (fields.get(plugin.id) ?? new Map()).set(name, view));
    return view;
  };

  const status = h('p', { role: 'status', class: 'status' });
  const retry = h('button', { type: 'button' }, words.status.retry);
  retry.addEventListener('click', () => save());
  /** Runs that have not ended. */
  let writes = 0;
  /** The last write did not work, and its changes are still pending. */
  let hasFailed = false;
  let isTyping = false;
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  /** Since the last write, something on this page was said not to be saved. */
  let hasRest = false;
  /** Worked out from the state, so that one kind of news cannot hide another. */
  function showStatus(): void {
    const text = () => {
      if (writes > 0) return words.status.saving;
      if (hasFailed) return words.status.failed;
      if (isTyping) return words.status.typing;
      if (savedTimer === undefined) return '';
      const isAllSaved = views.every((view) => view.isInStep(stored));
      hasRest ||= !isAllSaved;
      if (!isAllSaved) return words.status.partly;
      // What another page settled since was not saved by this one, so the notice just ends.
      return hasRest ? '' : words.status.saved;
    };
    const isError = writes === 0 && hasFailed;
    status.classList.toggle('is-error', isError);
    // Written only when it changes: the retry button must keep the focus.
    if (status.firstChild?.textContent === text()) return;
    status.replaceChildren(text(), ...(isError ? [retry] : []));
  }

  let queue = Promise.resolve();
  /** One write at a time. Each takes along everything that is pending by then. */
  function save(): void {
    writes++;
    clearTimeout(savedTimer);
    savedTimer = undefined;
    showStatus();
    queue = queue.then(async () => {
      const batch = [...pending];
      try {
        if (batch.length > 0) {
          /** The place of the refused choice in the batch. */
          const outcome: { refused?: number } = {};
          const write: SettingsChange = (latest) =>
            batch.reduce((from, { change, choice }, i) => {
              // Of several choices the last one counts.
              if (choice && isAsShown(choice, from)) delete outcome.refused;
              else if (choice) outcome.refused = i;
              return change(from);
            }, repaired(latest));
          stored = repaired(await settings.update(write));
          const at = outcome.refused;
          const refused = at === undefined ? undefined : batch[at]?.choice;
          // What was changed here after choosing, stored by now or not, is known to the user.
          const since = at === undefined ? [] : pending.slice(at + 1);
          pending.splice(0, batch.length);
          hasFailed = false;
          // A choice that is still waiting counts instead, the same as within one write.
          if (refused && !since.some(({ choice }) => choice)) {
            send.refuse(refused, stored);
            for (const { change } of since) send.own(change);
          }
        }
        clearTimeout(savedTimer);
        savedTimer = setTimeout(() => {
          savedTimer = undefined;
          showStatus();
        }, SAVED_MS);
      } catch {
        hasFailed = true;
      }
      writes--;
      sync();
      // A choice that was not taken counts even while another notice hides this one.
      hasRest = !send.isInStep(stored);
      showStatus();
    });
  }
  const add = (entry: Pending) => {
    pending.push(entry);
    send.own(entry.change);
    sync();
    save();
  };
  const apply: Apply = (change) => add({ change });

  const outputs = shown.filter(({ id, kind }) => kind === 'output' && carriesAnnotations(id));
  const send = sendView(
    strings,
    layerStringsFor(strings.language),
    outputs,
    (id) => fields.get(id) ?? new Map(),
    (plugin) => {
      const choice = { plugin, shown: current() };
      add({ change: withSendTo(choice), choice });
    },
  );
  const upFront: View[] = [];
  const webhook = shown.find(({ id }) => id === WEBHOOK);
  if (webhook) {
    const view = configField(webhook, 'url', {
      apply: (value) => apply(withWebhook(String(value))),
      // The old address has left the page, so nothing may be sent there any more.
      refuse: (problem) => {
        apply(withWebhook(''));
        return words.webhook.refused(problem);
      },
    });
    const { description } = {
      ...webhook.configSchema.properties.url!,
      ...strings.catalog.field(WEBHOOK, 'url'),
    };
    view.field.setHint(words.webhook.hint(description ?? ''));
    upFront.push(view);
  }
  const dom = shown.find(({ id }) => id === DOM);
  if (dom) {
    const locate = (value: unknown) =>
      withSetting(DOM, { ...(value === true && { enabled: true }), config: { sourceLocation: value } });
    upFront.push(
      configField(
        dom,
        'sourceLocation',
        { apply: (value) => apply(locate(value)), refuse: (problem) => problem },
        (from) => isPluginEnabled(dom, settingOf(from, DOM)) && configOf(dom, from).sourceLocation,
      ),
    );
  }
  const advanced = shown.flatMap(
    (plugin) => advancedView(strings, plugin, apply, configField) ?? [],
  );
  // The destinations depend on what the fields show, so they come last.
  views.push(...upFront, ...advanced, send);

  const page = h(
    'div',
    { class: 'settings' },
    h('h2', {}, words.after),
    h(
      'div',
      { class: 'card' },
      ...(outputs.length > 0 ? [send.node] : []),
      ...upFront.map(({ node }) => node),
    ),
    h(
      'details',
      {},
      h('summary', {}, words.advanced),
      h('ul', { class: 'card' }, ...advanced.map(({ node }) => node)),
    ),
  );
  page.addEventListener('input', ({ target }) => {
    isTyping = target instanceof HTMLInputElement && target.type === 'text';
    if (isTyping) send.sync(current());
    showStatus();
  });
  const stopTyping = () => {
    isTyping = false;
    sync();
    showStatus();
  };
  page.addEventListener('change', stopTyping);
  page.addEventListener('focusout', stopTyping);
  // What a notification says may be late, and older than what is stored by now. So it only makes
  // this page read: one read each, after the writes that wait, so that nothing older comes later.
  settings.onChange(() => {
    queue = queue.then(async () => {
      try {
        stored = repaired(await settings.load());
      } catch {
        return;
      }
      sync();
      showStatus();
    });
  });
  sync();
  loading.replaceWith(page, status);
}
