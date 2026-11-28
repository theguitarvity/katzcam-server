// What a diagnosis found, and what a client should therefore offer.
import { MAIN_STREAM, SUB_STREAM } from '../constants.ts';

export type Check = {
  id: string;
  title: string;
  result: 'ok' | 'fail' | 'warn' | 'skipped';
  detail: string;
  /** Values a client needs to configure itself; never secrets. */
  data?: Record<string, string | number>;
};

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
    videoPath: find('video-onvif2')?.result === 'ok' ? SUB_STREAM : MAIN_STREAM,
    sound: works('audio-onvif1'),
    ptz: onvif?.data ? { port: Number(onvif.data.port), profile: String(onvif.data.profile) } : null,
    talk: works('talk'),
  };
}
