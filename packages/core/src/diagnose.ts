// Checks what a camera on your own network offers. The report carries no password,
// address or media, so it can be shared to grow the compatibility list.
import { openIntercom } from './intercom.ts';
import { profiles } from './onvif.ts';
import { sleep, type Platform } from './platform.ts';
import { onvifMove } from './ptz.ts';
import { RtspError, RtspSession } from './rtsp.ts';

export type Check = {
  id: string;
  title: string;
  result: 'ok' | 'fail' | 'warn' | 'skipped';
  detail: string;
  /** Values a client needs to configure itself; never secrets. */
  data?: Record<string, string | number>;
};

export type DiagnoseOptions = {
  host: string;
  password: string;
  user?: string;
  rtspPort?: number;
  onvifPorts?: number[];
  /** Seconds of video to measure per stream. */
  seconds?: number;
  /** Moves the lens one step right and back. Off unless the owner asks. */
  move?: boolean;
  onCheck?: (check: Check) => void;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function isOpen(platform: Platform, host: string, port: number): Promise<boolean> {
  try {
    (await platform.connect(host, port, 4000)).close();
    return true;
  } catch {
    return false;
  }
}

export async function diagnose(platform: Platform, options: DiagnoseOptions): Promise<Check[]> {
  const { host, password, user, rtspPort = 554, onvifPorts = [5000, 80, 8000, 8899], seconds = 10 } = options;
  const checks: Check[] = [];
  const add = (id: string, title: string, result: Check['result'], detail: string, data?: Check['data']) => {
    const check: Check = data ? { id, title, result, detail, data } : { id, title, result, detail };
    checks.push(check);
    options.onCheck?.(check);
  };

  if (!(await isOpen(platform, host, rtspPort))) {
    add('rtsp-port', 'RTSP port', 'fail', `port ${rtspPort} does not answer; check the address and that the camera is on`);
    return checks;
  }
  add('rtsp-port', 'RTSP port', 'ok', `port ${rtspPort} open`);

  for (const [path, media] of [['/onvif1', 'video'], ['/onvif2', 'video'], ['/onvif1', 'audio']] as const) {
    const id = `${media}-${path.slice(1)}`;
    const title = media === 'video' ? `Video ${path}` : `Sound ${path}`;
    // Several cameras stall when a session is opened right after another closes.
    for (let attempt = 1; attempt <= 3; attempt++) {
      let frames = 0;
      let keyframes = 0;
      const session = new RtspSession(platform, {
        host,
        password,
        user,
        port: rtspPort,
        path,
        media,
        onVideo: frame => {
          frames++;
          if (frame.key && !frame.damaged) keyframes++;
        },
      });
      const started = Date.now();
      try {
        await session.start();
        const setup = Date.now() - started;
        await sleep(seconds * 1000);
        const codec = new RegExp(`m=${media}[\\s\\S]*?a=rtpmap:\\d+ (\\S+)`).exec(session.sdp)?.[1] ?? 'unknown codec';
        const flow = media === 'video' ? `${(frames / seconds).toFixed(1)} fps, ${keyframes} whole keyframes` : `${session.packets} packets`;
        const healthy = media === 'video' ? keyframes > 0 : session.packets > 0;
        const unsupported = media === 'video' && !codec.startsWith('H265') ? '; only H265 is decoded so far' : '';
        add(id, title, healthy && !unsupported ? 'ok' : 'warn', `${codec}, opened in ${setup} ms, ${flow}, ${session.lost} packets lost${unsupported}`);
        await session.stop();
        await sleep(3000);
        break;
      } catch (error) {
        await session.stop();
        if (error instanceof RtspError && error.status === 401) {
          add(id, title, 'fail', 'wrong user or camera password');
          return checks;
        }
        if (attempt === 3) add(id, title, 'fail', `${message(error)} (3 attempts)`);
        await sleep(6000);
      }
    }
  }

  let onvifPort: number | undefined;
  let profile: string | undefined;
  for (const port of onvifPorts) {
    if (!(await isOpen(platform, host, port))) continue;
    try {
      profile = (await profiles(platform, { host, port }))[0];
      if (profile) {
        onvifPort = port;
        break;
      }
    } catch {
      // something else listens here
    }
  }
  if (!profile || !onvifPort) {
    add('onvif', 'ONVIF', 'fail', `no ONVIF media service on ports ${onvifPorts.join(', ')}; PTZ is not available`);
  } else {
    add('onvif', 'ONVIF', 'ok', `port ${onvifPort}, profile ${profile}`, { port: onvifPort, profile });
    if (!options.move) add('ptz', 'PTZ movement', 'skipped', 'not tried; run again allowing movement');
    else {
      try {
        const move = onvifMove(platform, { host, port: onvifPort }, profile);
        await move([1, 0]);
        await sleep(1200);
        await move([-1, 0]);
        add('ptz', 'PTZ movement', 'warn', 'camera accepted one step right and one left; confirm you saw it move');
        add('ptz-auth', 'PTZ without password', 'warn', 'moves were sent without any password: anyone on this network can move the camera');
      } catch (error) {
        add('ptz', 'PTZ movement', 'fail', message(error));
      }
    }
  }

  try {
    const channel = await openIntercom(platform, host, rtspPort, 8000);
    await channel.close();
    if (channel.status.includes(' 200')) {
      add('talk', 'Talk channel', 'warn', 'opens without a password; that the speaker plays sound still needs to be heard');
    } else add('talk', 'Talk channel', 'fail', channel.status);
  } catch (error) {
    add('talk', 'Talk channel', 'fail', message(error));
  }

  if (await isOpen(platform, host, 23)) {
    add('telnet', 'Telnet', 'warn', 'port 23 is open: keep this camera on an isolated network with no access from the internet');
  } else add('telnet', 'Telnet', 'ok', 'port 23 closed');

  return checks;
}

export type Capabilities = {
  /** The smaller stream survives packet loss far better, when there is one. */
  videoPath: '/onvif1' | '/onvif2';
  sound: boolean;
  ptz: { port: number; profile: string } | null;
  talk: boolean;
};

/** What a client should offer for a camera, from its diagnosis. */
export function capabilitiesFrom(checks: Check[]): Capabilities {
  const find = (id: string) => checks.find(c => c.id === id);
  const works = (id: string) => !!find(id) && find(id)!.result !== 'fail';
  const onvif = find('onvif');
  return {
    videoPath: find('video-onvif2')?.result === 'ok' ? '/onvif2' : '/onvif1',
    sound: works('audio-onvif1'),
    ptz: onvif?.data ? { port: Number(onvif.data.port), profile: String(onvif.data.profile) } : null,
    talk: works('talk'),
  };
}
