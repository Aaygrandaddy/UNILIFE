import * as THREE from 'three';
import { Human, type HumanLook } from './human';
import { Vehicle } from './vehicles';
import type { VKind } from './config';
import type { CampusPeer, CampusState } from './online/backend';

const HEX = /^#[0-9a-f]{6}$/i;
const OUTFITS = ['civil', 'airman', 'lecturer', 'staff', 'kaftan'];
const HAIRS = ['low', 'fade', 'afro', 'braids', 'bun', 'cap'];
const KINDS: VKind[] = ['car', 'suv', 'keke', 'pickup'];
/** Players silent for this long are dropped (they stop sending when the tab closes or the network drops). */
const STALE_MS = 15_000;

const colour = (v: unknown, fallback: string) => (typeof v === 'string' && HEX.test(v) ? v : fallback);
const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);

/** Other players' data is untrusted: keep only known fields and valid values. */
export function cleanLook(v: unknown): HumanLook {
  const l = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    skin: colour(l.skin, '#7a4a2a'),
    shirt: colour(l.shirt, '#ffffff'),
    bottom: colour(l.bottom, '#1f2a44'),
    hair: colour(l.hair, '#120d0a'),
    shoes: colour(l.shoes, '#151515'),
    backpack: l.backpack ? colour(l.backpack, '#1b1b1b') : undefined,
    female: l.female === true,
    glasses: l.glasses === true,
    outfit: (OUTFITS.includes(l.outfit as string) ? l.outfit : 'civil') as HumanLook['outfit'],
    hairStyle: (HAIRS.includes(l.hairStyle as string) ? l.hairStyle : 'low') as HumanLook['hairStyle'],
    pattern: l.pattern === 'ankara' ? 'ankara' : 'plain',
  };
}

export function cleanState(s: CampusState): CampusState {
  const car = s.car && KINDS.includes(s.car.kind as VKind) ? { kind: s.car.kind, color: colour(s.car.color, '#c0c0c0') } : null;
  return { x: num(s.x, -600, 600), z: num(s.z, -600, 600), yaw: num(s.yaw, -100, 100), speed: num(s.speed, -40, 40), car, inside: s.inside === true };
}

function nameTag(text: string) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.font = '600 30px Inter, system-ui, sans-serif';
  const w = Math.min(244, g.measureText(text).width + 28);
  g.fillStyle = 'rgba(10,14,22,0.72)';
  g.beginPath();
  g.roundRect((256 - w) / 2, 8, w, 46, 23);
  g.fill();
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 32, 230);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(1.6, 0.4, 1);
  s.renderOrder = 10;
  return s;
}

interface Remote {
  uid: string;
  name: string;
  lookKey: string;
  human: Human;
  tag: THREE.Sprite;
  car: Vehicle | null;
  carKey: string;
  /** last two received states, for smooth movement between updates */
  from: CampusState;
  to: CampusState;
  t: number;
  gap: number;
  heard: number;
  shownYaw: number;
}

const tmp = new THREE.Vector3();
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Draws other signed-in players on campus, moving smoothly between their position updates. */
export class RemotePlayers {
  private list = new Map<string, Remote>();
  private hidden = new Set<string>();
  /** someone new arrived: tell them where we are straight away */
  newcomer = false;

  constructor(private scene: THREE.Scene) {}

  get count() {
    return [...this.list.values()].filter((r) => r.heard > 0).length;
  }

  /** Players you have blocked are never drawn. */
  setHidden(uids: string[]) {
    this.hidden = new Set(uids);
    for (const uid of uids) this.remove(uid);
  }

  join(p: CampusPeer) {
    if (this.hidden.has(p.uid)) return;
    const look = cleanLook(p.look);
    const key = JSON.stringify(look);
    const name = String(p.name).slice(0, 24) || 'Player';
    const r = this.list.get(p.uid);
    if (r && r.lookKey === key && r.name === name) return;
    if (r) {
      // new look or name: rebuild the model in place
      this.scene.remove(r.human.group);
      if (r.name !== name) {
        r.tag.removeFromParent();
        r.tag.material.map?.dispose();
        r.tag.material.dispose();
        r.tag = nameTag(name);
      }
      r.human = new Human(look, false);
      r.tag.position.y = 2.15;
      r.human.group.add(r.tag);
      r.lookKey = key;
      r.name = name;
      this.scene.add(r.human.group);
      this.place(r);
      return;
    }
    this.newcomer = true;
    const human = new Human(look, false);
    const tag = nameTag(name);
    tag.position.y = 2.15;
    human.group.add(tag);
    human.group.visible = false; // until the first position arrives
    this.scene.add(human.group);
    const blank: CampusState = { x: 0, z: 0, yaw: 0, speed: 0 };
    this.list.set(p.uid, { uid: p.uid, name, lookKey: key, human, tag, car: null, carKey: '', from: blank, to: blank, t: 1, gap: 0.5, heard: 0, shownYaw: 0 });
  }

  leave(uid: string) {
    this.remove(uid);
  }

  state(uid: string, raw: CampusState) {
    const r = this.list.get(uid);
    if (!r) return;
    const s = cleanState(raw);
    const now = performance.now();
    const first = r.heard === 0;
    // start from where they are drawn now, so updates never make them jump backwards
    r.from = first ? s : this.current(r);
    r.to = s;
    r.gap = first ? 0.5 : Math.min(1.2, Math.max(0.15, (now - r.heard) / 1000));
    r.t = 0;
    r.heard = now;
    if (first) r.shownYaw = s.yaw;
    const carKey = s.car ? `${s.car.kind}${s.car.color}` : '';
    if (carKey !== r.carKey) {
      if (r.car) this.scene.remove(r.car.group);
      r.car = s.car ? new Vehicle(s.car.kind as VKind, s.car.color, r.name) : null;
      if (r.car) this.scene.add(r.car.group);
      r.carKey = carKey;
    }
  }

  private current(r: Remote): CampusState {
    const k = Math.min(1, r.t / r.gap);
    return { ...r.to, x: r.from.x + (r.to.x - r.from.x) * k, z: r.from.z + (r.to.z - r.from.z) * k, yaw: r.shownYaw };
  }

  private place(r: Remote) {
    const c = this.current(r);
    const show = r.heard > 0 && !c.inside;
    const g = r.human.group;
    if (r.car) {
      r.car.group.visible = show;
      r.car.pos.set(c.x, 0, c.z);
      r.car.yaw = c.yaw;
      r.car.speed = c.speed;
      r.car.syncTransform(1 / 60);
      g.visible = false;
      // keep the name above the car
      r.tag.visible = show;
      if (show) {
        r.car.group.add(r.tag);
        r.tag.position.y = 2.6;
      }
    } else {
      if (r.tag.parent !== g) {
        g.add(r.tag);
        r.tag.position.y = 2.15;
      }
      g.visible = show;
      g.position.set(c.x, 0, c.z);
      g.rotation.y = c.yaw;
    }
  }

  /** cam: camera position, so name tags stay readable at a distance */
  update(dt: number, cam?: THREE.Vector3) {
    const now = performance.now();
    for (const r of this.list.values()) {
      if (r.heard && now - r.heard > STALE_MS) {
        // went quiet: hide until they move again (presence still says they are here)
        r.human.group.visible = false;
        if (r.car) r.car.group.visible = false;
        continue;
      }
      r.t += dt;
      r.shownYaw += wrap(r.to.yaw - r.shownYaw) * Math.min(1, dt * 10);
      this.place(r);
      if (cam) {
        const d = r.tag.getWorldPosition(tmp).distanceTo(cam);
        const k2 = Math.min(4, Math.max(1, d / 14));
        r.tag.scale.set(1.6 * k2, 0.4 * k2, 1);
      }
      const k = Math.min(1, r.t / r.gap);
      const moving = k < 1 ? Math.abs(r.to.speed) : 0;
      if (!r.car) r.human.animate(moving, dt);
    }
  }

  /** Positions for the radar (outdoors, recently heard). */
  positions(): { x: number; z: number; name: string }[] {
    const now = performance.now();
    const out: { x: number; z: number; name: string }[] = [];
    for (const r of this.list.values()) {
      if (!r.heard || now - r.heard > STALE_MS || r.to.inside) continue;
      const c = this.current(r);
      out.push({ x: c.x, z: c.z, name: r.name });
    }
    return out;
  }

  private remove(uid: string) {
    const r = this.list.get(uid);
    if (!r) return;
    this.scene.remove(r.human.group);
    if (r.car) this.scene.remove(r.car.group);
    r.tag.material.map?.dispose();
    r.tag.material.dispose();
    this.list.delete(uid);
  }

  clear() {
    for (const uid of [...this.list.keys()]) this.remove(uid);
  }
}
