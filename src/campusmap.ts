import { BUILDINGS } from './config';
import type { Blip } from './hud';

const CX = 0;
const CZ = 30;
const SPAN = 360; // metres from the centre to each edge

/** Full-screen campus map (G). Tap or click anywhere to set a waypoint; tap it again to clear. */
export class CampusMap {
  open = false;
  waypoint: { x: number; z: number } | null = null;
  private el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  onChange?: (open: boolean) => void;

  constructor() {
    this.el = document.createElement('div');
    this.el.id = 'campus-map';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Campus map');
    this.el.innerHTML = `
      <div class="cm-head"><strong>CAMPUS MAP</strong><span>Tap a place to set a waypoint</span><button type="button" class="cm-close" aria-label="Close map">✕</button></div>
      <canvas></canvas>
      <div class="cm-legend">
        <span><i style="background:#ffd23f"></i>Objective</span><span><i style="background:#c084fc"></i>Waypoint</span>
        <span><i style="background:#facc15"></i>K Keke Hustle</span><span><i style="background:#34d399"></i>D Caf Delivery</span>
        <span><i style="background:#f472b6"></i>R Time Trial</span><span><i style="background:#ef4444"></i>P Provost</span><span><i style="background:#fff"></i>Players</span>
      </div>`;
    document.body.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.el.querySelector('.cm-close')!.addEventListener('click', () => this.toggle(false));
    this.canvas.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const r = this.canvas.getBoundingClientRect();
      const x = CX - SPAN + ((e.clientX - r.left) / r.width) * SPAN * 2;
      const z = CZ - SPAN + ((e.clientY - r.top) / r.height) * SPAN * 2;
      if (this.waypoint && Math.hypot(this.waypoint.x - x, this.waypoint.z - z) < 14) this.waypoint = null;
      else this.waypoint = { x, z };
    });
    this.el.addEventListener('keydown', (e) => e.key === 'Escape' && this.toggle(false));
  }

  toggle(on = !this.open) {
    this.open = on;
    this.el.hidden = !on;
    this.onChange?.(on);
  }

  /** Clears the waypoint when the player reaches it. */
  reached(x: number, z: number) {
    if (this.waypoint && Math.hypot(this.waypoint.x - x, this.waypoint.z - z) < 12) {
      this.waypoint = null;
      return true;
    }
    return false;
  }

  draw(base: HTMLCanvasElement, half: number, px: number, me: { x: number; z: number; heading: number }, blips: Blip[]) {
    if (!this.open) return;
    const size = Math.floor(Math.min(innerWidth * 0.94, (innerHeight - 120) * 0.98));
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (this.canvas.width !== size * dpr) {
      this.canvas.width = this.canvas.height = size * dpr;
      this.canvas.style.width = this.canvas.style.height = `${size}px`;
    }
    const g = this.ctx;
    const W = this.canvas.width;
    const k = W / (SPAN * 2); // canvas pixels per metre
    const sx = (x: number) => (x - (CX - SPAN)) * k;
    const sz = (z: number) => (z - (CZ - SPAN)) * k;
    g.fillStyle = '#6f4a32';
    g.fillRect(0, 0, W, W);
    g.drawImage(base, (CX - SPAN + half) * px, (CZ - SPAN + half) * px, SPAN * 2 * px, SPAN * 2 * px, 0, 0, W, W);
    // building names
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `600 ${Math.round(10 * dpr)}px Inter, system-ui, sans-serif`;
    // labels that would overlap a placed one are skipped; the biggest buildings go first
    const placed: [number, number, number, number][] = [];
    const label = (text: string, x: number, y: number, color: string) => {
      const w = g.measureText(text).width + 6 * dpr;
      const h = 13 * dpr;
      const r: [number, number, number, number] = [x - w / 2, y - h / 2, w, h];
      if (placed.some((o) => r[0] < o[0] + o[2] && o[0] < r[0] + r[2] && r[1] < o[1] + o[3] && o[1] < r[1] + r[3])) return;
      placed.push(r);
      g.fillStyle = 'rgba(10,14,22,0.62)';
      g.fillRect(r[0], r[1], r[2], r[3]);
      g.fillStyle = color;
      g.fillText(text, x, y);
    };
    const short = (n: string) => n.replace(/ \((Male|Female)\)/, '').replace('Faculty of ', '').replace('Base ', '').replace(' Building', '').replace('Force Life ', '').replace(' (LT1)', '').replace('Registry & Bursary', 'Registry');
    for (const b of [...BUILDINGS].sort((p, q) => q.w * q.d - p.w * p.d)) label(short(b.name), sx(b.x), sz(b.z), '#fff');
    for (const [t, x, z] of [['Parade Ground', -190, 160], ['Hangar 1', 185, 165], ['Sports Complex', 0, -207], ['Main Gate', 0, 250], ['Base Access Road', -200, 312]] as const) label(t, sx(x), sz(z), '#ffe8a3');
    const dot = (x: number, z: number, color: string, label?: string, r = 7) => {
      const X = Math.min(W - 10, Math.max(10, sx(x)));
      const Z = Math.min(W - 10, Math.max(10, sz(z)));
      g.beginPath();
      g.arc(X, Z, r * dpr, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
      g.lineWidth = 1.5 * dpr;
      g.strokeStyle = 'rgba(0,0,0,0.6)';
      g.stroke();
      if (label) {
        g.fillStyle = '#111';
        g.font = `800 ${Math.round(9 * dpr)}px Inter, system-ui, sans-serif`;
        g.fillText(label, X, Z + 0.5);
      }
    };
    for (const b of blips) dot(b.x, b.z, b.color, b.label, b.label ? 8 : 5);
    if (this.waypoint) {
      const X = sx(this.waypoint.x);
      const Z = sz(this.waypoint.z);
      g.fillStyle = '#c084fc';
      g.beginPath();
      g.moveTo(X, Z);
      g.lineTo(X - 8 * dpr, Z - 16 * dpr);
      g.arc(X, Z - 17 * dpr, 8 * dpr, Math.PI, 0);
      g.closePath();
      g.fill();
      g.strokeStyle = '#2e1065';
      g.stroke();
    }
    // the player: an arrow pointing where they face
    g.save();
    g.translate(sx(me.x), sz(me.z));
    g.rotate(-me.heading);
    g.beginPath();
    g.moveTo(0, -11 * dpr);
    g.lineTo(8 * dpr, 9 * dpr);
    g.lineTo(0, 4 * dpr);
    g.lineTo(-8 * dpr, 9 * dpr);
    g.closePath();
    g.fillStyle = '#ffffff';
    g.fill();
    g.strokeStyle = '#111';
    g.lineWidth = 2 * dpr;
    g.stroke();
    g.restore();
  }
}
