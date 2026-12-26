import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { LM, type Landmark, type PoseSample } from '../../src/input/biomechanics.ts';
import { bodyAngles, LowerBody } from '../../src/input/lowerBody.ts';
import { decodePacket, encodePacket, newRoom, parseMessage, PACKET_BYTES, PhoneGuard, ROOM, turnFor } from '../../src/phone/protocol.ts';
import { attachSignal, lanAddresses, RoomHub, sameOrigin, type Peer } from '../../vite-plugin-lan-signal.ts';

class Fake implements Peer {
  got: (string | Uint8Array)[] = []; closed = 0; bufferedAmount = 0;
  send(d: string | Uint8Array) { this.got.push(d); }
  close(code = 1000) { this.closed = code; }
  get said() { return this.got.filter((g) => typeof g === 'string').map((g) => JSON.parse(g as string)); }
}
const pair = (hub: RoomHub, room = 'AB23') => {
  const host = new Fake(); const phone = new Fake();
  hub.join(room, 'host', 'h', host); hub.join(room, 'phone', 'p', phone);
  return { host, phone };
};

describe('rooms', () => {
  it('tells both sides when the pair is complete and when it breaks', () => {
    const hub = new RoomHub(); const { host, phone } = pair(hub);
    expect(host.said).toEqual([{ t: 'peer', here: false }, { t: 'peer', here: true }]);
    expect(phone.said).toEqual([{ t: 'peer', here: true }]);
    hub.leave('AB23', 'phone', phone);
    expect(host.said.at(-1)).toEqual({ t: 'peer', here: false });
    hub.leave('AB23', 'host', host);
    expect(hub.size).toBe(0);
  });
  it('passes text and binary only to the other side of the same room', () => {
    const hub = new RoomHub(); const a = pair(hub); const b = pair(hub, 'CD45');
    for (const p of [a.host, a.phone, b.host, b.phone]) p.got = [];
    hub.relay('AB23', 'phone', a.phone, '{"t":"offer"}');
    hub.relay('AB23', 'phone', a.phone, new Uint8Array([1, 2]));
    expect(a.host.got).toEqual(['{"t":"offer"}', new Uint8Array([1, 2])]);
    expect([a.phone, b.host, b.phone].flatMap((p) => p.got)).toEqual([]);
  });
  it('drops landmark frames for a side that is behind, but never signalling', () => {
    const hub = new RoomHub(); const { host, phone } = pair(hub);
    host.got = []; host.bufferedAmount = 1e6;
    hub.relay('AB23', 'phone', phone, new Uint8Array(900)); hub.relay('AB23', 'phone', phone, '{"t":"ice"}');
    expect(host.got).toEqual(['{"t":"ice"}']);
  });
  it('refuses a second phone, but lets the same one take its place back', () => {
    const hub = new RoomHub(); const { host, phone } = pair(hub);
    const stranger = new Fake();
    expect(hub.join('AB23', 'phone', 'other', stranger)).toBe(false);
    expect(stranger.said).toEqual([{ t: 'refused', why: 'full' }]);
    const again = new Fake();
    expect(hub.join('AB23', 'phone', 'p', again)).toBe(true);
    expect(phone.closed).toBe(4000);
    hub.leave('AB23', 'phone', phone); // the old socket closing late
    host.got = []; hub.relay('AB23', 'phone', again, 'x');
    expect(host.got).toEqual(['x']);
  });
  it('makes codes it accepts itself, and refuses others', () => {
    for (let i = 0; i < 200; i++) expect(newRoom()).toMatch(ROOM);
    expect(new RoomHub().join('../x', 'host', 'h', new Fake())).toBe(false);
  });
  it('turns other web sites away', () => {
    expect(sameOrigin({ headers: { origin: 'https://192.168.0.5:5173', host: '192.168.0.5:5173' } })).toBe(true);
    expect(sameOrigin({ headers: { origin: 'https://evil.example', host: '192.168.0.5:5173' } })).toBe(false);
  });
  it('lists addresses a phone can reach, home networks first', () => {
    const v4 = (address: string, internal = false) => [{ address, internal, family: 'IPv4' }] as never;
    expect(lanAddresses({ lo: v4('127.0.0.1', true), docker0: v4('172.17.0.1'), tailscale0: v4('100.64.0.9'), eth0: v4('203.0.113.4'), wlan0: v4('192.168.0.5') })).toEqual(['192.168.0.5', '203.0.113.4']);
  });
});

describe('the relay on a real server', () => {
  let server: Server | null = null;
  afterEach(() => { server?.closeAllConnections(); server?.close(); server = null; });
  const open = (port: number, role: string, origin?: string) => new WebSocket(`ws://127.0.0.1:${port}/ws/signal?room=AB23&role=${role}&id=${role}`, origin ? { origin } : {});
  it('carries a landmark packet from phone to host unchanged, and rejects foreign pages', async () => {
    server = createServer(); attachSignal(server);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const host = open(port, 'host');
    await new Promise((r) => host.once('open', r));
    const arrived = new Promise<Buffer>((r) => host.on('message', (d, binary) => { if (binary) r(d as Buffer); }));
    const phone = open(port, 'phone');
    const packet = encodePacket(1234567.25, 0.75, body());
    phone.once('message', () => phone.send(packet)); // the relay says that the host is there
    const got = await arrived;
    expect(new Uint8Array(got)).toEqual(new Uint8Array(packet));
    const stranger = open(port, 'phone', 'https://evil.example');
    expect(await new Promise<string>((r) => { stranger.on('error', (e) => r(e.message)); stranger.on('open', () => r('open')); })).toContain('403');
    host.close(); phone.close();
  });
});

/** Somebody standing sideways, `hips` and `chest` pushed toward their front (m), knees bent by lowering the hips. */
function body({ hips = 0, chest = 0, bend = 0, facing = 0, t = 0 } = {}): PoseSample {
  const c = Math.cos(facing); const s = Math.sin(facing);
  const world: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.9 }));
  // Own axes: left, up, front; facing 0 looks at the camera (-z).
  const put = (i: number, left: number, up: number, front: number) => { world[i] = { x: left * c - front * s, y: -up, z: -front * c - left * s, visibility: 0.9 }; };
  const knee = Math.sqrt(Math.max(0, 0.42 ** 2 - ((0.84 - bend) / 2) ** 2));
  for (const [k, side] of [[0, 0.12], [1, -0.12]] as const) {
    put(LM.lAnkle + k, side, 0, 0); put(LM.lKnee + k, side, (0.84 - bend) / 2, knee + hips / 2); put(LM.lHip + k, side, 0.84 - bend, hips);
    put(LM.lShoulder + k, side * 1.5, 1.34 - bend, hips + chest);
  }
  const image = world.map((w) => ({ x: 0.5 + w.x / 3, y: 0.8 + w.y / 3, z: w.z / 3, visibility: w.visibility }));
  return { image, world, aspect: 0.75, time: t };
}

describe('landmark packets', () => {
  it('come back as they were sent, in under 1.2 kB', () => {
    const pose = body({ hips: 0.1, bend: 0.2 }); pose.image[7].visibility = 0.123;
    const bytes = encodePacket(8_640_123.5, 0.75, pose);
    expect(bytes.byteLength).toBe(PACKET_BYTES); expect(bytes.byteLength).toBeLessThan(1200);
    const back = decodePacket(bytes)!;
    expect(back.time).toBeCloseTo(8_640_123.5, 2); expect(back.aspect).toBe(0.75);
    expect(back.pose!.image).toHaveLength(33);
    for (let i = 0; i < 33; i++) for (const k of ['x', 'y', 'z', 'visibility'] as const) {
      expect(back.pose!.image[i][k]).toBeCloseTo(pose.image[i][k]!, 6);
      if (k !== 'visibility') expect(back.pose!.world[i][k]).toBeCloseTo(pose.world[i][k], 6);
    }
  });
  it('can say that nobody is in view', () => {
    const p = decodePacket(encodePacket(500, 1.33, null))!;
    expect(p.pose).toBeNull(); expect(p.time).toBeCloseTo(500);
  });
  it('rejects anything damaged', () => {
    const good = encodePacket(1, 1, body());
    expect(decodePacket(good.slice(0, 100))).toBeNull();
    const bad = good.slice(0); new Float32Array(bad)[40] = NaN; expect(decodePacket(bad)).toBeNull();
    const other = good.slice(0); new Float32Array(other)[0] = 1; expect(decodePacket(other)).toBeNull();
    for (const t of ['', '[', 'null', '3', '{"a":1}']) expect(parseMessage(t)).toBeNull();
  });
});

describe('orientation', () => {
  const at = (portrait: boolean, angle: number) => ({ portrait, angle, width: portrait ? 480 : 640, height: portrait ? 640 : 480 });
  it('leaves a picture alone that arrives the way the phone showed it', () => {
    expect(turnFor(at(true, 0), 480, 640)).toBe(0); expect(turnFor(at(false, 90), 640, 480)).toBe(0); expect(turnFor(null, 640, 480)).toBe(0);
  });
  it('turns one that arrives lying on its side', () => {
    expect(turnFor(at(true, 0), 640, 480)).toBe(90); expect(turnFor(at(false, 270), 480, 640)).toBe(270);
  });
});

describe('losing the phone', () => {
  it('waits half a second, then pauses, then comes back only when frames are steady', () => {
    const g = new PhoneGuard();
    expect(g.update(1000, 990)).toBeNull(); expect(g.update(1480, 990)).toBeNull();
    expect(g.update(1500, 990)).toBe('lost'); expect(g.lost).toBe(true);
    expect(g.update(3000, 990)).toBeNull();
    expect(g.update(3100, 3095)).toBeNull(); // a single frame is not enough
    expect(g.update(3700, 3095)).toBeNull(); // and it went quiet again
    expect(g.update(3800, 3795)).toBeNull(); expect(g.update(4000, 3995)).toBeNull();
    expect(g.update(4110, 4100)).toBe('back'); expect(g.lost).toBe(false);
  });
});

describe('hips and knees from the phone', () => {
  it('measures the same body the same way from any side', () => {
    const a = bodyAngles(body({ hips: 0.12, bend: 0.15 }).world);
    for (const facing of [0.7, 1.6, 3, -2]) {
      const b = bodyAngles(body({ hips: 0.12, bend: 0.15, facing }).world);
      expect(b.legs).toBeCloseTo(a.legs, 4); expect(b.torso).toBeCloseTo(a.torso, 4); expect(b.leftKnee).toBeCloseTo(a.leftKnee, 4);
    }
    expect(a.legs).toBeGreaterThan(5);
  });
  it('tells hips pushed over the toes from a bow, and a crouch from both', () => {
    const b = new LowerBody(); let t = 0;
    const hold = (p: Parameters<typeof body>[0]) => { let r = null; for (let i = 0; i < 40; i++) r = b.read(body({ ...p, t: (t += 1 / 30) })); return r!; };
    b.begin(); hold({}); expect(b.settle('regular')).toBe(true);
    const drive = hold({ hips: 0.15, chest: -0.1 });
    expect(drive.angulation).toBeGreaterThan(10); expect(drive.waistBreak).toBe(false);
    const bow = hold({ chest: 0.35 });
    expect(bow.waistBreak).toBe(true); expect(Math.abs(bow.bend)).toBeLessThan(3);
    const low = hold({ bend: 0.3 });
    expect(low.bend).toBeGreaterThan(40); expect(low.waistBreak).toBe(false);
  });
  it('needs to have seen the neutral stance', () => {
    const b = new LowerBody(); b.begin(); expect(b.settle('regular')).toBe(false); expect(b.read(body({ t: 1 }))).toBeNull();
  });
});
