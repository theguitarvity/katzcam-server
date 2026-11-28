import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import { alawToPcm, fromBase64, toBase64 } from '../src/bytes.ts';
import { capabilitiesFrom, diagnose } from '../src/diagnose.ts';
import { framePacket } from '../src/intercom.ts';
import { nodePlatform } from '../src/node.ts';
import { Ptz, RANGE, type Vector } from '../src/ptz.ts';
import { HevcDepacketizer, Reorder, type VideoFrame } from '../src/rtp.ts';
import { NO_ZOOM, pinch } from '../src/zoom.ts';

const rtp = (seq: number, marker: boolean, payload: number[]) =>
  Uint8Array.from([0x80, marker ? 0xe0 : 0x60, seq >> 8, seq & 0xff, 0, 0, 0, 1, 0, 0, 0, 2, ...payload]);

test('bytes: base64 and A-law', () => {
  assert.equal(toBase64(Uint8Array.of(0, 1, 2, 250, 255)), 'AAEC+v8=');
  assert.deepEqual([...fromBase64('AAEC+v8=')], [0, 1, 2, 250, 255]);
  assert.equal(alawToPcm(Uint8Array.of(0xd5))[0], 8);
});

test('rebuilds a fragmented keyframe that arrives out of order', () => {
  const frames: VideoFrame[] = [];
  const video = new HevcDepacketizer(frame => frames.push(frame));
  const reorder = new Reorder(50, p => video.push(p), () => video.gap());
  const fragment = (header: number, byte: number) => [49 << 1, 1, header, byte];
  reorder.push(rtp(10, false, fragment(0x80 | 19, 0xaa)));
  reorder.push(rtp(12, true, fragment(0x40 | 19, 0xcc)));
  reorder.push(rtp(11, false, fragment(19, 0xbb)));
  reorder.close();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].key, true);
  assert.deepEqual([...frames[0].data], [0, 0, 0, 1, 19 << 1, 1, 0xaa, 0xbb, 0xcc]);
});

test('reset reaches home from any corner of a motor with end stops', async () => {
  for (const start of [{ x: 0, y: 0 }, { ...RANGE }]) {
    const at = { ...start };
    const ptz = new Ptz(
      async ([dx, dy]: Vector) => {
        at.x = Math.min(RANGE.x, Math.max(0, at.x + dx));
        at.y = Math.min(RANGE.y, Math.max(0, at.y + dy));
      },
      () => {},
      0,
    );
    assert.equal(await ptz.reset({ x: 36, y: 14 }), true);
    assert.deepEqual(at, { x: 36, y: 14 });
  }
});

test('talk frame layout', () => {
  const packet = framePacket(new Uint8Array(320).fill(7));
  assert.deepEqual([...packet.subarray(0, 4)], [0x24, 0x02, 332 & 0xff, 332 >> 8]);
  assert.equal(packet.length, 336);
});

test('zoom keeps what is under the fingers', () => {
  const zoom = pinch(NO_ZOOM, { x: 60, y: -30 }, { x: 60, y: -30 }, 2, 400, 200);
  assert.equal(zoom.scale * 60 + zoom.x, 60);
});

test('diagnosis stops early, and leaks nothing, when the camera is unreachable', async () => {
  const checks = await diagnose(nodePlatform, { host: '127.0.0.1', password: 'secret-value', rtspPort: 1 });
  assert.deepEqual(checks.map(c => [c.id, c.result]), [['rtsp-port', 'fail']]);
  assert.ok(!JSON.stringify(checks).includes('secret-value'));
});

test('capabilities follow the diagnosis', () => {
  const check = (id: string, result: 'ok' | 'fail', data?: Record<string, string | number>) => ({ id, title: id, result, detail: '', data });
  assert.deepEqual(
    capabilitiesFrom([check('video-onvif2', 'fail'), check('audio-onvif1', 'ok'), check('onvif', 'ok', { port: 5000, profile: 'P0' }), check('talk', 'fail')]),
    { videoPath: '/onvif1', sound: true, ptz: { port: 5000, profile: 'P0' }, talk: false },
  );
});

test('a camera that answers 400 to wrong credentials is reported as a wrong password', async () => {
  const server = net.createServer(socket =>
    socket.on('data', data => {
      const text = data.toString();
      const cseq = /CSeq: (\d+)/.exec(text)?.[1];
      const status = text.startsWith('OPTIONS') ? '200 OK' : text.includes('Authorization') ? '400 Bad Request' : '401 Unauthorized';
      socket.write(`RTSP/1.0 ${status}\r\nCSeq: ${cseq}\r\nWWW-Authenticate: Digest realm="r", nonce="n"\r\n\r\n`);
    }),
  );
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  const checks = await diagnose(nodePlatform, { host: '127.0.0.1', password: 'wrong', rtspPort: port });
  server.close();
  assert.deepEqual(checks.map(c => [c.id, c.result]), [['rtsp-port', 'ok'], ['video-onvif1', 'fail']]);
  assert.equal(checks[1].detail, 'wrong user or camera password');
});
