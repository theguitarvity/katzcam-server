// The only place that talks to cameras, through @katzcam/core.
import {
  AUDIO_REORDER_MS,
  AUDIO_STREAM,
  capabilitiesFrom,
  diagnose,
  onvifMove,
  Ptz,
  RtspSession,
  Talker,
  VIDEO_REORDER_MS,
  type Capabilities,
  type Check,
  type Direction,
} from '@katzcam/core';
import { nodePlatform } from '@katzcam/core/node';

import { DIAGNOSIS_SECONDS, MAX_AUDIO_BACKLOG, MAX_VIDEO_BACKLOG } from '../constants.ts';
import type { Camera } from '../domain/camera.ts';

/** Where relayed media goes. */
export type MediaSink = { backlog(): number; write(chunk: Uint8Array): void; end(): void };

export function createCameraGateway(log: (line: string) => void = console.log) {
  const viewers = new Map<MediaSink, { userId: string; session: RtspSession }>();
  const controllers = new Map<string, Ptz>();
  const talkers = new Map<string, Talker>();

  const stop = async (sink: MediaSink) => {
    const viewer = viewers.get(sink);
    viewers.delete(sink);
    await viewer?.session.stop();
  };

  return {
    /** Video messages are [u32 length][u8 flags: 1 key, 2 damaged][Annex B]; audio is raw A-law. */
    async relay(camera: Camera, media: 'video' | 'audio', userId: string, sink: MediaSink): Promise<void> {
      const session = new RtspSession(nodePlatform, {
        host: camera.host,
        user: camera.user,
        password: camera.password,
        path: media === 'video' ? camera.capabilities.videoPath : AUDIO_STREAM,
        media,
        reorderMs: media === 'video' ? VIDEO_REORDER_MS : AUDIO_REORDER_MS,
        onVideo: frame => {
          if (sink.backlog() > MAX_VIDEO_BACKLOG) return;
          const head = Buffer.alloc(5);
          head.writeUInt32BE(frame.data.length, 0);
          head.writeUInt8((frame.key ? 1 : 0) | (frame.damaged ? 2 : 0), 4);
          sink.write(Buffer.concat([head, frame.data]));
        },
        onAudio: payload => {
          if (sink.backlog() < MAX_AUDIO_BACKLOG) sink.write(payload);
        },
      });
      viewers.set(sink, { userId, session });
      try {
        await session.start();
      } catch (error) {
        log(`${media} of camera ${camera.id}: ${(error as Error).message}`);
        await stop(sink);
        sink.end();
      }
    },
    stop,

    move(camera: Camera, direction: Direction | null | 'halt', steps: number): boolean {
      if (!camera.capabilities.ptz) return false;
      let controller = controllers.get(camera.id);
      if (!controller) {
        const { port, profile } = camera.capabilities.ptz;
        controller = new Ptz(onvifMove(nodePlatform, { host: camera.host, port }, profile), log);
        controllers.set(camera.id, controller);
      }
      if (direction === 'halt') controller.halt();
      else controller.set(direction, steps);
      return true;
    },

    talk(camera: Camera, pcm: Uint8Array, rate: number): void {
      let talker = talkers.get(camera.id);
      if (!talker) {
        talker = new Talker(nodePlatform, camera.host, log);
        talkers.set(camera.id, talker);
      }
      talker.speak(pcm, rate);
    },

    async diagnose(host: string, user: string, password: string, move: boolean, onCheck: (check: Check) => void): Promise<Capabilities> {
      const checks = await diagnose(nodePlatform, { host, user, password, seconds: DIAGNOSIS_SECONDS, move, onCheck });
      return capabilitiesFrom(checks);
    },

    forget(cameraId: string): void {
      controllers.get(cameraId)?.halt();
      controllers.delete(cameraId);
      talkers.delete(cameraId);
    },

    /** Ends streams whose owner may have lost access. */
    disconnect(keep: (userId: string) => boolean): void {
      for (const [sink, viewer] of viewers) {
        if (keep(viewer.userId)) continue;
        void stop(sink);
        sink.end();
      }
    },

    close: () => Promise.all([...viewers.keys()].map(stop)),
  };
}
export type CameraGateway = ReturnType<typeof createCameraGateway>;
