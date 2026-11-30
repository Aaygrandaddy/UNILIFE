import * as THREE from 'three';
import { BUILDINGS } from './config';
import { Human, randomLook } from './human';
import { naira, type Blip } from './hud';
import { angleDiff, clamp, resolveCircle, separate } from './physics';
import { RoadGraph } from './roadgraph';
import type { Sound } from './sfx';
import { Vehicle, laneRoute } from './vehicles';
import type { AABB } from './world';

/** Story events that activities report (Week Two steps count them). */
export type ActivityEvent = 'fare' | 'delivery' | 'idcard' | 'race-medal' | 'escape';

export interface ActivityHost {
  scene: THREE.Scene;
  pois: Record<string, THREE.Vector3>;
  colliders: AABB[];
  vehicles: Vehicle[];
  sound: Sound;
  player(): { pos: THREE.Vector3; speed: number; driving: Vehicle | null; indoors: boolean; onCampus: boolean };
  pay(amount: number): void;
  toast(text: string, ms?: number): void;
  banner(title: string, text: string, ms?: number): void;
  event(kind: ActivityEvent): void;
  save(): void;
  /** Provost: current stars, hold them while chasing, arrest or clear them. */
  alert(): number;
  holdAlert(): void;
  arrest(): void;
  clearAlert(): void;
}

export interface ActivitySave {
  ids?: number;
  raceBest?: number;
  medals?: number;
  fares?: number;
  deliveries?: number;
}

// ---------- lost ID cards ----------
export const ID_SPOTS: [number, number][] = [
  [-14, 180], [14, 130], [-120, -20], [-160, -100], [-160, 60],
  [-190, 160], [-215, 118], [-60, -80], [30, -78], [75, -75],
  [120, -128], [0, -207], [-50, -190], [60, -190], [185, 122],
  [160, 80], [100, 70], [-80, 86], [25, 62], [222, -140],
];
const ALL_IDS = (1 << ID_SPOTS.length) - 1;

// ---------- Aero Club time trial on the Base Access Road (outside the fence: no campus speed limit) ----------
export const RACE_START = new THREE.Vector3(-340, 0, 300);
const RACE_CPS: [number, number][] = [
  [-240, 302], [-120, 302], [0, 302], [120, 302], [240, 302], [355, 300],
  [240, 298], [120, 298], [0, 298], [-120, 298], [-240, 298], [-340, 298],
];
export const MEDALS = [
  { name: 'GOLD', time: 60, prize: 6000, color: '#ffd23f' },
  { name: 'SILVER', time: 75, prize: 3500, color: '#d6dde4' },
  { name: 'BRONZE', time: 95, prize: 2000, color: '#cd8a4f' },
];

const DEST_IDS = ['senate', 'library', 'theatre', 'airEng', 'groundEng', 'sciences', 'medical', 'chapel', 'mosque', 'admin', 'market', 'hostelA', 'hostelB', 'hostelC', 'hostelD', 'hall'];
const FIRST = ['Chidi', 'Aisha', 'Tunde', 'Ngozi', 'Ibrahim', 'Funmi', 'Musa', 'Zainab', 'Emeka', 'Halima', 'Seyi', 'Amaka'];
const PICKUP_LINES = ['Abeg, I dey late for class!', 'Make we go quick, I get test.', 'Driver, how far? Drop me abeg.', 'Oya, sharp sharp!'];
const timeText = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const nameOf = (id: string) => BUILDINGS.find((b) => b.id === id)?.name ?? id;

type Job =
  | { kind: 'keke'; stage: 'pickup' | 'dropoff'; from: string; to: string; who: string; npc: Human | null; time: number; limit: number; fares: number; earned: number; wait: number }
  | { kind: 'delivery'; to: string; time: number; limit: number; round: number; earned: number }
  | { kind: 'race'; cp: number; time: number; countdown: number };

/** Glowing column marking a job target. */
function beam(color: string) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
  const col = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 36, 24, 1, true), mat);
  col.position.y = 18;
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 2.1, 32), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, fog: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.12;
  g.add(col, ring);
  g.visible = false;
  return g;
}

/** Race checkpoint: a tall ring standing across the road. */
function gate(color: string) {
  const g = new THREE.Group();
  const m = new THREE.Mesh(new THREE.TorusGeometry(7, 0.35, 8, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, fog: false }));
  m.position.y = 7;
  m.rotation.y = Math.PI / 2;
  g.add(m);
  g.visible = false;
  return g;
}

/**
 * GTA-style side activities that fit campus life: the Keke Hustle (taxi fares),
 * Caf Delivery runs, the Aero Club time trial, lost ID cards, and Provost pursuits.
 */
export class Activities {
  job: Job | null = null;
  data: Required<ActivitySave> = { ids: 0, raceBest: 0, medals: 0, fares: 0, deliveries: 0 };
  private graph = new RoadGraph();
  private target = beam('#34d399');
  private cpNow = gate('#ffd23f');
  private cpNext = gate('#ffffff');
  private cards: THREE.Mesh[] = [];
  private chase: { car: Vehicle; lights: THREE.MeshBasicMaterial[]; route: THREE.Vector2[]; idx: number; replan: number; close: number; far: number; stuck: number; reverse: number; hidden: number } | null = null;
  private quit = 0;

  constructor(private host: ActivityHost) {
    host.scene.add(this.target, this.cpNow, this.cpNext);
    const cardMat = new THREE.MeshStandardMaterial({ color: '#2563eb', emissive: '#1d4ed8', emissiveIntensity: 0.6, roughness: 0.4 });
    const stripe = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    ID_SPOTS.forEach(([x, z]) => {
      const card = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.36, 0.04), cardMat);
      card.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.045), stripe));
      card.position.set(x, 1, z);
      host.scene.add(card);
      this.cards.push(card);
    });
  }

  load(s: ActivitySave | undefined) {
    this.data = { ids: s?.ids ?? 0, raceBest: s?.raceBest ?? 0, medals: s?.medals ?? 0, fares: s?.fares ?? 0, deliveries: s?.deliveries ?? 0 };
  }

  get idsFound() {
    let n = 0;
    for (let i = 0; i < ID_SPOTS.length; i++) if (this.data.ids & (1 << i)) n++;
    return n;
  }

  get chasing() {
    return !!this.chase;
  }

  // ---------- starting and stopping ----------
  /** What pressing J would do here (shown as a prompt), or null. */
  offer(): string | null {
    const me = this.host.player();
    if (me.indoors) return null;
    if (this.job) return this.job.kind === 'race' ? 'J: quit race' : 'J: end shift';
    if (this.chase) return null;
    if (me.driving?.kind === 'keke' && me.pos.distanceTo(this.host.pois['keke-park']) < 30) return 'Press J to start the Keke Hustle';
    if (me.driving && me.pos.distanceTo(RACE_START) < 18) return 'Press J to start the Aero Club Time Trial';
    if (!me.driving && me.pos.distanceTo(this.host.pois.cafeteria) < 8) return 'Press J to do Caf Delivery runs for Mama Blessing';
    if (me.driving?.kind === 'keke') return 'Press J to start the Keke Hustle';
    return null;
  }

  pressJ() {
    const me = this.host.player();
    if (this.job) return this.stop(this.job.kind === 'race' ? 'Race abandoned.' : 'Shift over.');
    if (this.chase || me.indoors) return;
    if (me.driving && me.pos.distanceTo(RACE_START) < 18) return this.startRace();
    if (me.driving?.kind === 'keke') return this.startKeke();
    if (!me.driving && me.pos.distanceTo(this.host.pois.cafeteria) < 8) return this.startDelivery();
  }

  private stop(msg: string) {
    const j = this.job;
    if (!j) return;
    if (j.kind === 'keke') {
      if (j.npc) this.host.scene.remove(j.npc.group);
      this.host.toast(`${msg} Keke Hustle: ${j.fares} fare${j.fares === 1 ? '' : 's'}, ${naira(j.earned)} earned.`, 4200);
    } else if (j.kind === 'delivery') this.host.toast(`${msg} Deliveries earned ${naira(j.earned)}.`, 4000);
    else this.host.toast(msg);
    this.job = null;
    this.target.visible = this.cpNow.visible = this.cpNext.visible = false;
    this.host.save();
  }

  private pick(not: string[] = []) {
    const me = this.host.player().pos;
    const ok = DEST_IDS.filter((id) => !not.includes(id) && this.host.pois[id] && this.host.pois[id].distanceTo(me) > 60);
    return ok[Math.floor(Math.random() * ok.length)] ?? 'senate';
  }

  private startKeke() {
    this.job = { kind: 'keke', stage: 'pickup', from: '', to: '', who: '', npc: null, time: 0, limit: 0, fares: 0, earned: 0, wait: 0 };
    this.host.banner('KEKE HUSTLE', 'Pick up students and drop them off fast. Bigger tips for quick, smooth rides. Press J to end your shift.');
    this.nextFare();
  }

  private nextFare() {
    const j = this.job;
    if (j?.kind !== 'keke') return;
    j.stage = 'pickup';
    j.from = this.pick();
    j.to = this.pick([j.from]);
    j.who = FIRST[Math.floor(Math.random() * FIRST.length)];
    const p = this.host.pois[j.from];
    const npc = new Human(randomLook(Math.random, Math.random() < 0.5), false);
    npc.group.position.set(p.x + 1.5, 0, p.z + 1.5);
    this.host.scene.add(npc.group);
    j.npc = npc;
    j.time = 0;
    j.limit = 0;
    this.host.toast(`${j.who} needs a keke at ${nameOf(j.from)}.`, 3500);
  }

  private startDelivery() {
    this.job = { kind: 'delivery', to: '', time: 0, limit: 0, round: 0, earned: 0 };
    this.host.banner('CAF DELIVERY', 'Mama Blessing has jollof orders waiting. Deliver each pack before the timer runs out. Any vehicle is fine.');
    this.nextDelivery();
  }

  private nextDelivery() {
    const j = this.job;
    if (j?.kind !== 'delivery') return;
    j.round++;
    j.to = this.pick(['market']);
    const dist = this.host.pois[j.to].distanceTo(this.host.player().pos);
    j.limit = Math.round(dist / 5 + 25);
    j.time = 0;
    this.host.toast(`Order ${j.round}/3: jollof and chicken for ${nameOf(j.to)}. ${j.limit}s.`, 3500);
  }

  private startRace() {
    const car = this.host.player().driving!;
    car.speed = 0;
    this.job = { kind: 'race', cp: 0, time: 0, countdown: 3.5 };
    const best = this.data.raceBest ? ` Your best: ${this.data.raceBest.toFixed(2)}s.` : '';
    this.host.banner('AERO CLUB TIME TRIAL', `Out to the end of the access road and back through every ring. Gold under ${MEDALS[0].time}s.${best}`);
  }

  // ---------- frame update ----------
  update(dt: number): { blips: Blip[]; status: string | null } {
    const me = this.host.player();
    const blips: Blip[] = [];
    let status: string | null = null;
    this.target.visible = this.cpNow.visible = this.cpNext.visible = false;

    // lost ID cards
    const t = performance.now() / 1000;
    this.cards.forEach((c, i) => {
      const found = !!(this.data.ids & (1 << i));
      c.visible = !found && !me.indoors;
      if (found || me.indoors) return;
      c.rotation.y = t * 2 + i;
      c.position.y = 1 + Math.sin(t * 2 + i) * 0.15;
      const d = Math.hypot(c.position.x - me.pos.x, c.position.z - me.pos.z);
      if (d < (me.driving ? 3.2 : 1.6)) {
        this.data.ids |= 1 << i;
        this.host.pay(500);
        this.host.sound.ping();
        const n = this.idsFound;
        if (this.data.ids === ALL_IDS) {
          this.host.pay(20000);
          this.host.banner('ALL ID CARDS FOUND', `Student Affairs thanks you: every lost card returned. +${naira(20500)}`);
        } else this.host.toast(`Lost ID card found (${n}/${ID_SPOTS.length}) +${naira(500)}. Student Affairs will return it.`);
        this.host.event('idcard');
        this.host.save();
      }
    });

    // landmarks for the activities, on the radar
    if (!this.job && !this.chase) {
      blips.push({ x: this.host.pois['keke-park'].x, z: this.host.pois['keke-park'].z, color: '#facc15', label: 'K' });
      blips.push({ x: RACE_START.x, z: RACE_START.z, color: '#f472b6', label: 'R' });
      blips.push({ x: this.host.pois.cafeteria.x + 3, z: this.host.pois.cafeteria.z + 3, color: '#34d399', label: 'D' });
    }

    const j = this.job;
    if (j?.kind === 'keke') status = this.updateKeke(j, dt, blips);
    else if (j?.kind === 'delivery') status = this.updateDelivery(j, dt, blips);
    else if (j?.kind === 'race') status = this.updateRace(j, dt, blips);
    this.updateChase(dt, blips);
    if (this.chase) status = (status ? status + ' · ' : '') + 'PROVOST PURSUIT: lose them or hide indoors';
    return { blips, status };
  }

  private show(p: THREE.Vector3, blips: Blip[], color = '#34d399') {
    this.target.position.set(p.x, 0, p.z);
    this.target.visible = !this.host.player().indoors;
    blips.push({ x: p.x, z: p.z, color });
  }

  private updateKeke(j: Extract<Job, { kind: 'keke' }>, dt: number, blips: Blip[]) {
    const me = this.host.player();
    if (me.driving?.kind !== 'keke') {
      this.quit += dt;
      if (this.quit > 12) {
        this.quit = 0;
        this.stop('You left your keke.');
        return null;
      }
      return `KEKE HUSTLE · get back in your keke (${Math.ceil(12 - this.quit)}s)`;
    }
    this.quit = 0;
    const kmh = Math.abs(me.driving.speed) * 3.6;
    if (j.stage === 'pickup') {
      const p = this.host.pois[j.from];
      this.show(p, blips, '#facc15');
      j.npc?.group.lookAt(me.pos.x, 0, me.pos.z);
      j.npc?.animate(0, dt);
      if (me.pos.distanceTo(p) < 9 && kmh < 6) {
        j.wait += dt;
        if (j.wait > 0.8) {
          j.wait = 0;
          if (j.npc) this.host.scene.remove(j.npc.group);
          j.npc = null;
          j.stage = 'dropoff';
          j.time = 0;
          j.limit = Math.round(this.host.pois[j.to].distanceTo(me.pos) / 7 + 20);
          this.host.sound.click();
          this.host.toast(`${j.who}: “${PICKUP_LINES[Math.floor(Math.random() * PICKUP_LINES.length)]}” Take them to ${nameOf(j.to)}.`, 3800);
        }
      } else j.wait = 0;
      return `KEKE HUSTLE · Fare ${j.fares + 1}: pick up ${j.who} at ${nameOf(j.from)} · ${naira(j.earned)}`;
    }
    j.time += dt;
    const p = this.host.pois[j.to];
    this.show(p, blips);
    if (me.pos.distanceTo(p) < 9 && kmh < 6) {
      const dist = this.host.pois[j.from].distanceTo(p);
      const base = Math.round(300 + dist * 2);
      const tip = j.time <= j.limit ? Math.round(base * 0.5) : 0;
      const pay = Math.round((base + tip) / 50) * 50;
      j.fares++;
      j.earned += pay;
      this.data.fares++;
      this.host.pay(pay);
      this.host.sound.cash();
      this.host.toast(tip ? `${j.who} paid ${naira(pay)} with a tip. Fast driving!` : `${j.who} paid ${naira(pay)}. A bit slow, no tip.`, 3600);
      this.host.event('fare');
      this.host.save();
      this.nextFare();
      return null;
    }
    const left = j.limit - j.time;
    return `KEKE HUSTLE · drop ${j.who} at ${nameOf(j.to)} · tip ${left > 0 ? timeText(left) : 'lost'} · ${naira(j.earned)}`;
  }

  private updateDelivery(j: Extract<Job, { kind: 'delivery' }>, dt: number, blips: Blip[]) {
    const me = this.host.player();
    j.time += dt;
    const p = this.host.pois[j.to];
    this.show(p, blips);
    const left = j.limit - j.time;
    if (left <= 0) {
      this.host.sound.whistle();
      this.stop(`The jollof went cold. Order ${j.round} failed.`);
      return null;
    }
    if (me.pos.distanceTo(p) < 7) {
      const pay = Math.round((600 + this.host.pois.cafeteria.distanceTo(p) * 3 + left * 10) / 50) * 50;
      j.earned += pay;
      this.data.deliveries++;
      this.host.pay(pay);
      this.host.sound.cash();
      this.host.event('delivery');
      if (j.round >= 3) {
        this.host.banner('SHIFT COMPLETE', `Three hot deliveries. Mama Blessing paid ${naira(j.earned)} in total.`);
        this.job = null;
        this.host.save();
        return null;
      }
      this.host.toast(`Delivered! +${naira(pay)}`);
      this.nextDelivery();
      return null;
    }
    return `CAF DELIVERY · order ${j.round}/3 to ${nameOf(j.to)} · ${timeText(left)} · ${naira(j.earned)}`;
  }

  private updateRace(j: Extract<Job, { kind: 'race' }>, dt: number, blips: Blip[]) {
    const me = this.host.player();
    if (!me.driving) {
      this.stop('You left your vehicle. Race abandoned.');
      return null;
    }
    const cp = RACE_CPS[j.cp];
    this.cpNow.position.set(cp[0], 0, cp[1]);
    this.cpNow.visible = true;
    const nx = RACE_CPS[j.cp + 1];
    if (nx) {
      this.cpNext.position.set(nx[0], 0, nx[1]);
      this.cpNext.visible = true;
    }
    blips.push({ x: cp[0], z: cp[1], color: '#ffd23f' });
    if (j.countdown > 0) {
      const before = Math.ceil(j.countdown);
      j.countdown -= dt;
      me.driving.speed = 0;
      const now = Math.ceil(j.countdown);
      if (now !== before && now > 0) this.host.sound.click();
      if (j.countdown <= 0) {
        this.host.sound.whistle();
        this.host.toast('GO!', 1200);
      }
      return `AERO CLUB TIME TRIAL · ${Math.max(1, Math.ceil(j.countdown))}…`;
    }
    j.time += dt;
    if (Math.hypot(me.pos.x - cp[0], me.pos.z - cp[1]) < 9) {
      j.cp++;
      this.host.sound.ping();
      if (j.cp >= RACE_CPS.length) {
        this.finishRace(j.time);
        return null;
      }
    }
    return `AERO CLUB TIME TRIAL · ring ${j.cp + 1}/${RACE_CPS.length} · ${j.time.toFixed(1)}s`;
  }

  private finishRace(time: number) {
    this.job = null;
    const medalIdx = MEDALS.findIndex((m) => time <= m.time);
    const best = !this.data.raceBest || time < this.data.raceBest;
    if (best) this.data.raceBest = +time.toFixed(2);
    let text = `${time.toFixed(2)}s${best ? ' · NEW PERSONAL BEST' : ` · best ${this.data.raceBest.toFixed(2)}s`}`;
    if (medalIdx >= 0) {
      const m = MEDALS[medalIdx];
      const bit = 1 << medalIdx;
      if (!(this.data.medals & bit)) {
        this.data.medals |= bit;
        this.host.pay(m.prize);
        text += ` · first ${m.name.toLowerCase()} medal +${naira(m.prize)}`;
      }
      this.host.sound.objective();
      this.host.banner(`${m.name} MEDAL`, text);
      this.host.event('race-medal');
    } else this.host.banner('NO MEDAL', `${text}. Bronze needs ${MEDALS[2].time}s. Try a faster car.`);
    this.host.save();
  }

  // ---------- Provost pursuit ----------
  private updateChase(dt: number, blips: Blip[]) {
    const me = this.host.player();
    if (!this.chase) {
      if (this.host.alert() >= 2 && me.onCampus && !me.indoors) this.startChase();
      return;
    }
    const c = this.chase;
    this.host.holdAlert();
    const car = c.car;
    const d = car.pos.distanceTo(me.pos);
    blips.push({ x: car.pos.x, z: car.pos.z, color: '#ef4444', label: 'P' });
    // flashing light bar
    const flash = Math.floor(performance.now() / 160) % 2;
    c.lights[0].color.set(flash ? '#ff2020' : '#400000');
    c.lights[1].color.set(flash ? '#000a40' : '#2050ff');
    this.host.sound.siren(true, clamp(1 - d / 160, 0.15, 1));

    if (me.indoors) {
      c.hidden += dt;
      if (c.hidden > 8) return this.endChase('You hid indoors until the Provost gave up. Stars cleared.', true);
    } else c.hidden = 0;
    if (d > 140) {
      c.far += dt;
      if (c.far > 10) return this.endChase('You lost the Provost! Stars cleared.', true);
    } else c.far = 0;
    if (d > 260) this.placeChaser(me.pos);

    // caught: close and slow (or on foot)
    const slow = me.driving ? Math.abs(me.driving.speed) < 3 : true;
    if (d < 6.5 && slow && !me.indoors) {
      c.close += dt;
      if (c.close > 1.5) {
        this.endChase('', false);
        this.host.arrest();
        return;
      }
    } else c.close = 0;

    // drive: follow the roads, then go straight for the player when close
    c.replan -= dt;
    if (c.replan <= 0) {
      c.replan = 1.5;
      c.route = laneRoute(this.graph.route(car.pos, me.pos), 2, false);
      c.idx = Math.min(1, c.route.length - 1);
    }
    let tx = me.pos.x;
    let tz = me.pos.z;
    if (d > 28 && c.route.length) {
      let w = c.route[c.idx];
      while (w && Math.hypot(w.x - car.pos.x, w.y - car.pos.z) < 7 && c.idx < c.route.length - 1) w = c.route[++c.idx];
      if (w) {
        tx = w.x;
        tz = w.y;
      }
    }
    const want = Math.atan2(-(tx - car.pos.x), -(tz - car.pos.z));
    if (c.reverse > 0) {
      c.reverse -= dt;
      car.speed = Math.max(-6, car.speed - 14 * dt);
      car.yaw -= clamp(angleDiff(car.yaw, want), -1.2 * dt, 1.2 * dt);
    } else {
      const diff = angleDiff(car.yaw, want);
      car.steer = clamp(diff * 2, -1, 1);
      car.yaw += clamp(diff, -car.spec.turn * dt, car.spec.turn * dt);
      const top = d < 28 ? clamp(d * 0.9, 4, 24) : 26;
      const cruise = Math.abs(diff) > 0.6 ? Math.min(top, 9) : top;
      const rate = cruise < car.speed ? car.spec.brake : car.spec.accel * 1.3;
      car.speed += clamp(cruise - car.speed, -rate * dt, rate * dt);
    }
    car.pos.addScaledVector(car.forward(), car.speed * dt);
    if (resolveCircle(car.pos, car.spec.radius, this.host.colliders)) car.speed *= 0.6;
    for (const o of this.host.vehicles) if (separate(car.pos, car.spec.radius, o.pos, o.spec.radius) > 0) car.speed *= 0.8;
    car.syncTransform(dt);
    if (Math.abs(car.speed) < 1.2 && c.reverse <= 0 && d > 10) {
      c.stuck += dt;
      if (c.stuck > 2) {
        c.stuck = 0;
        c.reverse = 1.3;
      }
    } else c.stuck = 0;
  }

  private placeChaser(near: THREE.Vector3) {
    const c = this.chase!;
    // somewhere on the road network 90–150 m away
    const nodes = this.graph.nodes.filter((n) => {
      const d = Math.hypot(n.x - near.x, n.z - near.z);
      return d > 90 && d < 170 && Math.abs(n.x) < 240 && Math.abs(n.z) < 240;
    });
    const n = nodes[Math.floor(Math.random() * nodes.length)] ?? this.graph.nodes[0];
    c.car.pos.set(n.x, 0, n.z);
    c.car.yaw = Math.atan2(-(near.x - n.x), -(near.z - n.z));
    c.car.speed = 8;
    c.replan = 0;
  }

  private startChase() {
    const car = new Vehicle('pickup', '#f4f4f2', 'Provost');
    const red = new THREE.MeshBasicMaterial({ color: '#ff2020' });
    const blue = new THREE.MeshBasicMaterial({ color: '#2050ff' });
    const top = car.spec.radius > 2 ? 1.95 : 1.8;
    const bar = new THREE.Group();
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.16, 0.28), red);
    l.position.set(-0.32, top, 0.1);
    const r = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.16, 0.28), blue);
    r.position.set(0.32, top, 0.1);
    bar.add(l, r);
    car.body.add(bar);
    this.host.scene.add(car.group);
    this.chase = { car, lights: [red, blue], route: [], idx: 0, replan: 0, close: 0, far: 0, stuck: 0, reverse: 0, hidden: 0 };
    this.placeChaser(this.host.player().pos);
    if (this.job?.kind === 'race') this.stop('The Provost is after you. Race abandoned.');
    this.host.banner('PROVOST PURSUIT', 'Two strikes and the Base Provost is coming for you. Outrun the patrol or hide inside a building. Stop and you’re arrested.');
  }

  private endChase(msg: string, escaped: boolean) {
    const c = this.chase;
    if (!c) return;
    this.host.scene.remove(c.car.group);
    this.chase = null;
    this.host.sound.siren(false, 0);
    if (escaped) {
      this.host.clearAlert();
      this.host.toast(msg, 4000);
      this.host.event('escape');
    }
  }

  /** Arrest from elsewhere (e.g. third offence) also ends a chase quietly. */
  reset() {
    this.endChase('', false);
    if (this.job) this.stop('');
  }

  toSave(): ActivitySave {
    return { ...this.data };
  }
}
