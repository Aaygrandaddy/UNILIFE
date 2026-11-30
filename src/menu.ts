declare const __APP_VERSION__: string;
/** Pause menu: resume, how to play, settings, legal pages. Settings persist in this browser. */

export type Quality = 'low' | 'medium' | 'high';

export interface Settings {
  quality: Quality;
  sensitivity: number; // 0.4 – 2
  invertY: boolean;
  radioVolume: number; // 0 – 1
  showFps: boolean;
  sfxVolume: number; // 0 – 1
  ambience: boolean;
}

const KEY = 'forcelife.settings.v1';
const DEFAULTS: Settings = { quality: 'medium', sensitivity: 1, invertY: false, radioVolume: 0.6, showFps: false, sfxVolume: 0.8, ambience: true };

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    // storage blocked: defaults
  }
  // phones and small screens start on low
  return { ...DEFAULTS, quality: matchMedia('(pointer: coarse)').matches ? 'low' : 'medium' };
}

function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // not saved; still applies this session
  }
}

type Tab = 'resume' | 'help' | 'settings' | 'terms' | 'privacy' | 'about' | 'install';

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

export class Menu {
  open = false;
  settings = loadSettings();
  onSettings?: (s: Settings) => void;
  private root = document.getElementById('menu')!;
  private body = document.getElementById('menu-body')!;
  private tab: Tab = 'help';

  constructor() {
    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        const t = b.dataset.tab as Tab;
        if (t === 'resume') this.toggle(false);
        else this.show(t);
      }),
    );
    document.getElementById('menu-button')!.addEventListener('click', () => this.toggle(true));
    // while paused the game loop is stopped, so the menu closes itself
    addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement | null;
      if (!this.open || (t && /INPUT|TEXTAREA|SELECT/.test(t.tagName))) return;
      if (e.code === 'Escape' || e.code === 'KeyM') this.toggle(false);
    });
  }

  toggle(force?: boolean, tab: Tab = this.tab) {
    this.open = force ?? !this.open;
    this.root.hidden = !this.open;
    if (this.open) {
      if (document.pointerLockElement) document.exitPointerLock();
      this.show(tab === 'resume' ? 'help' : tab);
    }
  }

  show(tab: Tab) {
    this.tab = tab;
    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.tab === tab)));
    this.body.replaceChildren();
    if (tab === 'help') this.help();
    else if (tab === 'settings') this.settingsView();
    else if (tab === 'terms' || tab === 'privacy') this.legal(tab);
    else if (tab === 'about') this.about();
    else if (tab === 'install') this.install();
  }

  private help() {
    this.body.innerHTML = `
      <h2>How to play</h2>
      <p>You are a new student at Force Life Institute of Technology, Kaduna. Follow the yellow beam and the objective panel to get through your first day: clear the gate, register, move into Hostel B, attend lectures, and be home before curfew.</p>
      <table>
        <tr><th scope="row">Move / drive</th><td><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrows · touch D-pad</td></tr>
        <tr><th scope="row">Run</th><td><kbd>Shift</kbd> · RUN (uses energy; eat at the Cafeteria)</td></tr>
        <tr><th scope="row">Look</th><td>Drag, or double-click to lock the mouse (<kbd>Esc</kbd> releases)</td></tr>
        <tr><th scope="row">Interact / enter buildings</th><td><kbd>E</kbd> · ACT</td></tr>
        <tr><th scope="row">Get in or out of a vehicle</th><td><kbd>F</kbd> · CAR</td></tr>
        <tr><th scope="row">Horn</th><td><kbd>Q</kbd> · HORN (while driving)</td></tr>
        <tr><th scope="row">Phone</th><td><kbd>P</kbd> · 📱 (chat, snaps, photos, posts, Waka rides)</td></tr>
        <tr><th scope="row">Ride camera</th><td><kbd>C</kbd> while riding</td></tr>
        <tr><th scope="row">Start or end a job</th><td><kbd>J</kbd> · JOB (Keke Hustle, Caf Delivery, Time Trial)</td></tr>
        <tr><th scope="row">Campus map and waypoints</th><td><kbd>G</kbd> · MAP</td></tr>
        <tr><th scope="row">Menu</th><td><kbd>M</kbd> · ⚙</td></tr>
      </table>
      <h3>Base rules</h3>
      <ul>
        <li>Speed limit on base is 40 km/h.</li>
        <li>At 6:00 PM the bugle sounds for Retreat: stand still until the flag is down.</li>
        <li>Curfew is 10:00 PM. Be back at Hostel B.</li>
        <li>Break the rules and the Provost fines you. Two strikes and a Provost patrol chases you: outrun it or hide indoors. If it catches you, or you get a third strike, you are arrested and escorted back to your hall.</li>
      </ul>
      <h3>Hustles and side activities</h3>
      <ul>
        <li><strong>Keke Hustle</strong>: take a keke from the gate car park (yellow K) and press <kbd>J</kbd>. Pick students up and drop them off. Fast rides earn tips.</li>
        <li><strong>Caf Delivery</strong>: stand outside the Cafeteria (green D) and press <kbd>J</kbd>. Deliver three hot orders before each timer runs out.</li>
        <li><strong>Aero Club Time Trial</strong>: drive to the race start on the Base Access Road outside the gate (pink R) and press <kbd>J</kbd>. Gold, silver and bronze medals pay out.</li>
        <li><strong>Lost ID cards</strong>: 20 glowing blue cards are hidden around base. Find them all for a big reward.</li>
      </ul>
      <p class="muted">Force Life is set on a fictional campus. It is not affiliated with any real institution or with the Nigerian Air Force.</p>`;
  }

  private settingsView() {
    const s = this.settings;
    const f = document.createElement('form');
    f.className = 'settings';
    f.innerHTML = `
      <h2>Settings</h2>
      <fieldset><legend>Graphics quality</legend>
        ${(['low', 'medium', 'high'] as Quality[]).map((q) => `<label><input type="radio" name="quality" value="${q}" ${s.quality === q ? 'checked' : ''}/> ${q[0].toUpperCase() + q.slice(1)}</label>`).join('')}
        <p class="muted">Low turns off shadows and lowers resolution: best for budget phones.</p>
      </fieldset>
      <label for="set-sens">Look sensitivity <output id="set-sens-out">${s.sensitivity.toFixed(1)}×</output></label>
      <input id="set-sens" type="range" min="0.4" max="2" step="0.1" value="${s.sensitivity}" />
      <label class="check"><input id="set-invert" type="checkbox" ${s.invertY ? 'checked' : ''}/> Invert vertical look</label>
      <label for="set-sfx">Sound effects volume <output id="set-sfx-out">${Math.round(s.sfxVolume * 100)}%</output></label>
      <input id="set-sfx" type="range" min="0" max="1" step="0.05" value="${s.sfxVolume}" />
      <label class="check"><input id="set-amb" type="checkbox" ${s.ambience ? 'checked' : ''}/> Background sounds (birds, crickets, wind)</label>
      <label for="set-vol">Radio volume <output id="set-vol-out">${Math.round(s.radioVolume * 100)}%</output></label>
      <input id="set-vol" type="range" min="0" max="1" step="0.05" value="${s.radioVolume}" />
      <label class="check"><input id="set-fps" type="checkbox" ${s.showFps ? 'checked' : ''}/> Show frame rate</label>`;
    f.addEventListener('input', () => {
      const q = (f.querySelector('input[name=quality]:checked') as HTMLInputElement).value as Quality;
      const sens = Number((f.querySelector('#set-sens') as HTMLInputElement).value);
      const vol = Number((f.querySelector('#set-vol') as HTMLInputElement).value);
      this.settings = {
        quality: q,
        sensitivity: sens,
        invertY: (f.querySelector('#set-invert') as HTMLInputElement).checked,
        radioVolume: vol,
        showFps: (f.querySelector('#set-fps') as HTMLInputElement).checked,
        sfxVolume: Number((f.querySelector('#set-sfx') as HTMLInputElement).value),
        ambience: (f.querySelector('#set-amb') as HTMLInputElement).checked,
      };
      (f.querySelector('#set-sfx-out') as HTMLOutputElement).textContent = `${Math.round(this.settings.sfxVolume * 100)}%`;
      (f.querySelector('#set-sens-out') as HTMLOutputElement).textContent = `${sens.toFixed(1)}×`;
      (f.querySelector('#set-vol-out') as HTMLOutputElement).textContent = `${Math.round(vol * 100)}%`;
      saveSettings(this.settings);
      this.onSettings?.(this.settings);
    });
    f.addEventListener('submit', (e) => e.preventDefault());
    this.body.append(f);
  }

  /** Saved by main.ts when the browser offers to install the game. */
  installPrompt: InstallPrompt | null = null;

  private install() {
    const installed = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    this.body.innerHTML = `<h2>Install Force Life</h2>`;
    const p = document.createElement('p');
    if (installed) p.textContent = 'Force Life is already installed on this device. Open it from your home screen.';
    else if (this.installPrompt) p.textContent = 'Add Force Life to your home screen. It opens full screen like an app, loads faster, and starts even without a connection (online features need internet).';
    else if (ios) p.textContent = 'On iPhone or iPad: open this page in Safari, tap the Share button, then “Add to Home Screen”.';
    else p.textContent = 'Use your browser’s menu and choose “Install app” or “Add to Home screen”. On Android, open this page in Chrome.';
    this.body.append(p);
    if (this.installPrompt && !installed) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'install-btn';
      btn.textContent = 'Install Force Life';
      btn.addEventListener('click', async () => {
        const ev = this.installPrompt!;
        this.installPrompt = null;
        await ev.prompt();
        const choice = await ev.userChoice;
        p.textContent = choice.outcome === 'accepted' ? 'Installed. Look for Force Life on your home screen.' : 'Not installed. You can install it any time from this menu.';
        btn.remove();
      });
      this.body.append(btn);
    }
  }

  private about() {
    this.body.innerHTML = `
      <h2>About Force Life</h2>
      <p>Version ${__APP_VERSION__} · Early access</p>
      <p>© 2026 Aaron Adams. All rights reserved. Game code, design, generated art, music and sound are original works protected by the Copyright Act 2022.</p>
      <p>Force Life is set on a fictional campus. Places, people, businesses and organisations in the game are fictional and are not affiliated with any real institution or with the Nigerian Air Force.</p>
      <h3>Open-source software</h3>
      <p>Force Life is built with these open-source projects, used under their licences:</p>
      <ul>
        <li>three.js (MIT License) — 3D graphics</li>
        <li>Supabase JavaScript client (MIT License) — accounts and online play</li>
        <li>Oswald and Inter typefaces (SIL Open Font License 1.1), via Fontsource</li>
      </ul>
      <p><a href="./licenses.txt" target="_blank" rel="noopener">Full licence texts for all included packages</a></p>
      <h3>Contact</h3>
      <p>Questions, privacy requests or copyright concerns: adamuaaron22@gmail.com</p>`;
  }

  private async legal(page: 'terms' | 'privacy') {
    this.body.innerHTML = '<p class="muted">Loading…</p>';
    try {
      const html = await (await fetch(`./legal/${page}.html`)).text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const main = doc.querySelector('main');
      this.body.replaceChildren(...(main ? Array.from(main.childNodes) : []));
      const link = document.createElement('a');
      link.href = `./legal/${page}.html`;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Open as a separate page';
      this.body.append(link);
    } catch {
      this.body.innerHTML = '<p>Could not load this page. Check your connection and try again.</p>';
    }
  }
}
