import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openCanvasPage } from './harness';
import type { Page } from '@playwright/test';

/** Four frames; the first leaks a save() (an L003 error) and has 4 commands, the others have 3. */
function drawScene(page: Page) {
  return page.evaluate(async () => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    for (let i = 0; i < 4; i++) {
      if (i === 0) ctx.save();
      for (let k = 0; k < 3; k++) ctx.fillRect(k * 10, i * 10, 8, 8);
      await new Promise(requestAnimationFrame);
    }
  });
}

async function setup(context: Parameters<typeof openCanvasPage>[0], baseUrl: string, openPanel: (id: number, t?: 'dark' | 'default') => Promise<Page>, tabId: (p: Page) => Promise<number>, theme: 'dark' | 'default' = 'dark') {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page), theme);
  await panel.setViewportSize({ width: 1280, height: 720 });
  await drawScene(page);
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0004 frm');
  return { page, panel };
}

// ─── Contrast (WCAG 2.x relative luminance) ──────────────────────────────────

type RGB = [number, number, number];
const hex = (h: string): RGB => { const n = parseInt(h.length === 4 ? h.slice(1).replace(/./g, '$&$&') : h.slice(1), 16); // the build minifies #ffffff to #fff
   return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const mix = (a: RGB, b: RGB, pctA: number): RGB => a.map((v, i) => v * pctA + b[i] * (1 - pctA)) as RGB;
const lum = (c: RGB) => { const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: RGB, b: RGB) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const rgb = (css: string): RGB => css.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number) as RGB;

// ─── Keyboard ────────────────────────────────────────────────────────────────

test('shortcuts: ←/→ command, Shift+←/→ frame, Home/End, Space; none fires while typing', async ({ context, baseUrl, openPanel, tabId }) => {
  const { panel } = await setup(context, baseUrl, openPanel, tabId);
  const slider = panel.getByLabel('Timeline frame');
  const at = (text: string) => expect(slider).toHaveAttribute('aria-valuetext', text);
  await at('frame 4 (live), command 3');
  await expect(panel.getByRole('contentinfo', { name: 'Keyboard shortcuts' })).toBeVisible(); // the hint

  await panel.keyboard.press('ArrowLeft');
  await at('frame 4, command 2');
  await panel.keyboard.press('ArrowLeft');
  await panel.keyboard.press('ArrowLeft'); // stops at the first command
  await at('frame 4, command 1');
  await panel.keyboard.press('ArrowRight');
  await at('frame 4, command 2');

  await panel.keyboard.press('Shift+ArrowLeft'); // a frame back; the command cursor resets to the whole frame
  await at('frame 3, command 3');
  await panel.keyboard.press('Home');
  await at('frame 1, command 4');
  await panel.keyboard.press('Shift+ArrowRight');
  await at('frame 2, command 3');
  await panel.keyboard.press('End');
  await at('frame 4 (live), command 3');

  // Space pauses and resumes capture
  await panel.keyboard.press('Space');
  await expect(panel.getByRole('button', { name: 'Start recording' })).toBeVisible();
  await panel.keyboard.press('Space');
  await expect(panel.getByRole('button', { name: 'Pause recording' })).toBeVisible();

  // On a focused button Space belongs to the button: one toggle, not two.
  await panel.getByRole('button', { name: 'Pause recording' }).focus();
  await panel.keyboard.press('Space');
  await panel.waitForTimeout(300);
  await expect(panel.getByRole('button', { name: 'Start recording' })).toBeVisible();
  await panel.getByRole('button', { name: 'Start recording' }).click();

  // Typing: a text field gets its keys.
  await panel.evaluate(() => { const i = document.createElement('input'); i.id = 'probe'; document.body.append(i); i.focus(); });
  await panel.keyboard.type('a b');
  await panel.keyboard.press('ArrowLeft');
  await panel.keyboard.press('Shift+ArrowLeft');
  await panel.keyboard.press('Home');
  await expect(panel.locator('#probe')).toHaveValue('a b');
  await at('frame 4 (live), command 3');
  await expect(panel.getByRole('button', { name: 'Pause recording' })).toBeVisible();

  // The canvas picker is a <select>: it keeps its keys too.
  await panel.getByLabel('Canvas', { exact: true }).focus();
  await panel.keyboard.press('Shift+ArrowLeft');
  await panel.keyboard.press('Space');
  await at('frame 4 (live), command 3');
});

test('keyboard only: Tab reaches the timeline, scrubs frames and commands, and walks the command list', async ({ context, baseUrl, openPanel, tabId }) => {
  const { panel } = await setup(context, baseUrl, openPanel, tabId);
  const active = () => panel.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  for (let i = 0; i < 12 && (await active()) !== 'Timeline frame'; i++) await panel.keyboard.press('Tab');
  expect(await active()).toBe('Timeline frame');

  const slider = panel.getByLabel('Timeline frame');
  await panel.keyboard.press('Shift+ArrowLeft');
  await panel.keyboard.press('Shift+ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', 'frame 2, command 3');
  await expect(panel.locator('.frame-counter__step').first()).toHaveText('0002');
  await expect(panel.locator('.replay-canvas')).toHaveAttribute('aria-label', 'Replay of frame 1, all commands');
  await panel.keyboard.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', 'frame 2, command 2');
  await expect(panel.locator('.replay-canvas')).toHaveAttribute('aria-label', 'Replay of frame 1, up to command 1');

  // Tab on to the command list: ↑/↓ move its selection, aria-activedescendant names the row.
  while ((await active()) !== 'Commands') await panel.keyboard.press('Tab');
  const list = panel.getByRole('listbox', { name: 'Commands' });
  await expect(list).toHaveAttribute('aria-activedescendant', 'cmd-1');
  await panel.keyboard.press('ArrowUp');
  await expect(list).toHaveAttribute('aria-activedescendant', 'cmd-0');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(1);
  const row = panel.locator('#cmd-0');
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toHaveAttribute('aria-posinset', '1');
  await expect(row).toHaveAttribute('aria-setsize', '3');
  await panel.keyboard.press('ArrowDown');
  await expect(list).toHaveAttribute('aria-activedescendant', 'cmd-1');
  await expect(slider).toHaveAttribute('aria-valuetext', 'frame 2, command 2');
});

test('focus order: every stop has a name and a visible focus indicator', async ({ context, baseUrl, openPanel, tabId }) => {
  const { panel } = await setup(context, baseUrl, openPanel, tabId);
  await panel.keyboard.press('Home'); // frame 1: it has a finding, so the finding's controls are in the order too
  await expect(panel.locator('.finding')).toHaveCount(1);

  const stops: { name: string; role: string; ring: string }[] = [];
  for (let i = 0; i < 30; i++) {
    await panel.keyboard.press('Tab');
    await panel.waitForTimeout(200); // the splitter's bar fades in over 120 ms
    const stop = await panel.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const name = el.getAttribute('aria-label') || el.textContent?.trim().replace(/\s+/g, ' ') || '';
      const role = el.getAttribute('role') ?? (el.tagName === 'SELECT' ? 'combobox' : el.tagName === 'INPUT' ? 'slider' : el.tagName.toLowerCase());
      // Splitters draw their focus bar with ::before; everything else gets an outline.
      const ring = el.classList.contains('splitter') ? `bar ${getComputedStyle(el, '::before').backgroundColor}` : `${cs.outlineStyle} ${cs.outlineWidth}`;
      return { name, role, ring };
    });
    if (!stop || stops.some((s) => s.name === stop.name && s.role === stop.role)) break;
    stops.push(stop);
  }

  expect(stops.slice(0, 13).map((s) => `${s.role}: ${s.name}`)).toEqual([
    'combobox: Canvas',
    'button: Export',
    'button: Import',
    'button: Pause recording',
    'button: Hard reset — clear buffer and resync',
    'slider: Timeline frame',
    'slider: Command in frame',
    'listbox: Commands',
    'separator: Resize command list',
    'button: Fit',
    'button: 100%',
    'separator: Resize inspector',
    'tab: Findings 1',
  ]);
  expect(stops.slice(13).map((s) => s.role)).toEqual(['button', 'a']); // the finding, then its docs link
  expect(stops[13].name).toContain('L003');
  expect(stops[14].name).toBe('L003 docs (opens in a new tab)');
  for (const s of stops) {
    expect(s.ring, `${s.name} has no focus indicator`).not.toMatch(/^none|^bar rgba\(0, 0, 0, 0\)| 0px$/);
  }
});

// ─── Semantics ───────────────────────────────────────────────────────────────

test('semantics: named controls, tabs with arrow keys, severity icons, and shortcuts that leave other widgets alone', async ({ context, baseUrl, openPanel, tabId }) => {
  const { panel } = await setup(context, baseUrl, openPanel, tabId);
  const slider = panel.getByLabel('Timeline frame');

  // No control without an accessible name (an unnamed one prints as a bare "- button").
  const snapshot = await panel.locator('body').ariaSnapshot();
  expect(snapshot).not.toMatch(/^\s*- (button|slider|combobox|textbox|link|tab|separator|listbox|option)\s*(\[[^\]]*\])?:?\s*$/m);
  await expect(panel.getByRole('heading', { level: 1, name: 'CanvasLint' })).toBeVisible();
  await expect(slider).toHaveAttribute('aria-valuetext', /^frame \d+( \(live\))?, command \d+$/);
  await expect(panel.getByLabel('Command in frame')).toHaveAttribute('aria-valuetext', 'command 3 of 3');

  // Splitters keep their arrow keys.
  await panel.getByRole('separator', { name: 'Resize command list' }).focus();
  await panel.keyboard.press('ArrowRight');
  await expect(panel.getByRole('separator', { name: 'Resize command list' })).toHaveAttribute('aria-valuenow', '276');
  await expect(slider).toHaveAttribute('aria-valuetext', 'frame 4 (live), command 3');

  // Tabs: arrow keys switch and move focus; only the selected tab is a tab stop.
  const findings = panel.getByRole('tab', { name: /Findings/ });
  const state = panel.getByRole('tab', { name: 'State' });
  await findings.focus();
  await expect(state).toHaveAttribute('tabindex', '-1');
  await panel.keyboard.press('ArrowRight');
  await expect(state).toHaveAttribute('aria-selected', 'true');
  await expect(state).toBeFocused();
  await expect(panel.getByRole('tabpanel', { name: 'State' })).toBeVisible();
  await panel.keyboard.press('Home');
  await expect(findings).toBeFocused();
  await expect(panel.getByRole('tabpanel', { name: /Findings/ })).toBeVisible();
  await expect(slider).toHaveAttribute('aria-valuetext', 'frame 4 (live), command 3');

  // Findings carry an icon and a text label, not just a colour.
  await slider.focus();
  await panel.keyboard.press('Home');
  const group = panel.locator('.findings__group--error');
  await expect(group).toContainText('Errors');
  await expect(group).toContainText('✖');
  await expect(panel.locator('.finding__icon')).toHaveText('✖');
  await expect(panel.locator('.timeline-bar__marks')).toHaveAttribute('aria-label', 'Frames with lint findings: error in 0');
});

test('contrast: text meets WCAG AA (4.5:1) and the focus ring 3:1 in both themes', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const id = await tabId(page);
  const names = ['bg', 'surface', 'raised', 'fg', 'fg-2', 'muted', 'accent', 'on-accent', 'warning', 'error', 'ok'] as const;
  for (const theme of ['dark', 'default'] as const) {
    const panel = await openPanel(id, theme);
    const t = await panel.evaluate((keys) => Object.fromEntries(keys.map((k) => [k, getComputedStyle(document.documentElement).getPropertyValue(`--${k}`).trim()])), names);
    const c = Object.fromEntries(names.map((k) => [k, hex(t[k])])) as Record<(typeof names)[number], RGB>;
    const hover = mix(c.fg, c.bg, 0.09);       // --hover over --bg
    const sel   = mix(c.accent, c.bg, 0.16);   // --sel over --bg

    const pairs: [string, RGB, RGB][] = [];
    for (const fg of ['fg', 'fg-2', 'muted', 'accent', 'warning', 'error', 'ok'] as const) {
      for (const bg of ['bg', 'surface'] as const) pairs.push([`${fg} on ${bg}`, c[fg], c[bg]]);
    }
    pairs.push(['muted on raised', c.muted, c.raised], ['fg-2 on raised', c['fg-2'], c.raised],
      ['muted on hover', c.muted, hover], ['fg on hover', c.fg, hover],
      ['accent on selected row', c.accent, sel], ['fg on selected row', c.fg, sel], ['muted on selected row', c.muted, sel],
      ['on-accent on accent (offline tag, frame flag)', c['on-accent'], c.accent],
      ['bg on error (notice tag, Rec hover)', c.bg, c.error], ['bg on warning (notice tag)', c.bg, c.warning],
      ['bg on fg (Fit/100% pressed, tag)', c.bg, c.fg]);
    const failed = pairs.filter(([, a, b]) => ratio(a, b) < 4.5).map(([n, a, b]) => `${theme}: ${n} ${ratio(a, b).toFixed(2)}`);
    expect(failed).toEqual([]);

    // Non-text: the focus ring and the playhead against the page.
    expect(ratio(c.accent, c.bg), `${theme}: accent on bg`).toBeGreaterThanOrEqual(3);
    await panel.close();
  }
});

// ─── Popup ───────────────────────────────────────────────────────────────────

test('popup: plain HTML and CSS, no script, readable in both colour schemes', async ({ context, extensionId }) => {
  const dist = path.join(import.meta.dirname, '..', 'dist');
  expect(fs.existsSync(path.join(dist, 'popup', 'index.html'))).toBe(true);
  expect(fs.readdirSync(path.join(dist, 'assets')).filter((f) => f.startsWith('popup'))).toEqual([]); // no popup bundle

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup/index.html`);
  expect(await popup.evaluate(() => document.scripts.length)).toBe(0);
  await expect(popup.getByRole('heading', { level: 1, name: 'CanvasLint' })).toBeVisible();
  for (const scheme of ['dark', 'light'] as const) {
    await popup.emulateMedia({ colorScheme: scheme });
    const colours = await popup.evaluate(() => {
      const css = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      const bg = css('body').backgroundColor;
      return { bg, surface: css('header').backgroundColor, text: css('p').color, h1: css('h1').color, accent: css('b').color, kbd: css('kbd').color };
    });
    expect(ratio(rgb(colours.text), rgb(colours.bg)), `${scheme}: text`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(rgb(colours.accent), rgb(colours.bg)), `${scheme}: accent`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(rgb(colours.kbd), rgb(colours.bg)), `${scheme}: kbd`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(rgb(colours.h1), rgb(colours.surface)), `${scheme}: heading`).toBeGreaterThanOrEqual(4.5);
  }
});
